"""Talking to Home Assistant through the Supervisor proxy (standard library only)."""

from __future__ import annotations

import json
import logging
import queue
import threading
import urllib.error
import urllib.request
from typing import Any

_LOGGER = logging.getLogger(__name__)

DEFAULT_API = "http://supervisor/core/api"


class HomeAssistant:
    """A tiny REST client for the Home Assistant Core API."""

    def __init__(self, token: str | None, base_url: str = DEFAULT_API, timeout: float = 10) -> None:
        self.token = token
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.connected = False
        self._jobs: queue.Queue[tuple[str, str, Any]] = queue.Queue()
        self._worker: threading.Thread | None = None

    @property
    def available(self) -> bool:
        return bool(self.token)

    def _request(self, method: str, path: str, body: Any = None) -> Any:
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=data,
            method=method,
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:  # noqa: S310 - fixed internal URL
            raw = resp.read()
        self.connected = True
        return json.loads(raw) if raw else None

    # ------------------------------------------------------------------ #
    # Reads (called from the poll loop)
    # ------------------------------------------------------------------ #
    def temperature_unit(self) -> str | None:
        """'°C' or '°F' from Home Assistant's unit system."""
        try:
            config = self._request("GET", "/config")
        except (urllib.error.URLError, OSError, ValueError) as err:
            _LOGGER.warning("Couldn't read Home Assistant config: %s", err)
            return None
        return ((config or {}).get("unit_system") or {}).get("temperature")

    def probe_celsius(self, entity_id: str) -> float | None:
        """Read a temperature sensor and return °C, or None if unavailable."""
        try:
            state = self._request("GET", f"/states/{entity_id}")
        except urllib.error.HTTPError as err:
            if err.code == 404:
                _LOGGER.warning("Probe entity %s doesn't exist", entity_id)
            return None
        except (urllib.error.URLError, OSError, ValueError):
            return None
        return parse_temperature(state)

    # ------------------------------------------------------------------ #
    # Writes (queued, so the timer never waits on the network)
    # ------------------------------------------------------------------ #
    def fire_event(self, event_type: str, data: dict[str, Any]) -> None:
        self._enqueue("POST", f"/events/{event_type}", data)

    def call_action(self, domain: str, action: str, data: dict[str, Any]) -> None:
        self._enqueue("POST", f"/services/{domain}/{action}", data)

    def _enqueue(self, method: str, path: str, body: Any) -> None:
        if not self.available:
            return
        if self._worker is None or not self._worker.is_alive():
            self._worker = threading.Thread(target=self._run, name="ha-writer", daemon=True)
            self._worker.start()
        self._jobs.put((method, path, body))

    def _run(self) -> None:
        while True:
            method, path, body = self._jobs.get()
            try:
                self._request(method, path, body)
            except urllib.error.HTTPError as err:
                detail = err.read().decode(errors="replace")[:300]
                _LOGGER.warning("Home Assistant refused %s %s (%s): %s", method, path, err.code, detail)
            except (urllib.error.URLError, OSError, ValueError) as err:
                _LOGGER.warning("Couldn't reach Home Assistant for %s %s: %s", method, path, err)
            finally:
                self._jobs.task_done()


def parse_temperature(state: dict[str, Any] | None) -> float | None:
    """Turn a Home Assistant state object into °C."""
    if not state or state.get("state") in (None, "unknown", "unavailable"):
        return None
    try:
        value = float(state["state"])
    except (TypeError, ValueError):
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
