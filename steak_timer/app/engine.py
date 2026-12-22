"""Steak Timer engine: settings, plan, step timing, meat probe, persistence and alerts.

Standard library only and thread-safe. The web server and the Home Assistant
client talk to it; it never touches the network itself. Time comes from an
injectable clock so the whole thing can be tested without waiting.
"""

from __future__ import annotations

import json
import logging
import math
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
    fmt_human,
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
EVENT_PROBE_CHECK = "steak_timer_probe_check"
EVENT_FINISHED = "steak_timer_finished"
EVENT_STOPPED = "steak_timer_stopped"

# When to believe the probe. A steak creeps up to its target, so a reading that gets there in
# small steps counts straight away. One that leaps there has to stay put for a while, and one
# that leaps far past it (a probe that slipped out and touched the pan) never counts.
PROBE_CREEP_C = 5.0
PROBE_OVERSHOOT_C = 12.0
PROBE_HOLD_S = 20.0
PROBE_JUMP_S = 6.0  # how long a leap lasts before we mention it
PROBE_LOST_S = 30.0  # no reading for this long means the probe is lost
PROBE_REPEAT_S = 120.0  # how often to repeat a probe problem while the steak is waiting on it
# After a restart, only pick up a cook that should have moved on this recently.
RESTART_GRACE_S = 30 * 60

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
        except (TypeError, ValueError, OverflowError):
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
        # When each step that was skipped early would have ended, so Back can pick it up again.
        self.skipped_ends: dict[int, float] = {}
        self.probe_c: float | None = None
        self._forget_probe()
        self.remind_at: float | None = None
        self.alert: dict[str, Any] = {"seq": 0, "event": None, "message": None, "at": None, "acked": True}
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

    def update_probe(self, celsius: float | None) -> None:
        """New probe reading (None if unavailable)."""
        with self._lock:
            if celsius is not None and not math.isfinite(celsius):
                celsius = None
            self.probe_c = celsius
            if self.is_running:
                self._track_probe(self.clock())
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
            self._forget_probe()
            self._enter_step(0, by_user=True)

    def next_step(self, expected: int | None = None) -> None:
        """Move on now. `expected` is the step the person was looking at when they tapped:
        if the timer has already left it, the tap has nothing left to do."""
        with self._lock:
            index = self._running_index()
            if expected is not None and expected != index:
                return
            if self.step_ends_at is not None and self.step_ends_at > self.clock():
                self.skipped_ends[index] = self.step_ends_at
            self._unpause()
            self._enter_step(index + 1, by_user=True)

    def previous_step(self, expected: int | None = None) -> None:
        """Go back a step. A step that was skipped early carries on as if it hadn't been;
        one that ran its full time starts again."""
        with self._lock:
            index = self._running_index()
            if expected is not None and expected != index:
                return
            if index == 0:
                raise UserError("This is the first step.")
            now = self.clock()
            ends = self.skipped_ends.pop(index - 1, None)
            self._unpause()
            target = self._probe_target()
            if self.probe_c is not None and target is not None and self.probe_c >= target:
                # They're overruling the probe, so ignore it until it reads below the target again.
                self._forget_probe()
            step = self.plan.steps[index - 1]
            left = ends - now if ends is not None and ends > now else step.duration
            self._enter_step(
                index - 1,
                start_at=now + left - step.duration,
                message=f"Back to {step.title}, {fmt_human(max(1, left))} left.",
                by_user=True,
            )

    def acknowledge(self, seq: int | None = None) -> None:
        """Someone has seen the alert: every open page stops beeping."""
        with self._lock:
            if seq is None or seq == self.alert["seq"]:
                self.alert["acked"] = True

    def pause_resume(self) -> None:
        with self._lock:
            now = self.clock()
            if self.status == PAUSED:
                self.status = self.paused_from or COOKING
                if not self.waiting_for_probe:
                    self.step_ends_at = now + (self.paused_remaining or 0)
                self._unpause()
                self.probe_changed_at = now
                self.remind_at = now + self._patience() if self.waiting_for_probe else None
                self._save()
                self._check_probe()
                return
            if self.status not in (COOKING, RESTING):
                raise UserError("Nothing is cooking, so there's nothing to pause.")
            self.acknowledge()
            self.skipped_ends.clear()
            self.paused_from = self.status
            self.paused_remaining = self.remaining(now)
            self.step_ends_at = None
            self.status = PAUSED
            self._save()

    def stop(self) -> None:
        with self._lock:
            was_active = self.status != READY
            self.acknowledge()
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
            self._watch_probe()

    # ------------------------------------------------------------------ #
    # Step machinery (call with the lock held)
    # ------------------------------------------------------------------ #
    def _running_index(self) -> int:
        if not self.is_running or self.step_index is None:
            raise UserError("Nothing is cooking. Press Start first.")
        return self.step_index

    def _unpause(self) -> None:
        self.paused_from = None
        self.paused_remaining = None

    def _reset(self) -> None:
        self.status = READY
        self.step_index = None
        self.step_ends_at = None
        self.started_at = None
        self.waiting_for_probe = False
        self.remind_at = None
        self.skipped_ends = {}
        self._unpause()

    def _enter_step(
        self,
        index: int,
        prefix: str = "",
        start_at: float | None = None,
        message: str | None = None,
        by_user: bool = False,
    ) -> None:
        if index >= len(self.plan.steps):
            self._finish(by_user=by_user)
            return
        step = self.plan.steps[index]
        self.step_index = index
        self.waiting_for_probe = False
        self.remind_at = None
        self.status = RESTING if step.phase == PHASE_REST else COOKING
        self.step_ends_at = (self.clock() if start_at is None else start_at) + step.duration
        self._save()
        self._emit(EVENT_STEP, message or f"{prefix}{step.alert}", acked=by_user)
        self._check_probe()

    def _finish(self, by_user: bool = False) -> None:
        self._reset()
        self.status = DONE
        self._save()
        self._emit(EVENT_FINISHED, "Time to eat! Slice across the grain and enjoy.", acked=by_user)

    def _on_step_end(self) -> None:
        step = self.current_step
        assert step is not None and self.step_index is not None
        reading = self.probe_c
        if reading is None and self.probe_lost_at is not None and self.clock() - self.probe_lost_at < PROBE_LOST_S:
            reading = self.probe_last_c  # a brief dropout doesn't make the steak ready
        if (
            step.probe_target_c is not None
            and self.probe_entity
            and reading is not None
            and reading < step.probe_target_c
        ):
            # The clock says done but the probe disagrees: wait for the probe.
            self._wait_for_probe()
            self._save()
            if self._probe_problem() is None:
                self._emit(EVENT_PROBE_WAIT, self._waiting_message())
            return
        # Chain from the scheduled end so steps don't drift.
        self._enter_step(self.step_index + 1, start_at=self.step_ends_at)

    # ------------------------------------------------------------------ #
    # Meat probe (call with the lock held)
    # ------------------------------------------------------------------ #
    def _forget_probe(self) -> None:
        """Start judging the probe from scratch."""
        now = self.clock()
        # The last reading below the target. Until there's been one, the probe doesn't count, so a
        # leftover reading (or a probe still in a hot pan) can't skip a raw steak to the rest.
        self.probe_low_c: float | None = None
        self.probe_reached = False
        self.probe_last_c: float | None = None  # last real reading, kept while the probe is lost
        self.probe_changed_at = now
        self.probe_lost_at: float | None = None
        self.probe_high_since: float | None = None
        self.probe_jump_since: float | None = None
        self.probe_told: str | None = None  # the problem we've already mentioned

    @property
    def probe_armed(self) -> bool:
        """Whether the probe has read below the target during this cook."""
        return self.probe_low_c is not None

    def _probe_target(self) -> float | None:
        """The one temperature this plan steers by, if any."""
        if self.plan.probe_done_c is not None:
            return self.plan.probe_done_c
        return next((s.probe_target_c for s in self.plan.steps if s.probe_target_c is not None), None)

    def _step_probe_target(self) -> float | None:
        """What the probe is heading for right now: this step's target, or (pan/BBQ) off the heat."""
        step = self.current_step
        if step is None or step.phase == PHASE_REST:
            return None
        return step.probe_target_c if step.probe_target_c is not None else self.plan.probe_done_c

    def _patience(self) -> float:
        """How often to give news while we wait. A steak in a low oven is in no hurry."""
        return 120.0 if self.plan.probe_done_c is not None else 300.0

    def _track_probe(self, now: float) -> None:
        """Decide whether the latest reading means the steak has reached the target."""
        value, target = self.probe_c, self._probe_target()
        if value is None:
            self.probe_high_since = self.probe_jump_since = None
            if self.probe_lost_at is None:
                self.probe_lost_at = now
            return
        self.probe_lost_at = None
        if value != self.probe_last_c:
            self.probe_last_c = value
            self.probe_changed_at = now
        if target is None:
            return
        if value < target:
            first = self.probe_low_c is None
            self.probe_low_c = value
            self.probe_reached = False
            self.probe_high_since = self.probe_jump_since = None
            if first:
                self._save()
        elif self.probe_reached or self.probe_low_c is None:
            pass
        elif value - self.probe_low_c <= PROBE_CREEP_C:
            self.probe_reached = True
        elif value <= target + PROBE_OVERSHOOT_C:
            self.probe_jump_since = None
            if self.probe_high_since is None:
                self.probe_high_since = now
            self.probe_reached = now - self.probe_high_since >= PROBE_HOLD_S
        else:
            self.probe_high_since = None
            if self.probe_jump_since is None:
                self.probe_jump_since = now

    def _check_probe(self) -> None:
        """Move on if the steak has reached its target."""
        if self.status != COOKING or self.probe_c is None or self.step_index is None or not self.probe_reached:
            return
        step = self.current_step
        if step is None or self._step_probe_target() is None:
            return
        prefix = f"Probe reads {self.temp(self.probe_c)}. "
        if self.plan.probe_done_c is not None:
            # Pan/grill: it's done whatever step we're on, so go straight to the rest.
            rest = next((i for i, s in enumerate(self.plan.steps) if s.phase == PHASE_REST), len(self.plan.steps))
            self._enter_step(max(rest, self.step_index + 1), prefix=prefix)
            return
        self._enter_step(self.step_index + 1, prefix=prefix)

    def _wait_for_probe(self, remind_in: float | None = None) -> None:
        self.waiting_for_probe = True
        self.step_ends_at = None
        self.remind_at = self.clock() + (self._patience() if remind_in is None else remind_in)

    def _probe_problem(self) -> str | None:
        """'lost', 'jumped', 'hot' or 'frozen' when the probe can't be relied on right now."""
        if not self.probe_entity or self._step_probe_target() is None:
            return None
        now = self.clock()
        if self.probe_c is None:
            return "lost" if self.probe_lost_at is not None and now - self.probe_lost_at >= PROBE_LOST_S else None
        if self.probe_jump_since is not None and now - self.probe_jump_since >= PROBE_JUMP_S:
            return "jumped"
        if self.probe_low_c is None and self.probe_c >= (self._probe_target() or math.inf):
            return "hot"
        if self.waiting_for_probe and now - self.probe_changed_at >= self._patience() * 0.75:
            return "frozen"
        return None

    def _waiting_message(self) -> str:
        target = self._step_probe_target()
        reading, goal = self.temp(self.probe_c if self.probe_c is not None else self.probe_last_c), self.temp(target)
        if reading == goal:
            message = f"Time's up, but the probe is just short of {goal}. I'll tell you when it gets there."
        else:
            message = f"Time's up, but the probe reads {reading}. I'll tell you when it hits {goal}."
        step = self.current_step
        if step is not None and step.key not in ("oven", "indirect_2"):
            message += " Keep turning it so it doesn't burn."
        return message

    def _problem_message(self, problem: str) -> str:
        if problem == "jumped":
            return (
                f"The probe jumped to {self.temp(self.probe_c)}, so I'm ignoring it. "
                "Check it's still in the middle of the steak."
            )
        if problem == "frozen":
            what = f"The probe has been stuck on {self.temp(self.probe_c)}."
        elif self.probe_last_c is not None:
            what = f"I've lost the probe. It last read {self.temp(self.probe_last_c)}."
        else:
            what = "I can't get a reading from the probe."
        if self.waiting_for_probe:
            return f"{what} Time's up, so check the steak yourself and press Next step when it's done."
        return f"{what} I'll go by the clock until it's back."

    def _watch_probe(self) -> None:
        """Speak up when the probe can't be relied on, and while the steak is waiting on it."""
        if self.status != COOKING:
            return
        now = self.clock()
        problem = self._probe_problem()
        if problem == "hot":  # the page asks about this one; it's normal just after Start
            problem = None if not self.waiting_for_probe else "jumped"
        if problem is not None:
            repeat = self.waiting_for_probe and self.remind_at is not None and now >= self.remind_at
            if problem != self.probe_told or repeat:
                self.probe_told = problem
                self.remind_at = now + PROBE_REPEAT_S
                self._emit(EVENT_PROBE_CHECK, self._problem_message(problem))
            return
        self.probe_told = None
        if self.waiting_for_probe and self.probe_c is not None and self.remind_at is not None and now >= self.remind_at:
            self.remind_at = now + self._patience()
            self._emit(EVENT_PROBE_WAIT, self._waiting_message())

    def _emit(self, event: str, message: str, count: bool = True, acked: bool = False) -> None:
        """Send an alert. `acked` ones come from someone's own tap, so pages don't keep beeping."""
        now = self.clock()
        if count:
            self.alert = {
                "seq": self.alert["seq"] + 1, "event": event, "message": message, "at": now, "acked": acked,
            }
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
                "probe_low_c": self.probe_low_c,
                "paused_from": self.paused_from,
                "paused_remaining": self.paused_remaining,
                "skipped_ends": self.skipped_ends,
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
        if not isinstance(data, dict):
            _LOGGER.warning("Ignoring unexpected contents in %s", self.state_path)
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
            self._save()

    def _restore(self, run: dict[str, Any]) -> None:
        """Resume after a restart. Anything that should have happened meanwhile is announced."""
        status = run.get("status")
        if status == DONE:
            self.status = DONE
            return
        steps = self.plan.steps
        index = run.get("step_index")
        if status not in RUNNING or not isinstance(index, int) or not 0 <= index < len(steps):
            return
        now = self.clock()
        self.started_at = run.get("started_at")
        self.step_index = index
        self.probe_low_c = run.get("probe_low_c")
        self.probe_lost_at = now  # no reading yet
        self.skipped_ends = {int(k): v for k, v in (run.get("skipped_ends") or {}).items()}
        waiting = bool(run.get("waiting_for_probe"))
        if status == PAUSED:
            self.status = PAUSED
            self.waiting_for_probe = waiting and self.probe_entity is not None
            self.paused_from = run.get("paused_from") or COOKING
            self.paused_remaining = run.get("paused_remaining")
            return
        if waiting:
            self.status = status
            if self.probe_entity:
                self._wait_for_probe()
            else:
                self.step_ends_at = now  # the probe was removed: the time is already up, so move on
            return
        ends = run.get("step_ends_at")
        if not isinstance(ends, (int, float)):
            self._reset()
            return
        while ends <= now:
            recent = now - ends <= RESTART_GRACE_S
            if recent and self.probe_entity and steps[index].probe_target_c is not None:
                # The clock ran out while we were away, but the probe has the last word.
                self.step_index = index
                self.status = COOKING
                self._wait_for_probe(remind_in=5)
                return
            index += 1
            if index >= len(steps):
                self._reset()
                self.status = DONE
                if recent:
                    self._emit(EVENT_FINISHED, "The rest is over. Time to eat! Slice across the grain and enjoy.")
                return
            ends += steps[index].duration
        missed = index != self.step_index
        step = steps[index]
        self.step_index = index
        self.status = RESTING if step.phase == PHASE_REST else COOKING
        self.step_ends_at = ends
        if missed:
            _LOGGER.info("Resumed after a restart at step %s", step.title)
            self._emit(
                EVENT_STEP,
                f"Steak Timer restarted and missed a change. Now: {step.title}, "
                f"{fmt_human(max(1, ends - now))} left. {step.instruction}",
            )

    # ------------------------------------------------------------------ #
    # For the web page
    # ------------------------------------------------------------------ #
    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            now = self.clock()
            plan = self.plan
            target_c = self._step_probe_target()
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
                    "problem": self._probe_problem(),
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
