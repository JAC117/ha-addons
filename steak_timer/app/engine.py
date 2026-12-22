"""Steak Timer engine: settings, plan, step timing, meat probe, persistence and alerts.

Standard library only and thread-safe. The web server and the Home Assistant
client talk to it; it never touches the network itself. Time comes from an
injectable clock so the whole thing can be tested without waiting.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from guide import (
    CUTS,
    DONENESS,
    FLIP_STYLES,
    MAX_THICKNESS_MM,
    METHODS,
    MIN_THICKNESS_MM,
    PHASE_REST,
    Plan,
    Step,
    build_plan,
    fmt_temp,
)

_LOGGER = logging.getLogger(__name__)

READY = "ready"
COOKING = "cooking"
PAUSED = "paused"
RESTING = "resting"
DONE = "done"
RUNNING = (COOKING, RESTING, PAUSED)

EVENT_STEP = "steak_timer_step"
EVENT_PROBE_WAIT = "steak_timer_probe_wait"
EVENT_FINISHED = "steak_timer_finished"
EVENT_STOPPED = "steak_timer_stopped"

DEFAULT_SETTINGS: dict[str, Any] = {
    "cut": "scotch_fillet",
    "doneness": "medium_rare",
    "method": "pan_sear",
    "thickness": 30,
    "flip_style": "once",
}

SETTING_CHOICES: dict[str, list[str]] = {
    "cut": list(CUTS),
    "doneness": list(DONENESS),
    "method": list(METHODS),
    "flip_style": list(FLIP_STYLES),
}


class UserError(Exception):
    """A problem with what the user asked for; the message is shown as-is."""


def validate_setting(key: str, value: Any) -> Any:
    """Return a cleaned setting value or raise UserError."""
    if key == "thickness":
        try:
            mm = int(round(float(value)))
        except (TypeError, ValueError):
            raise UserError(f"Thickness must be a number of millimetres, not {value!r}.") from None
        if not MIN_THICKNESS_MM <= mm <= MAX_THICKNESS_MM:
            raise UserError(f"Thickness must be between {MIN_THICKNESS_MM} and {MAX_THICKNESS_MM} mm.")
        return mm
    choices = SETTING_CHOICES.get(key)
    if choices is None:
        raise UserError(f"Unknown setting {key!r}.")
    if value not in choices:
        raise UserError(f"{value!r} isn't a valid {key.replace('_', ' ')}. Choose one of: {', '.join(choices)}.")
    return value


AlertCallback = Callable[[str, dict[str, Any]], None]


class Engine:
    """One steak timer."""

    def __init__(
        self,
        state_path: Path | None = None,
        clock: Callable[[], float] = time.time,
        on_alert: AlertCallback | None = None,
        fahrenheit: bool = False,
        probe_entity: str | None = None,
    ) -> None:
        self._lock = threading.RLock()
        self.clock = clock
        self.state_path = state_path
        self.on_alert = on_alert
        self.fahrenheit = fahrenheit
        self.probe_entity = probe_entity or None

        self.settings: dict[str, Any] = dict(DEFAULT_SETTINGS)
        self.status = READY
        self.step_index: int | None = None
        self.step_ends_at: float | None = None
        self.started_at: float | None = None
        self.waiting_for_probe = False
        self.paused_from: str | None = None
        self.paused_remaining: float | None = None
        self.probe_c: float | None = None
        # The probe only counts once it has read below the target during this cook, so a
        # stale reading (or a probe still in a hot pan) can't skip a raw steak to the rest.
        self.probe_armed = False
        self.alert: dict[str, Any] = {"seq": 0, "event": None, "message": None, "at": None}
        self.plan: Plan = self._build()
        self._load()

    # ------------------------------------------------------------------ #
    # Read-only helpers
    # ------------------------------------------------------------------ #
    def _build(self) -> Plan:
        s = self.settings
        return build_plan(
            cut=s["cut"],
            doneness=s["doneness"],
            method=s["method"],
            thickness_mm=s["thickness"],
            flip_style=s["flip_style"],
            fahrenheit=self.fahrenheit,
        )

    @property
    def is_running(self) -> bool:
        return self.status in RUNNING

    @property
    def current_step(self) -> Step | None:
        if self.step_index is None or not 0 <= self.step_index < len(self.plan.steps):
            return None
        return self.plan.steps[self.step_index]

    def temp(self, celsius: float | None) -> str | None:
        return None if celsius is None else fmt_temp(celsius, self.fahrenheit)

    def remaining(self, now: float | None = None) -> float | None:
        if self.status == PAUSED:
            return self.paused_remaining
        if self.step_ends_at is None:
            return None
        return max(0.0, self.step_ends_at - (self.clock() if now is None else now))

    def finish_at(self) -> float | None:
        if self.status not in (COOKING, RESTING) or self.step_ends_at is None or self.step_index is None:
            return None
        return self.step_ends_at + sum(s.duration for s in self.plan.steps[self.step_index + 1 :])

    # ------------------------------------------------------------------ #
    # Configuration from the outside world
    # ------------------------------------------------------------------ #
    def set_fahrenheit(self, fahrenheit: bool) -> None:
        with self._lock:
            if fahrenheit != self.fahrenheit:
                self.fahrenheit = fahrenheit
                self.plan = self._build()  # same timings, new text

    def _lowest_probe_target(self) -> float | None:
        targets = [s.probe_target_c for s in self.plan.steps if s.probe_target_c is not None]
        if self.plan.probe_done_c is not None:
            targets.append(self.plan.probe_done_c)
        return min(targets) if targets else None

    def update_probe(self, celsius: float | None) -> None:
        """New probe reading (None if unavailable)."""
        with self._lock:
            self.probe_c = celsius
            if not self.is_running:
                return
            lowest = self._lowest_probe_target()
            if not self.probe_armed and celsius is not None and lowest is not None and celsius < lowest:
                self.probe_armed = True
                self._save()
            self._check_probe()

    # ------------------------------------------------------------------ #
    # Actions
    # ------------------------------------------------------------------ #
    def set_settings(self, changes: dict[str, Any]) -> None:
        with self._lock:
            if self.is_running:
                raise UserError("Settings are locked while you're cooking. Stop the timer to change them.")
            cleaned = {k: validate_setting(k, v) for k, v in changes.items()}
            self.settings.update(cleaned)
            self.plan = self._build()
            if self.status == DONE:
                self.status = READY
            self._save()

    def start(self, overrides: dict[str, Any] | None = None) -> None:
        with self._lock:
            if self.is_running:
                raise UserError("Already cooking. Stop the timer to start over.")
            cleaned = {k: validate_setting(k, v) for k, v in (overrides or {}).items() if v is not None}
            self.settings.update(cleaned)
            self._reset()
            self.plan = self._build()
            self.started_at = self.clock()
            self.probe_c = None  # never trust a reading from before this cook
            self.probe_armed = False
            self._enter_step(0)

    def next_step(self) -> None:
        with self._lock:
            if not self.is_running or self.step_index is None:
                raise UserError("Nothing is cooking. Press Start first.")
            self.paused_from = None
            self.paused_remaining = None
            self._enter_step(self.step_index + 1)

    def pause_resume(self) -> None:
        with self._lock:
            now = self.clock()
            if self.status == PAUSED:
                self.status = self.paused_from or COOKING
                if not self.waiting_for_probe:
                    self.step_ends_at = now + (self.paused_remaining or 0)
                self.paused_from = None
                self.paused_remaining = None
                self._save()
                if self.waiting_for_probe:
                    self._check_probe()
                return
            if self.status not in (COOKING, RESTING):
                raise UserError("Nothing is cooking, so there's nothing to pause.")
            self.paused_from = self.status
            self.paused_remaining = self.remaining(now)
            self.step_ends_at = None
            self.status = PAUSED
            self._save()

    def stop(self) -> None:
        with self._lock:
            was_active = self.status != READY
            self._reset()
            self.plan = self._build()
            self._save()
            if was_active:
                self._emit(EVENT_STOPPED, "Steak timer stopped.", count=False)

    def tick(self) -> None:
        """Call often (a few times a second). Ends steps whose time is up."""
        with self._lock:
            if (
                self.status in (COOKING, RESTING)
                and not self.waiting_for_probe
                and self.step_ends_at is not None
                and self.clock() >= self.step_ends_at
            ):
                self._on_step_end()

    # ------------------------------------------------------------------ #
    # Step machinery (call with the lock held)
    # ------------------------------------------------------------------ #
    def _reset(self) -> None:
        self.status = READY
        self.step_index = None
        self.step_ends_at = None
        self.started_at = None
        self.waiting_for_probe = False
        self.paused_from = None
        self.paused_remaining = None

    def _enter_step(self, index: int, prefix: str = "", start_at: float | None = None) -> None:
        if index >= len(self.plan.steps):
            self._finish()
            return
        step = self.plan.steps[index]
        self.step_index = index
        self.waiting_for_probe = False
        self.status = RESTING if step.phase == PHASE_REST else COOKING
        self.step_ends_at = (self.clock() if start_at is None else start_at) + step.duration
        self._save()
        self._emit(EVENT_STEP, f"{prefix}{step.alert}")
        self._check_probe()

    def _finish(self) -> None:
        self._reset()
        self.status = DONE
        self._save()
        self._emit(EVENT_FINISHED, "Time to eat! Slice across the grain and enjoy.")

    def _on_step_end(self) -> None:
        step = self.current_step
        assert step is not None and self.step_index is not None
        if (
            step.probe_target_c is not None
            and self.probe_entity
            and self.probe_c is not None
            and self.probe_c < step.probe_target_c
        ):
            # The clock says done but the probe disagrees: wait for the probe.
            self.waiting_for_probe = True
            self.step_ends_at = None
            self._save()
            self._emit(
                EVENT_PROBE_WAIT,
                f"Time's up, but the probe reads {self.temp(self.probe_c)}. "
                f"I'll tell you when it hits {self.temp(step.probe_target_c)}.",
            )
            return
        # Chain from the scheduled end so steps don't drift.
        self._enter_step(self.step_index + 1, start_at=self.step_ends_at)

    def _check_probe(self) -> None:
        if self.status != COOKING or self.probe_c is None or self.step_index is None or not self.probe_armed:
            return
        step = self.current_step
        if step is None:
            return
        prefix = f"Probe reads {self.temp(self.probe_c)}. "
        done_c = self.plan.probe_done_c
        if done_c is not None and self.probe_c >= done_c:
            # Pan/grill: it's done whatever step we're on, so go straight to the rest.
            rest = next((i for i, s in enumerate(self.plan.steps) if s.phase == PHASE_REST), len(self.plan.steps))
            self._enter_step(max(rest, self.step_index + 1), prefix=prefix)
            return
        if step.probe_target_c is not None and self.probe_c >= step.probe_target_c:
            self._enter_step(self.step_index + 1, prefix=prefix)

    def _emit(self, event: str, message: str, count: bool = True) -> None:
        now = self.clock()
        if count:
            self.alert = {"seq": self.alert["seq"] + 1, "event": event, "message": message, "at": now}
        step = self.current_step
        data = {
            "message": message,
            "status": self.status,
            "step": step.key if step else None,
            "title": step.title if step else None,
            "instruction": step.instruction if step else None,
            "step_number": self.step_index + 1 if self.step_index is not None else None,
            "total_steps": len(self.plan.steps),
            "duration": step.duration if step else None,
            "ends_at": self.step_ends_at,
            "probe_temperature": self.temp(self.probe_c),
        }
        if self.on_alert:
            try:
                self.on_alert(event, data)
            except Exception:  # noqa: BLE001 - alerts must never break the timer
                _LOGGER.exception("Alert handler failed")

    # ------------------------------------------------------------------ #
    # Persistence
    # ------------------------------------------------------------------ #
    def _save(self) -> None:
        if not self.state_path:
            return
        data = {
            "settings": self.settings,
            "run": None
            if self.status == READY
            else {
                "status": self.status,
                "step_index": self.step_index,
                "step_ends_at": self.step_ends_at,
                "started_at": self.started_at,
                "waiting_for_probe": self.waiting_for_probe,
                "probe_armed": self.probe_armed,
                "paused_from": self.paused_from,
                "paused_remaining": self.paused_remaining,
            },
        }
        tmp = self.state_path.with_suffix(".tmp")
        try:
            tmp.write_text(json.dumps(data))
            os.replace(tmp, self.state_path)
        except OSError:
            _LOGGER.exception("Couldn't save state to %s", self.state_path)

    def _load(self) -> None:
        if not self.state_path or not self.state_path.exists():
            return
        try:
            data = json.loads(self.state_path.read_text())
        except (OSError, ValueError):
            _LOGGER.warning("Ignoring unreadable state file %s", self.state_path)
            return
        for key, value in (data.get("settings") or {}).items():
            if key in DEFAULT_SETTINGS:
                try:
                    self.settings[key] = validate_setting(key, value)
                except UserError:
                    pass
        self.plan = self._build()
        if run := data.get("run"):
            self._restore(run)

    def _restore(self, run: dict[str, Any]) -> None:
        """Resume after a restart, skipping silently past steps that ended meanwhile."""
        status = run.get("status")
        if status == DONE:
            self.status = DONE
            return
        steps = self.plan.steps
        index = run.get("step_index")
        if status not in RUNNING or not isinstance(index, int) or not 0 <= index < len(steps):
            return
        self.started_at = run.get("started_at")
        self.step_index = index
        self.waiting_for_probe = bool(run.get("waiting_for_probe"))
        self.probe_armed = bool(run.get("probe_armed"))
        if status == PAUSED:
            self.status = PAUSED
            self.paused_from = run.get("paused_from") or COOKING
            self.paused_remaining = run.get("paused_remaining")
            return
        if self.waiting_for_probe:
            self.status = status
            return
        ends = run.get("step_ends_at")
        if not isinstance(ends, (int, float)):
            self._reset()
            return
        now = self.clock()
        while ends <= now:
            index += 1
            if index >= len(steps):
                self._reset()
                self.status = DONE
                return
            ends += steps[index].duration
        if index != self.step_index:
            _LOGGER.info("Resumed after a restart at step %s", steps[index].title)
        self.step_index = index
        self.status = RESTING if steps[index].phase == PHASE_REST else COOKING
        self.step_ends_at = ends

    # ------------------------------------------------------------------ #
    # For the web page
    # ------------------------------------------------------------------ #
    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            now = self.clock()
            plan = self.plan
            step = self.current_step
            # What the probe is heading for right now: this step's target, or (pan/BBQ) the off-the-heat temperature.
            target_c = None
            if step is not None and step.phase != PHASE_REST:
                target_c = step.probe_target_c if step.probe_target_c is not None else plan.probe_done_c
            attrs = plan.as_attributes()
            attrs.pop("markdown", None)
            steps = attrs.pop("steps")
            for s, raw in zip(steps, plan.steps):
                s["probe_target"] = self.temp(raw.probe_target_c)
            return {
                "server_time": now,
                "status": self.status,
                "settings": dict(self.settings),
                "fahrenheit": self.fahrenheit,
                "step_index": self.step_index,
                "step_ends_at": self.step_ends_at,
                "remaining": self.remaining(now),
                "finish_at": self.finish_at(),
                "started_at": self.started_at,
                "waiting_for_probe": self.waiting_for_probe,
                "probe": {
                    "entity": self.probe_entity,
                    "celsius": self.probe_c,
                    "armed": self.probe_armed,
                    "text": self.temp(self.probe_c),
                    "target_c": target_c,
                    "target_text": self.temp(target_c),
                },
                "alert": dict(self.alert),
                "plan": {
                    **attrs,
                    "keys": {
                        "cut": plan.cut.key,
                        "doneness": plan.doneness.key,
                        "method": plan.method.key,
                    },
                    "fat_edge": plan.cut.fat_edge,
                    "bone_in": plan.cut.bone_in,
                    "final_c": plan.final_c,
                    "pull_c": plan.pull_c,
                    "total_seconds": plan.total_seconds,
                    "cook_seconds": plan.cook_seconds,
                    "rest_seconds": plan.rest_seconds,
                    "steps": steps,
                },
            }


def meta(fahrenheit: bool = False) -> dict[str, Any]:
    """Static choices for the web page."""
    return {
        "cuts": [
            {
                "key": c.key,
                "label": c.label,
                "aka": c.aka,
                "typical_mm": list(c.typical_mm),
                "fat_edge": c.fat_edge,
                "bone_in": c.bone_in,
                "max_doneness": c.max_doneness,
            }
            for c in CUTS.values()
        ],
        "doneness": [
            {
                "key": d.key,
                "label": d.label,
                "final_c": d.final_c,
                "final_text": fmt_temp(d.final_c, fahrenheit),
                "look": d.look,
                "touch": d.touch,
            }
            for d in DONENESS.values()
        ],
        "methods": [{"key": m.key, "label": m.label, "notes": m.notes} for m in METHODS.values()],
        "flip_styles": [{"key": k, "label": v} for k, v in FLIP_STYLES.items()],
        "thickness": {"min": MIN_THICKNESS_MM, "max": MAX_THICKNESS_MM},
    }
