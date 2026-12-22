"""Home Assistant access.

HomeAssistantClient talks to the Core API through the Supervisor proxy.
MockHomeAssistantClient has the same interface and is used when SUPERVISOR_TOKEN is not set,
so the whole app can be tried on a desktop.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import UTC, date, datetime, timedelta, tzinfo
from typing import Any

import httpx

log = logging.getLogger("garden_manager.ha")

SUPERVISOR_API = "http://supervisor/core/api"
STATE_CACHE_SECONDS = 3.0
UNAVAILABLE = frozenset({"unavailable", "unknown", ""})
ON_STATES = frozenset({"on", "open", "opening"})
RAIN_WORDS = frozenset({"on", "true", "yes", "wet", "rain", "raining", "rainy", "pouring", "paused", "skip"})

# The kinds of forecast a weather entity can give, by its feature flag. The best for daily highs comes first.
FORECASTS = ((1, "daily"), (4, "twice_daily"), (2, "hourly"))

# Services that turn a watering entity on and off, by entity domain.
WATER_SERVICES = {
    "switch": ("turn_on", "turn_off"),
    "valve": ("open_valve", "close_valve"),
    "script": ("turn_on", "turn_off"),
}


class HAError(Exception):
    """A Home Assistant request failed. The message is written for the person using the app.

    refused means that Home Assistant answered without acting. After any other failure the
    request may still have had an effect.
    """

    def __init__(self, message: str, status: int = 502, refused: bool = False) -> None:
        super().__init__(message)
        self.status, self.refused = status, refused


class HAUnreachable(HAError):
    """Home Assistant itself didn't answer, so asking for something else won't help either."""


class MaybeSent(HAError):
    """A message was handed over, but nothing says whether it arrived."""


def domain_of(entity_id: str) -> str:
    return entity_id.partition(".")[0]


def friendly_name(state: dict[str, Any]) -> str:
    return (state.get("attributes") or {}).get("friendly_name") or state["entity_id"]


def is_on(state: str) -> bool:
    return state.lower() in ON_STATES


def water_reading(state: dict[str, Any]) -> str:
    """What an entity says about the water: on, off, unknown or unavailable.

    A valve that is still closing counts as on. Unavailable means that Home Assistant can't
    pass commands on. Unknown means that it can, but the device doesn't report back.
    """
    word = state["state"].lower()
    if is_on(word) or word == "closing":
        return "on"
    if word in {"off", "closed"}:
        return "off"
    return "unavailable" if word == "unavailable" else "unknown"


def changed_at(state: dict[str, Any]) -> datetime:
    """When a state last changed. One without a time counts as long ago."""
    moment = state.get("last_changed")
    return datetime.fromisoformat(moment) if moment else datetime.min.replace(tzinfo=UTC)


class HomeAssistantClient:
    """Async client for the Home Assistant Core REST API."""

    mode = "live"

    def __init__(self, token: str, base_url: str = SUPERVISOR_API,
                 transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._http = httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            headers={"Authorization": f"Bearer {token}"},
            timeout=httpx.Timeout(15.0, connect=5.0),
            transport=transport,
            trust_env=False,  # the Supervisor is local, never go through a proxy
        )
        self._states: dict[str, dict[str, Any]] = {}
        self._states_at = float("-inf")
        self._states_lock = asyncio.Lock()

    async def close(self) -> None:
        await self._http.aclose()

    async def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        try:
            response = await self._http.request(method, path, **kwargs)
        except httpx.TimeoutException as err:
            raise HAUnreachable("Home Assistant took too long to answer.", 504) from err
        except httpx.HTTPError as err:
            log.debug("Home Assistant request failed: %r", err)
            raise HAUnreachable("Can't reach Home Assistant. It may be restarting.") from err
        if response.status_code in {502, 503, 504}:  # the Supervisor answers for a Core that is down
            raise HAUnreachable("Can't reach Home Assistant. It may be restarting.")
        if response.status_code == 401:
            raise HAError("Home Assistant rejected the access token. Restart Garden Manager.", refused=True)
        if response.status_code == 404:
            raise HAError("Home Assistant doesn't know that entity or address.", 404, refused=True)
        if response.is_error:
            detail = response.text.strip()[:200]
            log.warning("%s %s returned %s: %s", method, path, response.status_code, detail)
            raise HAError(f"Home Assistant returned an error ({response.status_code}).",
                          refused=response.is_client_error)
        try:
            return response.json()
        except ValueError as err:
            raise HAError("Home Assistant sent a reply that couldn't be read.") from err

    async def get_config(self) -> dict[str, Any]:
        return await self._request("GET", "/config")

    async def get_states(self, fresh: bool = False) -> dict[str, dict[str, Any]]:
        """All entity states by entity id, cached briefly so polling stays cheap."""
        async with self._states_lock:
            if fresh or time.monotonic() - self._states_at > STATE_CACHE_SECONDS:
                rows = await self._request("GET", "/states")
                self._states = {row["entity_id"]: row for row in rows}
                self._states_at = time.monotonic()
            return self._states

    def forget_states(self) -> None:
        self._states_at = float("-inf")

    async def get_state(self, entity_id: str) -> dict[str, Any]:
        return await self._request("GET", f"/states/{entity_id}")

    async def get_history(self, entity_id: str, start: datetime, end: datetime) -> list[dict[str, Any]]:
        """State changes between two moments, oldest first."""
        data = await self._request(
            "GET",
            f"/history/period/{start.astimezone(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')}",
            params={
                "filter_entity_id": entity_id,
                "end_time": end.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "minimal_response": "",
                "no_attributes": "",
                "significant_changes_only": "0",
            },
        )
        return data[0] if data else []

    async def get_forecast(self, entity_id: str, kind: str) -> list[dict[str, Any]]:
        reply = await self._request("POST", "/services/weather/get_forecasts", params={"return_response": "true"},
                                    json={"entity_id": entity_id, "type": kind})
        return ((reply.get("service_response") or {}).get(entity_id) or {}).get("forecast") or []

    async def get_services(self) -> dict[str, set[str]]:
        rows = await self._request("GET", "/services")
        return {row["domain"]: set(row["services"]) for row in rows}

    async def call_service(self, domain: str, service: str, data: dict[str, Any]) -> Any:
        log.info("Calling %s.%s for %s", domain, service, data.get("entity_id", "-"))
        try:
            return await self._request("POST", f"/services/{domain}/{service}", json=data)
        finally:
            self.forget_states()


class MockHomeAssistantClient:
    """An in-memory Home Assistant with a few garden devices and a week of irrigation history."""

    mode = "demo"

    def __init__(self) -> None:
        now = datetime.now(UTC)
        self._changed: dict[str, list[tuple[datetime, str]]] = {}
        self._attributes: dict[str, dict[str, Any]] = {}
        self.sent_notifications: list[dict[str, Any]] = []
        moisture = {"device_class": "moisture", "unit_of_measurement": "%"}
        # Entity id, name, current state, further attributes.
        demo: list[tuple[str, str, str, dict[str, Any]]] = [
            ("switch.veggie_bed_drip", "Veggie bed drip line", "off", {}),
            ("switch.herb_bed_sprayers", "Herb bed sprayers", "off", {}),
            ("valve.side_garden", "Side garden valve", "closed", {"device_class": "water"}),
            ("script.water_citrus_pots", "Water citrus pots", "off", {}),
            ("switch.patio_lights", "Patio lights", "off", {}),
            ("switch.old_bore_pump", "Old bore pump", "unavailable", {}),
            ("binary_sensor.rain_skip", "Rain skip", "off", {"device_class": "moisture"}),
            ("sensor.rain_last_24_hours", "Rain in the last 24 hours", "0.4",
             {"device_class": "precipitation", "unit_of_measurement": "mm"}),
            ("sensor.kitchen_bed_soil", "Kitchen bed soil", "14", moisture),
            ("sensor.herb_bed_soil", "Herb bed soil", "38", moisture),
            ("sensor.backyard_temperature", "Backyard temperature", "31.5",
             {"device_class": "temperature", "unit_of_measurement": "°C"}),
            ("weather.perth", "Perth", "sunny", {"temperature_unit": "°C", "supported_features": 1}),
        ]
        for entity_id, name, state, attributes in demo:
            self._attributes[entity_id] = {"friendly_name": name, **attributes}
            self._changed[entity_id] = [(now - timedelta(days=9), state)]
        self._add_past_runs("switch.veggie_bed_drip", ("on", "off"), minutes=12, every=2)
        self._add_past_runs("valve.side_garden", ("open", "closed"), minutes=8, every=3)

    def _add_past_runs(self, entity_id: str, states: tuple[str, str], minutes: int, every: int) -> None:
        dawn = datetime.now().astimezone().replace(hour=5, minute=30, second=0, microsecond=0)
        for days_ago in range(8, 0, -1):
            if days_ago % every == 0:
                start = (dawn - timedelta(days=days_ago)).astimezone(UTC)
                self._changed[entity_id] += [(start, states[0]), (start + timedelta(minutes=minutes), states[1])]

    async def close(self) -> None:
        return None

    async def get_config(self) -> dict[str, Any]:
        return {"location_name": "Demo garden", "time_zone": None}

    def _state(self, entity_id: str) -> dict[str, Any]:
        if entity_id not in self._changed:
            raise HAError("Home Assistant doesn't know that entity or address.", 404)
        changed, state = self._changed[entity_id][-1]
        return {"entity_id": entity_id, "state": state, "attributes": self._attributes[entity_id],
                "last_changed": changed.isoformat(), "last_updated": changed.isoformat()}

    async def get_states(self, fresh: bool = False) -> dict[str, dict[str, Any]]:
        return {entity_id: self._state(entity_id) for entity_id in self._changed}

    def forget_states(self) -> None:
        return None

    async def get_state(self, entity_id: str) -> dict[str, Any]:
        return self._state(entity_id)

    async def get_history(self, entity_id: str, start: datetime, end: datetime) -> list[dict[str, Any]]:
        self._state(entity_id)
        changes = self._changed[entity_id]
        earlier = [state for at, state in changes if at < start]
        rows = [(start, earlier[-1])] if earlier else []
        rows += [(at, state) for at, state in changes if start <= at <= end]
        return [{"entity_id": entity_id, "state": state, "last_changed": at.isoformat()} for at, state in rows]

    async def get_forecast(self, entity_id: str, kind: str) -> list[dict[str, Any]]:
        self._state(entity_id)
        noon = datetime.now().astimezone().replace(hour=12, minute=0, second=0, microsecond=0)
        return [{"datetime": (noon + timedelta(days=n)).astimezone(UTC).isoformat(), "temperature": high}
                for n, high in enumerate((34, 39, 41, 36, 31, 30, 32))]

    async def get_services(self) -> dict[str, set[str]]:
        return {"switch": {"turn_on", "turn_off"}, "valve": {"open_valve", "close_valve"},
                "script": {"turn_on", "turn_off"}, "notify": {"notify", "mobile_app_demo_phone"}}

    async def call_service(self, domain: str, service: str, data: dict[str, Any]) -> Any:
        log.info("Demo mode: would call %s.%s with %s", domain, service, data)
        if domain == "notify":
            self.sent_notifications.append({"service": service, **data})
            return []
        entity_ids = data.get("entity_id") or []
        for entity_id in [entity_ids] if isinstance(entity_ids, str) else entity_ids:
            if entity_id not in self._changed or self._state(entity_id)["state"] == "unavailable":
                continue  # the real one says OK here too, and does nothing
            turning_on = service in {"turn_on", "open_valve"}
            words = ("open", "closed") if domain_of(entity_id) == "valve" else ("on", "off")
            now = datetime.now(UTC)
            self._changed[entity_id].append((now, words[0] if turning_on else words[1]))
            if turning_on and domain_of(entity_id) == "script":
                self._changed[entity_id].append((now + timedelta(milliseconds=5), "off"))
        return []


HAClient = HomeAssistantClient | MockHomeAssistantClient


def create_client() -> HAClient:
    """Pick the live client when a Supervisor token is present, otherwise the demo one."""
    token = os.environ.get("SUPERVISOR_TOKEN")
    if not token:
        log.info("SUPERVISOR_TOKEN is not set: running in standalone demo mode")
        return MockHomeAssistantClient()
    return HomeAssistantClient(token, os.environ.get("HA_API_URL", SUPERVISOR_API))


# ---------------------------------------------------------------------- interpretation


async def set_water(ha: HAClient, entity_id: str, on: bool) -> None:
    """Turn a watering entity on or off with the service that suits its domain.

    Home Assistant also answers OK, and does nothing, when the entity is unavailable or hasn't
    loaded yet. Read the state afterwards when it matters whether it worked.
    """
    domain = domain_of(entity_id)
    if domain not in WATER_SERVICES:
        raise HAError("Watering needs a switch, valve or script entity.", 400)
    service = WATER_SERVICES[domain][0 if on else 1]
    await ha.call_service(domain, service, {"entity_id": entity_id})


async def send_notification(ha: HAClient, target: str, title: str, message: str) -> None:
    """Send through a notify service (notify.mobile_app_phone) or a notify entity."""
    domain, _, name = target.partition(".")
    if domain != "notify" or not name:
        raise HAError("The notification service should look like notify.mobile_app_phone.", 400)
    data = {"title": title, "message": message}
    if name not in (await ha.get_services()).get("notify", set()):
        if target not in await ha.get_states(fresh=True):
            raise HAError(f"Home Assistant has no notification service called {target}.", 400)
        name, data = "send_message", {"entity_id": target, **data}
    try:
        await ha.call_service("notify", name, data)
    except HAError as err:
        if err.refused:
            raise
        raise MaybeSent(f"{err} The message may have arrived all the same.", err.status) from err


async def daily_highs(ha: HAClient, entity_id: str, timezone: tzinfo | None) -> dict[date, float]:
    """The highest temperature, in °C, that a weather entity forecasts for each local day."""
    try:
        state = await ha.get_state(entity_id)
    except HAError as err:
        if err.status != 404:
            raise
        raise HAError(f"Home Assistant has no entity called {entity_id}.", 404, refused=True) from err
    attributes, name = state.get("attributes") or {}, friendly_name(state)
    if state["state"].lower() == "unavailable":
        raise HAError(f"{name} is unavailable in Home Assistant, so there is no forecast.")
    kind = next((kind for flag, kind in FORECASTS if (attributes.get("supported_features") or 0) & flag), None)
    if kind is None:
        raise HAError(f"{name} doesn't give a forecast. Choose another weather service.", 400)
    highs: dict[date, float] = {}
    for entry in await ha.get_forecast(entity_id, kind):
        high, moment = entry.get("temperature"), entry.get("datetime")
        if high is None or not moment:
            continue
        at = datetime.fromisoformat(moment)
        day = (at.astimezone(timezone) if at.tzinfo else at).date()
        celsius = (high - 32) / 1.8 if attributes.get("temperature_unit") == "°F" else high
        highs[day] = max(celsius, highs.get(day, celsius))
    if not highs:
        raise HAError(f"{name} didn't give a forecast.")
    return highs


def rain_skip_active(entity_id: str, state: str, threshold: float) -> bool | None:
    """Whether a rain sensor says watering is paused. None when it can't be told."""
    if state.lower() in UNAVAILABLE:
        return None
    if domain_of(entity_id) != "binary_sensor":
        try:
            return float(state) >= threshold
        except ValueError:
            pass
    return state.lower() in RAIN_WORDS


def on_periods(history: list[dict[str, Any]], window_start: datetime) -> list[tuple[datetime, datetime]]:
    """Turn state changes into completed (start, end) periods.

    Gaps where the entity was unavailable count as no change. A period already under way at
    window_start is left out because its real start is unknown, and one still running is left
    for a later sync.
    """
    periods: list[tuple[datetime, datetime]] = []
    started: datetime | None = None
    running: bool | None = None  # None until the first row that says either way
    hidden = False  # the window opened inside a gap, so it may have been on all along
    for row in history:
        state = row.get("state") or ""
        if state.lower() in UNAVAILABLE:
            hidden = hidden or running is None
            continue
        at = datetime.fromisoformat(row["last_changed"])
        if is_on(state) and not running:
            began_here = running is False or (not hidden and at > window_start + timedelta(seconds=1))
            started = at if began_here else None
            running = True
        elif not is_on(state):
            if running and started is not None and at > started:
                periods.append((started, at))
            running = False
    return periods
