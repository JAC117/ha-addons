"""Talking to Home Assistant through the Supervisor proxy (standard library only)."""

from __future__ import annotations

import http.client
import json
import logging
import math
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from typing import Any

_LOGGER = logging.getLogger(__name__)

DEFAULT_API = "http://supervisor/core/api"

# Everything a request can fail with: refused, timed out, cut off part-way, or not JSON.
REQUEST_ERRORS = (OSError, ValueError, http.client.HTTPException)
RETRY_FOR_S = 60.0  # keep trying this long while Home Assistant restarts
RETRY_EVERY_S = 3.0


class _Sender:
    """Sends requests to one destination on its own thread, so a slow phone push can't
    hold up the speaker. With `latest_only`, a newer message replaces one still waiting:
    nobody should hear "Flip!" after it's time to rest."""

    def __init__(self, ha: HomeAssistant, path: str, latest_only: bool) -> None:
        self._ha = ha
        self._path = path
        self._latest_only = latest_only
        self._pending: deque[tuple[Any, float]] = deque()
        self._wake = threading.Condition()
        threading.Thread(target=self._run, name=f"ha-send{path}", daemon=True).start()

    def put(self, body: Any) -> None:
        with self._wake:
            if self._latest_only:
                self._pending.clear()
            self._pending.append((body, time.monotonic() + RETRY_FOR_S))
            self._wake.notify()

    def _run(self) -> None:
        while True:
            with self._wake:
                while not self._pending:
                    self._wake.wait()
                body, give_up_at = self._pending.popleft()
            while not self._send(body, last_try=time.monotonic() + RETRY_EVERY_S >= give_up_at):
                time.sleep(RETRY_EVERY_S)
                with self._wake:
                    if self._latest_only and self._pending:
                        break  # something newer to say

    def _send(self, body: Any, last_try: bool) -> bool:
        """True when finished with this message, False to try again shortly."""
        try:
            self._ha.request("POST", self._path, body, timeout=30)
        except urllib.error.HTTPError as err:
            if err.code in (502, 503) and not last_try:
                return False
            detail = err.read().decode(errors="replace")[:300]
            _LOGGER.warning("Home Assistant refused %s (%s): %s", self._path, err.code, detail)
        except REQUEST_ERRORS as err:
            # Only retry when it certainly didn't arrive, so nobody gets the same alert twice.
            if isinstance(getattr(err, "reason", err), ConnectionRefusedError) and not last_try:
                return False
            _LOGGER.warning("Couldn't reach Home Assistant for %s: %s", self._path, err)
        except Exception:  # noqa: BLE001 - one bad message mustn't stop the next
            _LOGGER.exception("Couldn't send to %s", self._path)
        return True


class HomeAssistant:
    """A tiny REST client for the Home Assistant Core API."""

    def __init__(self, token: str | None, base_url: str = DEFAULT_API, timeout: float = 10) -> None:
        self.token = token
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self._senders: dict[str, _Sender] = {}
        self._last_problem: str | None = None

    @property
    def available(self) -> bool:
        return bool(self.token)

    def request(self, method: str, path: str, body: Any = None, timeout: float | None = None) -> Any:
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(
            f"{self.base_url}{urllib.parse.quote(path)}",
            data=data,
            method=method,
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=timeout or self.timeout) as resp:  # noqa: S310 - fixed internal URL
            raw = resp.read()
        return json.loads(raw) if raw else None

    # ------------------------------------------------------------------ #
    # Reads (called from the poll loop)
    # ------------------------------------------------------------------ #
    def temperature_unit(self) -> str | None:
        """'°C' or '°F' from Home Assistant's unit system."""
        try:
            config = self.request("GET", "/config")
        except REQUEST_ERRORS as err:
            _LOGGER.warning("Couldn't read Home Assistant config: %s", err)
            return None
        units = config.get("unit_system") if isinstance(config, dict) else None
        return units.get("temperature") if isinstance(units, dict) else None

    def probe_celsius(self, entity_id: str) -> float | None:
        """Read a temperature sensor and return °C, or None if unavailable."""
        state, problem = None, None
        try:
            state = self.request("GET", f"/states/{entity_id}")
        except urllib.error.HTTPError as err:
            if err.code in (400, 404):
                problem = f"Home Assistant has no entity called {entity_id!r}. Check the Meat probe option."
            else:
                problem = f"Couldn't read the probe: {err}"
        except REQUEST_ERRORS as err:
            problem = f"Couldn't read the probe: {err}"
        if problem and problem != self._last_problem:  # once, not every two seconds
            _LOGGER.warning(problem)
        self._last_problem = problem
        return parse_temperature(state)

    # ------------------------------------------------------------------ #
    # Writes (queued, so the timer never waits on the network)
    # ------------------------------------------------------------------ #
    def fire_event(self, event_type: str, data: dict[str, Any]) -> None:
        self._enqueue(f"/events/{event_type}", data, latest_only=False)

    def call_action(self, domain: str, action: str, data: dict[str, Any]) -> None:
        self._enqueue(f"/services/{domain}/{action}", data, latest_only=True)

    def _enqueue(self, path: str, body: Any, latest_only: bool) -> None:
        if not self.available:
            return
        if path not in self._senders:
            self._senders[path] = _Sender(self, path, latest_only)
        self._senders[path].put(body)


def parse_temperature(state: dict[str, Any] | None) -> float | None:
    """Turn a Home Assistant state object into °C."""
    if not isinstance(state, dict) or state.get("state") in (None, "unknown", "unavailable"):
        return None
    try:
        value = float(state["state"])
    except (TypeError, ValueError):
        return None
    if not math.isfinite(value):
        return None
    unit = (state.get("attributes") or {}).get("unit_of_measurement") or "°C"
    if unit in ("°F", "F", "fahrenheit"):
        return (value - 32) * 5 / 9
    if unit == "K":
        return value - 273.15
    return value


def split_action(name: str, default_domain: str) -> tuple[str, str]:
    """'notify.mobile_app_x' -> ('notify', 'mobile_app_x'); 'mobile_app_x' -> (default, 'mobile_app_x')."""
    name = name.strip()
    if "." in name:
        domain, action = name.split(".", 1)
        return domain, action
    return default_domain, name


class Announcer:
    """Turns timer alerts into Home Assistant events, notifications and spoken announcements."""

    def __init__(self, ha: HomeAssistant, options: dict[str, Any], title: str = "Steak Timer") -> None:
        self.ha = ha
        self.title = title
        self.notify = (options.get("notify_service") or "").strip() or None
        self.tts_entity = (options.get("tts_entity") or "").strip() or None
        self.speaker = (options.get("speaker") or "").strip() or None

    def __call__(self, event: str, data: dict[str, Any]) -> None:
        self.ha.fire_event(event, data)
        if event == "steak_timer_stopped":
            return
        message = data["message"]
        if self.notify:
            domain, action = split_action(self.notify, "notify")
            payload: dict[str, Any] = {"title": f"🥩 {self.title}", "message": message}
            if action.startswith("mobile_app_"):
                payload["data"] = {
                    "tag": "steak_timer",  # each alert replaces the last one
                    "channel": "Steak Timer",  # Android: its own sound settings
                    "importance": "high",
                    "priority": "high",
                    "ttl": 0,
                    "push": {"interruption-level": "time-sensitive"},  # iOS
                }
            self.ha.call_action(domain, action, payload)
        if self.tts_entity and self.speaker:
            self.ha.call_action(
                "tts",
                "speak",
                {"entity_id": self.tts_entity, "media_player_entity_id": self.speaker, "message": message},
            )
