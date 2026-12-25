"""Garden Manager: FastAPI application, REST API and background jobs."""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
from collections.abc import AsyncIterator, Awaitable, Callable, Collection
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from pathlib import Path
from time import monotonic
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

from fastapi import FastAPI, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import (
    AfterValidator, BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator,
)
from starlette.types import ASGIApp, Receive, Scope, Send

from . import ha_client
from .database import DEFAULT_ZONE, Conflict, Database, NotFound, format_dose, parse_utc, utc_iso
from .ha_client import (
    HAClient, HAError, HAUnreachable, MaybeSent, changed_at, domain_of, friendly_name, is_on, water_reading,
)

VERSION = "1.3.0"
STATIC_DIR = Path(__file__).resolve().parent / "static"
INGRESS_PEERS = frozenset({"172.30.32.2", "127.0.0.1", "::1"})

TICK_SECONDS = 5
SYNC_SECONDS = 300
FIRST_SYNC = timedelta(days=7)
SYNC_OVERLAP = timedelta(days=1)
HARVEST_SOON_DAYS = 14
MAX_WATER_MINUTES = 180
CONFIRM_SECONDS = 3  # how long Turn off waits for the device to say that it is off
SETTLE = timedelta(minutes=2)
HA_STARTING = "Home Assistant is still starting."
REMINDER_SECONDS = 30
REMINDER_WINDOW = timedelta(hours=3)  # how late a reminder may still go out when it couldn't in time
RETRY_MINUTES = (1, 5, 15, 30, 60)
FORECAST_SECONDS = 1800
FORECAST_KEEPS = 6 * 3600  # how long a forecast is used when there is no newer one
HOT_DAYS_AHEAD = 3
NEW_PLANT_DAYS = 21  # a plant this young is among the first to suffer from heat
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
MM_PER_UNIT = {"in": 25.4, "cm": 10.0}
DEFAULT_RAIN_MM = 5.0
DEFAULT_SOIL_LIMIT = 25.0  # percent, and only a starting point, as sensors differ a lot
DEFAULT_ROTATION_YEARS = 3
DEFAULT_OPTIONS = {"climate_zone": DEFAULT_ZONE, "notification_service": "", "default_unit": "metric"}

type Message = tuple[str, str]  # title and text

log = logging.getLogger("garden_manager")


def load_options() -> dict[str, str]:
    """Read the options chosen in Home Assistant, falling back to the defaults."""
    path = Path(os.environ.get("GARDEN_OPTIONS_PATH", "/data/options.json"))
    options = dict(DEFAULT_OPTIONS)
    if path.is_file():
        try:
            stored = json.loads(path.read_text(encoding="utf-8"))
            options |= {k: str(stored[k]).strip() for k in options if stored.get(k)}
        except (OSError, ValueError, AttributeError) as err:
            log.error("Could not read %s, using default options: %s", path, err)
    elif not os.environ.get("SUPERVISOR_TOKEN"):
        options["notification_service"] = "notify.mobile_app_demo_phone"
    return options


# ---------------------------------------------------------------------- request models

Compass = Literal["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
Month = Annotated[int, Field(ge=1, le=12)]
WaterEntity = Annotated[str, Field(pattern=r"^(switch|valve|script)\.[a-z0-9_]+$", max_length=255)]
SensorEntity = Annotated[str, Field(pattern=r"^(binary_sensor|sensor)\.[a-z0-9_]+$", max_length=255)]
WeatherEntity = Annotated[str, Field(pattern=r"^weather\.[a-z0-9_]+$", max_length=255)]
ClockTime = Annotated[str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]
Notes = Annotated[str, Field(max_length=2000)]


def _this_century(moment: date) -> date:
    if not 2000 <= moment.year < 2100:
        raise ValueError("Check the year.")
    return moment


Day = Annotated[date, AfterValidator(_this_century)]
Moment = Annotated[datetime, AfterValidator(_this_century)]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class BedIn(Model):
    name: str = Field(min_length=1, max_length=60)
    kind: Literal["bed", "pot", "planter"] = "bed"
    width_cm: int = Field(ge=10, le=2000)
    length_cm: int = Field(ge=10, le=2000)
    orientation: Compass = "N"
    sun: Literal["Full Sun", "Part Shade", "Full Shade"] = "Full Sun"
    notes: Notes = ""
    water_entity: WaterEntity | None = None
    water_minutes: int = Field(default=10, ge=1, le=MAX_WATER_MINUTES)
    rain_entity: SensorEntity | None = None
    rain_threshold: float | None = Field(default=None, gt=0, le=1000)
    soil_entity: SensorEntity | None = None
    soil_limit: float | None = Field(default=None, gt=0, le=100)

    @model_validator(mode="after")
    def _fits_its_kind(self) -> BedIn:
        if self.kind == "bed" and min(self.width_cm, self.length_cm) < 20:
            raise ValueError("A bed is at least 20 cm wide and long. Choose a pot for something smaller.")
        if self.kind == "pot":
            self.length_cm = self.width_cm  # round
        return self


class CropIn(Model):
    name: str = Field(min_length=1, max_length=60)
    family: str = Field(min_length=1, max_length=60)
    spacing_cm: int = Field(ge=2, le=500)
    days_to_maturity: int = Field(ge=1, le=3650)
    seedling_days: int = Field(default=0, ge=0, le=365)
    harvest_days: int = Field(default=28, ge=1, le=365)
    sun: Literal["Full Sun", "Part Shade"]
    water_needs: Literal["Low", "Medium", "High"]
    sow_months: list[Month] = []
    transplant_months: list[Month] = []
    harvest_months: list[Month] = []
    companions: list[str] = []
    antagonists: list[str] = []
    notes: Notes = ""
    is_tree: bool = False
    pot_cm: int | None = Field(default=None, ge=5, le=200)

    @field_validator("sow_months", "transplant_months", "harvest_months")
    @classmethod
    def _tidy_months(cls, months: list[int]) -> list[int]:
        return sorted(set(months))

    @model_validator(mode="after")
    def _tree_has_season(self) -> CropIn:
        if self.is_tree and not self.harvest_months:
            raise ValueError("Choose the months in which the tree bears fruit.")
        return self


class Spot(Model):
    x_cm: float = Field(ge=0)
    y_cm: float = Field(ge=0)


class PlantingIn(Model):
    bed_id: int
    crop_id: str
    method: Literal["seed", "seedling"] = "seedling"
    planted_on: Day | None = None
    variety: str = Field(default="", max_length=80)
    notes: Notes = ""
    positions: list[Spot] = Field(min_length=1, max_length=200)


class PlantEdit(Model):
    x_cm: float = Field(ge=0)
    y_cm: float = Field(ge=0)
    method: Literal["seed", "seedling"]
    planted_on: Day
    variety: str = Field(max_length=80)
    notes: Notes


class PastCropIn(Model):
    crop_id: str
    ended_on: Day
    x_cm: float = Field(ge=0)
    y_cm: float = Field(ge=0)
    width_cm: float = Field(gt=0)
    length_cm: float = Field(gt=0)


class RotationSettings(Model):
    years: int = Field(default=DEFAULT_ROTATION_YEARS, ge=0, le=10)  # 0 means no warnings


class HarvestIn(Model):
    weight_g: float | None = Field(default=None, gt=0, le=1_000_000)
    quantity: int | None = Field(default=None, ge=1, le=100_000)
    notes: Notes = ""
    occurred_at: Moment | None = None
    remove: bool = False
    group: bool = False


class RemoveIn(Model):
    reason: str = Field(default="", max_length=200)
    group: bool = False


class FeedIn(Model):
    product: str = Field(min_length=1, max_length=80)
    feed_type: Literal["liquid", "granular", "foliar"]
    dose_amount: float | None = Field(default=None, gt=0, le=100_000)
    dose_unit: Literal["mL", "g"] = "mL"
    dose_per: float | None = Field(default=None, gt=0, le=100_000)
    dose_per_unit: Literal["L", "m2", "plant"] = "L"
    interval_days: int = Field(ge=1, le=730)
    next_due: Day
    bed_id: int | None = None
    crop_id: str | None = None
    notes: Notes = ""


class ActivityIn(Model):
    type: Literal["watering", "feeding", "note"]
    bed_id: int | None = None
    occurred_at: Moment | None = None
    title: str = Field(default="", max_length=120)
    duration_min: float | None = Field(default=None, gt=0, le=1440)
    litres: float | None = Field(default=None, gt=0, le=100_000)
    notes: Notes = ""

    @model_validator(mode="after")
    def _has_content(self) -> ActivityIn:
        if self.type == "watering" and self.bed_id is None:
            raise ValueError("Choose the bed or pot you watered.")
        if self.type != "watering" and not (self.title or self.notes):
            raise ValueError("Write something to log.")
        return self


class WaterStart(Model):
    minutes: int | None = Field(default=None, ge=1, le=MAX_WATER_MINUTES)


class RainSettings(Model):
    rain_entity: SensorEntity | None = None
    rain_threshold: float = Field(default=DEFAULT_RAIN_MM, gt=0, le=1000)


class ReminderSettings(Model):
    daily: bool = False
    daily_at: ClockTime = "07:00"
    heat: bool = False
    heat_at: ClockTime = "18:00"  # the evening before
    heat_from: float = Field(default=38.0, ge=20, le=60)  # °C
    weather_entity: WeatherEntity | None = None

    @model_validator(mode="after")
    def _has_forecast(self) -> ReminderSettings:
        if self.heat and not self.weather_entity:
            raise ValueError("Choose where the forecast comes from.")
        return self


def apply_changes(model: type[Model], current: dict[str, Any], changes: dict[str, Any]) -> dict[str, Any]:
    """Validate a partial update as if the whole record had been sent."""
    try:
        merged = model.model_validate({k: current[k] for k in model.model_fields} | changes)
    except ValidationError as err:
        raise RequestValidationError(err.errors()) from err
    return merged.model_dump(mode="json")


# ---------------------------------------------------------------------- watering


@dataclass
class Closing:
    """How far Garden Manager has got with switching one run off. Only kept in memory."""

    last_on: datetime | None = None  # when the device last said that it was on
    accepted: bool = False  # Home Assistant carried out the command
    first_sent: float | None = None
    last_sent: float = 0.0

    def may_send(self) -> bool:
        """Every check for the first minute, then once a minute, to go easy on cloud services."""
        now = monotonic()
        if self.first_sent is None:
            self.first_sent = now
        elif now - self.first_sent > 60 and now - self.last_sent < 60:
            return False
        self.last_sent = now
        return True


def _away(state: dict[str, Any]) -> str:
    if state.get("missing"):
        return f"Home Assistant has no entity called {state['entity_id']}."
    return "The device is offline in Home Assistant."


def _went_off(run: dict[str, Any], state: dict[str, Any]) -> bool:
    """Whether the device has reported going off since the run began.

    A slow valve still says closed from before for a while, which means nothing yet.
    """
    return water_reading(state) == "off" and changed_at(state) >= parse_utc(run["started_at"]) + timedelta(seconds=1)


def _actual_end(run: dict[str, Any], state: dict[str, Any], last_on: datetime | None) -> tuple[datetime, str]:
    """When the water stopped, as far as anyone can tell, and a note for the log when that is unsure.

    state is what the device said just before the last command to switch off.
    """
    now, started = datetime.now(UTC), parse_utc(run["started_at"])
    if water_reading(state) == "on":
        return now, ""
    expected = last_on or parse_utc(run["ends_at"])
    if _went_off(run, state):
        if changed_at(state) <= expected + timedelta(minutes=1):
            return min(changed_at(state), now), ""
        # Garden Manager or the device was away, and the state only tells when it came back.
        return expected, "The run time is an estimate, because the connection was lost."
    if water_reading(state) == "unknown":
        return expected, "The device didn't confirm that it turned off."
    if expected - started >= SETTLE:
        return expected, "Home Assistant never reported this as on."
    return expected, ""


class Garden:
    """Shared state plus everything that involves both the database and Home Assistant."""

    def __init__(self, db: Database, ha: HAClient, options: dict[str, str]) -> None:
        self.db, self.ha, self.options = db, ha, options
        db.today = self.today
        self.meta: dict[str, Any] = {}
        self.timezone: tzinfo | None = None  # None means the system time zone
        self.location = ""
        self._closing: dict[int, Closing] = {}  # by run id
        self._water_lock = asyncio.Lock()
        self._sync_lock = asyncio.Lock()
        self._reminder_lock = asyncio.Lock()
        self._configured = False  # whether Home Assistant has told its time zone
        self._retries: dict[str, tuple[int, datetime]] = {}  # failed tries of a reminder, and when the next one is
        self.highs: dict[date, float] = {}  # forecast highs in °C
        self.forecast_error: str | None = None
        self._forecast_at = self._forecast_due = float("-inf")

    def now(self) -> datetime:
        return datetime.now(UTC).astimezone(self.timezone)

    def today(self) -> date:
        return self.now().date()

    def to_utc(self, moment: datetime | None) -> str:
        """Read a time without an offset as local garden time."""
        if moment is None:
            return utc_iso()
        moment = self._local(moment)
        if moment > datetime.now(UTC) + timedelta(minutes=5):
            raise Conflict("That time is in the future.")
        return utc_iso(moment)

    def _local(self, moment: datetime) -> datetime:
        if moment.tzinfo is not None:
            return moment
        return moment.replace(tzinfo=self.timezone) if self.timezone else moment.astimezone()

    def day_of(self, moment: str) -> date:
        """The local day of a stored time."""
        return parse_utc(moment).astimezone(self.timezone).date()

    def planting_time(self, planted_on: date) -> str:
        """Where a planting belongs in the activity log: now, or on its own day when that isn't today.

        One that is dated ahead stays out of sight until its day begins.
        """
        today = self.today()
        if planted_on == today:
            return utc_iso()
        return utc_iso(self._local(datetime.combine(planted_on, time(12) if planted_on < today else time(0))))

    async def refresh_config(self) -> None:
        config = await self.ha.get_config()
        self.location = config.get("location_name") or ""
        if name := config.get("time_zone"):
            try:
                self.timezone = ZoneInfo(name)
            except (OSError, ValueError, LookupError):
                log.warning("Unknown time zone %r, using the system time zone", name)
        self._configured = True

    # A run is stored before anything is switched on, and it stays active until the device itself
    # says that it is off. So neither a crash here nor a device that is offline when the time is up
    # makes Garden Manager forget a valve. A run of 0 minutes is a start that failed: it is only
    # watched, in case the command got through after all.

    async def active_run(self, entity_id: str) -> dict[str, Any] | None:
        return next((r for r in await run_in_threadpool(self.db.active_runs) if r["entity_id"] == entity_id), None)

    async def _update_run(self, run: dict[str, Any], **values: Any) -> None:
        await run_in_threadpool(self.db.update_run, run["id"], **values)
        run.update(values)

    async def _ha_started(self) -> bool:
        """Whether Home Assistant is up. Until it is, it shows states from before it restarted."""
        return (await self.ha.get_config()).get("state", "RUNNING") == "RUNNING"

    async def _read(self, entity_id: str) -> dict[str, Any]:
        """The state right now. An entity that Home Assistant doesn't have counts as unavailable."""
        try:
            return await self.ha.get_state(entity_id)
        except HAError as err:
            if err.status != 404:
                raise
            return {"entity_id": entity_id, "state": "unavailable", "missing": True}

    async def _settled(self, entity_id: str, seconds: float) -> dict[str, Any]:
        """The state once it no longer says on, or when these seconds have passed."""
        give_up = monotonic() + seconds
        while True:
            state = await self._read(entity_id)
            if water_reading(state) != "on" or monotonic() >= give_up:
                return state
            await asyncio.sleep(0.25)

    async def start_water(self, bed: dict[str, Any], minutes: int) -> None:
        entity_id = bed["water_entity"]
        if not entity_id:
            raise Conflict("Link this bed to a switch, valve or script first.")
        script = domain_of(entity_id) == "script"
        async with self._water_lock:
            if not await self._ha_started():
                raise HAError(f"{HA_STARTING} Try again in a minute.", 503)
            state = await self.ha.get_state(entity_id)
            if water_reading(state) == "unavailable":
                raise HAError("Home Assistant says that entity is unavailable, so watering wasn't started.", 409)
            if is_on(state["state"]):
                raise Conflict("That zone is already on.")
            earlier = await self.active_run(entity_id)
            if earlier and not earlier["minutes"]:  # the new run looks after the valve from here
                await self._finish_run(earlier, "failed", datetime.now(UTC))
            run = await run_in_threadpool(self.db.start_run, entity_id, datetime.now(UTC), minutes)
            try:
                await ha_client.set_water(self.ha, entity_id, True)
            except HAError as err:
                raise await self._start_failed(run, err) from err
            if script:
                # A script decides for itself how long it runs, so there is nothing to time.
                await self._finish_run(run, "started", datetime.now(UTC), timed=False)

    async def _start_failed(self, run: dict[str, Any], err: HAError) -> HAError:
        """Make sure that a start that went wrong leaves nothing running. Returns the error to show."""
        await self._update_run(run, minutes=0)
        script = domain_of(run["entity_id"]) == "script"
        if err.refused or script:  # turning a script off could leave its tap open
            await self._finish_run(run, "failed", datetime.now(UTC))
            return err if err.refused else HAError(
                f"{err} Check whether the script is running before you try again.", err.status)
        # The command may have arrived even though the answer did not.
        if await self._close(run):
            return err
        return HAError(f"{err} The water may be on. Garden Manager will keep trying to turn it off, "
                       "so check the tap if you can.", err.status)

    async def stop_water(self, bed: dict[str, Any]) -> None:
        entity_id = bed["water_entity"]
        if not entity_id:
            raise Conflict("This bed isn't linked to a watering entity.")
        if domain_of(entity_id) == "script":
            raise Conflict("A script turns its own water off. Stopping it early could leave the tap open.")
        async with self._water_lock:
            if run := await self.active_run(entity_id):
                self._closing.pop(run["id"], None)  # someone is waiting, so send the command right away
                await self._close(run, wait=CONFIRM_SECONDS)
                if run["last_error"]:  # merely being slow to confirm isn't one
                    raise HAError(f"{run['last_error']} Garden Manager will keep trying to turn it off, "
                                  "so check the tap if you can.")
                return
            if not await self._ha_started():
                raise HAError(f"{HA_STARTING} Try again in a minute.", 503)
            await ha_client.set_water(self.ha, entity_id, False)
            state = await self._settled(entity_id, CONFIRM_SECONDS)
            if water_reading(state) == "unavailable":
                raise HAError(f"{_away(state)} It couldn't be turned off, so check the tap if you can.")

    async def _close(self, run: dict[str, Any], wait: float = 0) -> bool:
        """Switch a run off, and finish it once the device says that it is off.

        Home Assistant answers OK, and does nothing, when a device is offline or still loading, so
        its answer proves nothing. Until the device confirms, the run stays active and check_runs
        tries again. What is in the way, if anything, is left in run["last_error"]. Returns whether
        the device is off.
        """
        entity_id = run["entity_id"]
        if run["ends_at"] > utc_iso():
            await self._update_run(run, ends_at=utc_iso())
        progress = self._closing.setdefault(run["id"], Closing())
        before, reading, problem = {"entity_id": entity_id, "state": "unavailable"}, "unavailable", None
        try:
            started = await self._ha_started()
            before = await self._read(entity_id)
            reading = water_reading(before)
            unsure = reading == "unknown" or reading == "off" and not progress.accepted
            if (reading == "on" or started and unsure) and progress.may_send():
                try:
                    await ha_client.set_water(self.ha, entity_id, False)
                    progress.accepted = True
                except HAError as err:
                    problem = str(err)
                reading = water_reading(await self._settled(entity_id, 0 if problem else wait))
            if reading in {"off", "unknown"} and not started:
                reading, problem = "unavailable", HA_STARTING
        except HAError as err:
            reading, problem = "unavailable", str(err)

        now = datetime.now(UTC)
        late, planned = now - parse_utc(run["ends_at"]), timedelta(minutes=run["minutes"])
        full_time = parse_utc(run["ends_at"]) - parse_utc(run["started_at"]) >= planned
        done, status, ended, note = False, "completed" if full_time else "stopped", now, ""
        if "on" in {water_reading(before), reading}:
            progress.last_on = now
        if reading == "unavailable":
            self._closing[run["id"]] = Closing(last_on=progress.last_on)  # start afresh when it is back
            problem = problem or _away(before)
            if before.get("missing") and late > timedelta(hours=1) \
                    and not await run_in_threadpool(self.db.beds_using, entity_id):
                # Removed from Home Assistant and unlinked here, so there is nothing left to turn off.
                done, status = True, "failed"
        elif reading == "on":
            if late > timedelta(seconds=30):  # a slow device gets time to answer first
                problem = problem or "The device hasn't confirmed that it's off."
        elif not run["minutes"]:
            done = late >= SETTLE  # a start that timed out could still take effect until then
        else:
            # Some integrations raise an error when told to close what is closed already, and some
            # devices never report back. Neither should keep a run open for good.
            done = progress.accepted and reading == "off" or late >= SETTLE and (
                progress.accepted or _went_off(run, before))
            problem = problem or (None if progress.accepted else run["last_error"])
            ended, note = _actual_end(run, before, progress.last_on)

        if done:
            await self._finish_run(run, status, ended, note)
        elif problem != run["last_error"]:
            if problem:
                log.error("%s isn't confirmed off, still trying: %s", entity_id, problem)
            await self._update_run(run, last_error=problem)
        return reading == "off" and (done or progress.accepted)

    async def _finish_run(self, run: dict[str, Any], status: str, ended: datetime, note: str = "",
                          timed: bool = True) -> None:
        """Stop tracking a run and log it for each bed it watered.

        A start that failed isn't logged here. If any water did run, the history sync finds it.
        """
        self._closing.pop(run["id"], None)
        await self._update_run(run, status=status if run["minutes"] else "failed", ended_at=utc_iso(ended),
                               last_error=None)
        if not run["minutes"]:
            return
        elapsed = max(0.0, (ended - parse_utc(run["started_at"])).total_seconds() / 60)
        for bed in await run_in_threadpool(self.db.beds_using, run["entity_id"]):
            await run_in_threadpool(self.db.add_activity, {
                "type": "watering", "source": "app", "title": "Watered", "notes": note,
                "occurred_at": run["started_at"], "bed_id": bed["id"],
                "entity_id": run["entity_id"], "duration_min": round(elapsed, 1) if timed else None,
            })

    async def check_runs(self) -> None:
        """Switch off runs whose time is up, and keep at it until each device confirms."""

        async def check(run: dict[str, Any]) -> None:
            try:
                time_is_up = datetime.now(UTC) >= parse_utc(run["ends_at"])
                if time_is_up or await self._closed_elsewhere(run):
                    await self._close(run)
            except Exception:
                log.exception("Could not check %s", run["entity_id"])

        # Side by side, so that trouble with one valve never keeps another one open.
        async with self._water_lock:
            await asyncio.gather(*map(check, await run_in_threadpool(self.db.active_runs)))

    async def _closed_elsewhere(self, run: dict[str, Any]) -> bool:
        """Whether someone switched a running zone off from outside Garden Manager."""
        if datetime.now(UTC) - parse_utc(run["started_at"]) < timedelta(minutes=1):
            return False  # the first reports after opening can be out of date
        try:
            state = (await self.ha.get_states()).get(run["entity_id"])
            return state is not None and _went_off(run, state) and await self._ha_started() \
                and _went_off(run, await self._read(run["entity_id"]))
        except HAError:
            return False

    async def stop_all(self) -> None:
        """Close everything Garden Manager opened before it shuts down."""

        async def stop(run: dict[str, Any]) -> None:
            closed = False
            try:
                async with asyncio.timeout(12):
                    closed = await self._close(run, wait=6)
            except TimeoutError:
                pass
            except Exception:
                log.exception("Could not switch off %s", run["entity_id"])
            if not closed:
                log.error("%s isn't confirmed off. Trying again at the next start.", run["entity_id"])

        async with self._water_lock:
            await asyncio.gather(*map(stop, await run_in_threadpool(self.db.active_runs)))

    async def sync_history(self) -> int:
        """Copy irrigation that Home Assistant ran by itself into the activity log."""
        added, unread = 0, []
        async with self._sync_lock:
            beds = await run_in_threadpool(self.db.list_beds)
            for entity_id in sorted({b["water_entity"] for b in beds if b["water_entity"]}):
                try:
                    added += await self._sync_entity(entity_id, [b for b in beds if b["water_entity"] == entity_id])
                except HAUnreachable:
                    raise
                except HAError as err:
                    if err.status == 404:
                        log.warning("Home Assistant has no history for %s", entity_id)
                    else:
                        unread.append(entity_id)
        if unread:
            raise HAError(f"Home Assistant couldn't read the history of {', '.join(unread)}. "
                          "Any other zones are up to date.")
        return added

    async def _sync_entity(self, entity_id: str, beds: list[dict[str, Any]]) -> int:
        added, now, key = 0, datetime.now(UTC), _sync_key(entity_id)
        last = await run_in_threadpool(self.db.get_setting, key)
        start = max(now - FIRST_SYNC, parse_utc(last) - SYNC_OVERLAP) if last else now - FIRST_SYNC
        history = await self.ha.get_history(entity_id, start, now)
        name = friendly_name((await self.ha.get_states()).get(entity_id) or {"entity_id": entity_id})
        for begun, ended in ha_client.on_periods(history, start):
            if await run_in_threadpool(self.db.run_covers, entity_id, begun, timedelta(minutes=2)):
                continue  # already logged by _finish_run
            for bed in beds:
                added += await run_in_threadpool(self.db.add_synced_activity, {
                    "type": "watering", "title": f"{name} ran", "occurred_at": utc_iso(begun),
                    "bed_id": bed["id"], "bed_name": bed["name"], "entity_id": entity_id,
                    "duration_min": round((ended - begun).total_seconds() / 60, 1),
                    "external_key": f"ha:{entity_id}:{bed['id']}:{int(begun.timestamp())}",
                })
        await run_in_threadpool(self.db.set_setting, key, utc_iso(now))
        return added

    def _rain_status(self, bed: dict[str, Any], default: dict[str, Any],
                     states: dict[str, dict[str, Any]]) -> dict[str, Any] | None:
        entity_id = bed["rain_entity"] or default["rain_entity"]
        if not entity_id:
            return None
        state = states.get(entity_id) or {"entity_id": entity_id, "state": "unavailable"}
        numeric = _number(state["state"]) is not None
        unit = (state.get("attributes") or {}).get("unit_of_measurement") or ""
        # Limits are entered in mm. Compare, and show, in the unit that the sensor uses.
        threshold = (bed["rain_threshold"] or default["rain_threshold"]) / MM_PER_UNIT.get(unit.partition("/")[0], 1)
        return {
            "entity_id": entity_id, "name": friendly_name(state), "state": state["state"], "unit": unit,
            "threshold": round(threshold, 2) if numeric else None,
            "paused": ha_client.rain_skip_active(entity_id, state["state"], threshold),
            "own": bool(bed["rain_entity"]),
        }

    def _soil_status(self, bed: dict[str, Any], states: dict[str, dict[str, Any]]) -> dict[str, Any] | None:
        """How moist the soil is. dry is None while the sensor doesn't say."""
        entity_id = bed["soil_entity"]
        if not entity_id:
            return None
        state = states.get(entity_id) or {"entity_id": entity_id, "state": "unavailable"}
        value, limit, dry = _number(state["state"]), bed["soil_limit"] or DEFAULT_SOIL_LIMIT, None
        if value is not None:
            dry = value < limit
        elif state["state"].lower() in {"on", "off"}:
            dry = not is_on(state["state"])  # a moisture binary sensor is on when it is wet
        return {
            "entity_id": entity_id, "name": friendly_name(state), "state": state["state"], "value": value,
            "unit": (state.get("attributes") or {}).get("unit_of_measurement") or "",
            "limit": None if value is None else limit, "dry": dry,
        }

    def rain_settings(self) -> dict[str, Any]:
        return RainSettings.model_validate(self.db.get_setting("rain", {})).model_dump()

    async def watering_overview(self) -> dict[str, Any]:
        """Live state of every bed's zone. Still useful, with less in it, when HA is down."""
        beds = await run_in_threadpool(self.db.list_beds)
        last = await run_in_threadpool(self.db.last_watered)
        runs = {r["entity_id"]: r for r in await run_in_threadpool(self.db.active_runs)}
        rain = await run_in_threadpool(self.rain_settings)
        states, error = {}, None
        try:
            states = await self.ha.get_states()
        except HAError as err:
            error = str(err)
        zones = []
        for bed in beds:
            entity_id, state = bed["water_entity"], None
            if entity_id:
                state = states.get(entity_id) or {"entity_id": entity_id, "state": "unavailable"}
            run = runs.get(entity_id)
            zones.append({
                "bed_id": bed["id"], "bed_name": bed["name"], "minutes": bed["water_minutes"],
                "entity_id": entity_id,
                "entity_name": friendly_name(state) if state else None,
                "domain": domain_of(entity_id) if entity_id else None,
                "state": state["state"] if state else None,
                # Also on while a run is active, so that it can always be turned off.
                "on": bool(state and is_on(state["state"]) or run and run["minutes"]),
                "run": {k: run[k] for k in ("started_at", "ends_at", "minutes", "last_error")} if run else None,
                "last_watered": last.get(bed["id"]),
                "rain": self._rain_status(bed, rain, states),
                "soil": self._soil_status(bed, states),
            })
        default = self._rain_status({"rain_entity": None, "rain_threshold": None}, rain, states)
        return {"zones": zones, "rain": default, "rain_settings": rain, "error": error}

    def due_summary(self) -> dict[str, Any]:
        """Feeds that are due and crops that are ready, or nearly ready, to pick."""
        today = self.today()
        feeds = self.db.list_feeds()
        groups: dict[tuple[Any, ...], dict[str, Any]] = {}
        for plant in self.db.list_plants():
            first, last = date.fromisoformat(plant["harvest_from"]), date.fromisoformat(plant["harvest_to"])
            if not first - timedelta(days=HARVEST_SOON_DAYS) <= today <= last + timedelta(days=30):
                continue
            key = (plant["bed_id"], plant["crop_id"], plant["planted_on"], plant["method"])
            group = groups.setdefault(key, {
                k: plant[k] for k in ("bed_id", "bed_name", "crop_id", "crop_name", "harvest_from", "harvest_to")
            } | {"plant_id": plant["id"], "count": 0, "days": (first - today).days, "past": today > last})
            group["count"] += 1
        month = today.month
        return {
            "feeds_due": [f for f in feeds if f["next_due"] <= today.isoformat()],
            "feeds_next": [f for f in feeds if f["next_due"] > today.isoformat()][:3],
            "harvest": sorted(groups.values(), key=lambda g: g["harvest_from"]),
            "plant_now": [
                {"id": c["id"], "name": c["name"], "family": c["family"],
                 "sow": month in c["sow_months"], "transplant": month in c["transplant_months"], "is_tree": c["is_tree"]}
                for c in self.db.list_crops() if month in {*c["sow_months"], *c["transplant_months"]}
            ],
        }

    # Automatic reminders go out once a day each. When one can't be sent it is tried again, further and
    # further apart, for as long as it is still useful. One that may have arrived isn't sent twice.

    def reminder_settings(self) -> ReminderSettings:
        return ReminderSettings.model_validate(self.db.get_setting("reminders", {}))

    async def save_reminders(self, settings: ReminderSettings) -> None:
        """Store the settings. A reminder that was switched on or moved starts the next time its hour comes."""
        async with self._reminder_lock:
            before = await run_in_threadpool(self.reminder_settings)
            if settings.heat and (not before.heat or settings.weather_entity != before.weather_entity):
                await self._read_forecast(settings.weather_entity)  # so that a wrong choice shows right away
            state, now = await run_in_threadpool(self.db.get_setting, "reminded", {}), self.now()
            for kind in ("daily", "heat"):
                at = getattr(settings, f"{kind}_at")
                if getattr(settings, kind) and (not getattr(before, kind) or at != getattr(before, f"{kind}_at")):
                    done = now.date().isoformat() if now.time() >= time.fromisoformat(at) else None
                    state[kind] = state.get(kind, {}) | {"day": done, "error": None}
                    self._retries.pop(kind, None)
            await run_in_threadpool(self.db.set_setting, "reminders", settings.model_dump())
            await run_in_threadpool(self.db.set_setting, "reminded", state)

    async def _read_forecast(self, entity_id: str | None) -> None:
        if not self._configured:
            await self.refresh_config()  # its time zone decides on which day a forecast falls
        self.highs = await ha_client.daily_highs(self.ha, entity_id or "", self.timezone)
        self.forecast_error, self._forecast_at = None, monotonic()
        self._forecast_due = self._forecast_at + FORECAST_SECONDS

    async def check_reminders(self) -> None:
        """Send the automatic reminders whose time has come, and keep the forecast fresh."""
        async with self._reminder_lock:
            settings = await run_in_threadpool(self.reminder_settings)
            if not (settings.daily or settings.heat):
                return
            if not self._configured:
                await self.refresh_config()  # without its time zone, the time of day means nothing
            if settings.heat and monotonic() >= self._forecast_due:
                try:
                    await self._read_forecast(settings.weather_entity)
                except HAError as err:
                    self.forecast_error, self._forecast_due = str(err), monotonic() + 120
            if not self.options["notification_service"]:
                return
            if settings.daily:
                await self._remind("daily", settings.daily_at, self._daily_reminder)
            if settings.heat:
                await self._remind("heat", settings.heat_at, lambda _: self._heat_reminder(settings.heat_from))

    async def _remind(self, kind: str, at: str,
                      compose: Callable[[dict[str, Any]], Awaitable[tuple[Message | None, dict[str, Any]]]]) -> None:
        """Send one reminder if it is due. compose gives the message, if any, and what to remember."""
        now = self.now()
        start = datetime.combine(now.date(), time.fromisoformat(at), now.tzinfo)
        tries, again = self._retries.get(kind, (0, start))
        if again < start:  # that was another day
            tries, again = 0, start
        state = await run_in_threadpool(self.db.get_setting, "reminded", {})
        mine, today = state.get(kind, {}), now.date().isoformat()
        if mine.get("day") == today or not (again <= now < start + REMINDER_WINDOW):
            return
        try:
            message, result = await compose(mine)
            result |= {"day": today, "error": None}
            if message:
                try:
                    target = await self.notify(*message)
                    log.info("Sent the %s reminder to %s", kind, target)
                except MaybeSent as err:
                    result["error"] = str(err)
        except (HAError, Conflict) as err:
            log.warning("The %s reminder couldn't be sent: %s", kind, err)
            result = {"error": str(err)}
            wait = RETRY_MINUTES[min(tries, len(RETRY_MINUTES) - 1)]
            self._retries[kind] = (tries + 1, now + timedelta(minutes=wait))
        await run_in_threadpool(self.db.set_setting, "reminded", state | {kind: mine | result})

    async def daily_message(self, told: Collection[int] = ()) -> tuple[str, list[int]]:
        """What there is to do today, or nothing, and the ids of all plants that are ready to pick.

        Plants in told have been mentioned before, so they are left out.
        """
        overview = await self.watering_overview()
        if overview["error"]:
            raise HAError(overview["error"])
        dry = [z for z in overview["zones"] if z["soil"] and z["soil"]["dry"]]
        return await run_in_threadpool(self._due_text, told, dry)

    def _due_text(self, told: Collection[int], dry: list[dict[str, Any]]) -> tuple[str, list[int]]:
        today = self.today()

        def feed_line(feed: dict[str, Any]) -> str:
            where = " in ".join(filter(None, (feed["crop_name"], feed["bed_name"])))
            late = (today - date.fromisoformat(feed["next_due"])).days
            dose = f", {text}" if (text := format_dose(feed)) else ""
            overdue = f" ({late} {'day' if late == 1 else 'days'} overdue)" if late else ""
            return f"{feed['product']} for {where}{dose}{overdue}"

        def soil_line(zone: dict[str, Any]) -> str:
            soil = zone["soil"]
            reading = "" if soil["value"] is None else f", {soil['value']:g} {soil['unit']}".rstrip()
            return f"{zone['bed_name']}{reading}"

        ripe = [p for p in self.db.list_plants() if p["harvest_from"] <= today.isoformat() <= p["harvest_to"]]
        ripe.sort(key=lambda p: p["harvest_from"])
        news = [f"{p['crop_name']} in {p['bed_name']}" for p in ripe if p["id"] not in told]
        lists = {
            "Feeds due:": [feed_line(f) for f in self.db.list_feeds() if f["next_due"] <= today.isoformat()],
            "Ready to harvest:": dict.fromkeys(news),
            "Dry soil:": [soil_line(z) for z in dry],
        }
        lines = [line for title, items in lists.items() if items for line in (title, *(f"• {i}" for i in items))]
        return "\n".join(lines), [p["id"] for p in ripe]

    async def _daily_reminder(self, state: dict[str, Any]) -> tuple[Message | None, dict[str, Any]]:
        text, ripe = await self.daily_message(state.get("told", ()))
        return ("In the garden today", text) if text else None, {"told": ripe}

    @property
    def forecast_is_old(self) -> bool:
        return monotonic() - self._forecast_at > FORECAST_KEEPS

    def hot_days(self, heat_from: float) -> list[tuple[date, float]]:
        """Today and the next few days, as far as they are forecast to be hot."""
        if self.forecast_is_old:
            return []
        days = [self.today() + timedelta(days=n) for n in range(HOT_DAYS_AHEAD + 1)]
        return [(day, self.highs[day]) for day in days if self.highs.get(day, -100) >= heat_from]

    def heat_risk(self) -> list[dict[str, Any]]:
        """What is growing that suffers first on a hot day: crops that like shade, then new plants."""
        today, crops = self.today(), {c["id"]: c for c in self.db.list_crops()}
        found: dict[tuple[int, str], dict[str, Any]] = {}
        for plant in self.db.list_plants():
            age = (today - date.fromisoformat(plant["planted_on"])).days
            shade = crops.get(plant["crop_id"], {}).get("sun") == "Part Shade"
            if age >= 0 and (shade or age <= NEW_PLANT_DAYS):
                row = found.setdefault((plant["bed_id"], plant["crop_id"]), {
                    "crop_name": plant["crop_name"], "bed_name": plant["bed_name"], "new": not shade, "age": age})
                row["age"] = min(age, row["age"])
        return sorted(found.values(), key=lambda r: (r["new"], r["crop_name"], r["bed_name"]))

    def degrees(self, celsius: float) -> str:
        return f"{celsius * 1.8 + 32:.0f} °F" if self.options["default_unit"] == "imperial" else f"{celsius:.0f} °C"

    async def _heat_reminder(self, heat_from: float) -> tuple[Message | None, dict[str, Any]]:
        tomorrow = self.today() + timedelta(days=1)
        if self.forecast_is_old:
            raise HAError(self.forecast_error or "There is no recent forecast.")
        if tomorrow not in self.highs:
            raise HAError("The forecast doesn't cover tomorrow.")
        hot, plants = dict(self.hot_days(heat_from)), await run_in_threadpool(self.db.list_plants)
        if tomorrow not in hot or not any(p["planted_on"] <= tomorrow.isoformat() for p in plants):
            return None, {}
        lines = ["Water early in the morning, and put up shade cloth if you have it."]
        if risk := await run_in_threadpool(self.heat_risk):
            lines.append("Look after these first:")
            for row in risk:
                age = {0: "today", 1: "yesterday"}.get(row["age"], f"{row['age']} days ago")
                note = f", planted {age}" if row["new"] else ""
                lines.append(f"• {row['crop_name']} in {row['bed_name']}{note}")
        later = [f"{self.degrees(high)} on {WEEKDAYS[day.weekday()]}" for day, high in hot.items() if day > tomorrow]
        if later:
            lines.append(f"More heat after that: {' and '.join(later)}.")
        return (f"Hot day tomorrow: {self.degrees(hot[tomorrow])}", "\n".join(lines)), {}

    def reminders_overview(self) -> dict[str, Any]:
        """The settings, when each reminder is next, what went wrong last, and the hot days ahead."""
        settings, state, now = self.reminder_settings(), self.db.get_setting("reminded", {}), self.now()
        upcoming, errors = {}, []
        for kind in ("daily", "heat"):
            if getattr(settings, kind):
                mine = state.get(kind, {})
                start = datetime.combine(now.date(), time.fromisoformat(getattr(settings, f"{kind}_at")), now.tzinfo)
                done = mine.get("day") == now.date().isoformat() or now >= start + REMINDER_WINDOW
                upcoming[kind] = (start + timedelta(days=1) if done else start).isoformat()
                errors += [mine["error"]] if mine.get("error") else []
        hot = self.hot_days(settings.heat_from) if settings.heat else []
        return settings.model_dump() | {
            "service": self.options["notification_service"], "next": upcoming, "errors": errors,
            "forecast_error": self.forecast_error if settings.heat and self.forecast_is_old else None,
            "hot": [{"day": day.isoformat(), "high": round(high, 1)} for day, high in hot],
            "at_risk": self.heat_risk() if hot else [],
        }

    async def notify(self, title: str, message: str) -> str:
        target = self.options["notification_service"]
        if not target:
            raise Conflict("Set notification_service in the Garden Manager configuration first.")
        await ha_client.send_notification(self.ha, target, title, message)
        return target


def _sync_key(entity_id: str) -> str:
    return f"synced:{entity_id}"


def _number(text: str) -> float | None:
    """A sensor state as a number, or None when it isn't one."""
    try:
        value = float(text)
    except ValueError:
        return None
    return value if math.isfinite(value) else None


async def repeat(job: Callable[[], Awaitable[Any]], seconds: float, name: str) -> None:
    """Run a job forever. A failure is logged and never ends the loop."""
    while True:
        try:
            await job()
        except HAError as err:
            log.warning("%s: %s", name, err)
        except Exception:
            log.exception("%s failed", name)
        await asyncio.sleep(seconds)


# ---------------------------------------------------------------------- application


class IngressOnly:
    """Refuse connections that don't come from the Home Assistant ingress proxy.

    Ingress has already authenticated the user, so nothing else may talk to this server.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and (scope.get("client") or ("",))[0] not in INGRESS_PEERS:
            await JSONResponse({"detail": "Open Garden Manager from Home Assistant."}, 403)(scope, receive, send)
            return
        await self.app(scope, receive, send)


def readable_errors(errors: Any) -> str:
    """Turn validation errors into sentences a person can act on."""
    lines = []
    for err in errors:
        field = next((str(p) for p in reversed(err["loc"]) if isinstance(p, str) and p != "body"), "")
        message = err["msg"].removeprefix("Value error, ")
        lines.append(f"{field.replace('_', ' ').capitalize()}: {message}" if field else message)
    return ". ".join(dict.fromkeys(line.rstrip(".") for line in lines)) + "."


def create_app(db: Database | None = None, ha: HAClient | None = None,
               options: dict[str, str] | None = None) -> FastAPI:
    supervised = bool(os.environ.get("SUPERVISOR_TOKEN"))
    garden = Garden(db or Database(), ha or ha_client.create_client(), options or load_options())

    async def sync_job() -> None:
        await garden.refresh_config()
        await garden.sync_history()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        garden.meta = await run_in_threadpool(garden.db.initialise, garden.options["climate_zone"])
        log.info("Garden Manager %s ready (%s mode, database %s)", VERSION, garden.ha.mode, garden.db.path)
        jobs = [
            asyncio.create_task(repeat(garden.check_runs, TICK_SECONDS, "Watering check")),
            asyncio.create_task(repeat(sync_job, SYNC_SECONDS, "Home Assistant sync")),
            asyncio.create_task(repeat(garden.check_reminders, REMINDER_SECONDS, "Reminders")),
        ]
        yield
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
        await garden.stop_all()
        await garden.ha.close()

    app = FastAPI(
        title="Garden Manager", version=VERSION, lifespan=lifespan,
        # Swagger UI needs absolute URLs and a CDN, so it is only offered on a desktop.
        docs_url=None if supervised else "/api/docs", redoc_url=None,
        openapi_url=None if supervised else "/api/openapi.json",
        redirect_slashes=False,  # a redirect would escape the ingress path
    )
    app.state.garden = garden
    if supervised:
        app.add_middleware(IngressOnly)
    db = garden.db

    @app.exception_handler(NotFound)
    async def not_found(_: Request, err: NotFound) -> JSONResponse:
        return JSONResponse({"detail": str(err)}, 404)

    @app.exception_handler(Conflict)
    async def conflict(_: Request, err: Conflict) -> JSONResponse:
        return JSONResponse({"detail": str(err)}, 409)

    @app.exception_handler(HAError)
    async def ha_failed(_: Request, err: HAError) -> JSONResponse:
        return JSONResponse({"detail": str(err)}, err.status)

    @app.exception_handler(OverflowError)
    async def out_of_range(_: Request, __: OverflowError) -> JSONResponse:
        return JSONResponse({"detail": "That number or date is out of range."}, 422)

    @app.exception_handler(RequestValidationError)
    async def invalid(_: Request, err: RequestValidationError) -> JSONResponse:
        return JSONResponse({"detail": readable_errors(err.errors())}, 422)

    # ---------------------------------------------------------------- general

    @app.get("/", include_in_schema=False)
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})

    @app.get("/api/health")
    def health() -> dict[str, str]:
        db.get_setting("health")
        return {"status": "ok"}

    @app.get("/api/status")
    async def status() -> dict[str, Any]:
        connected, error = True, None
        try:
            await garden.ha.get_states()
        except HAError as err:
            connected, error = False, str(err)
        now = garden.now()
        season = next((s for s in garden.meta["seasons"] if now.month in s["months"]), None)
        return {
            "version": VERSION, "mode": garden.ha.mode, "connected": connected, "error": error,
            "today": now.date().isoformat(), "time_zone": getattr(garden.timezone, "key", None),
            "location": garden.location, "options": garden.options,
            "region": garden.meta["region"]["name"], "season": season,
            "max_water_minutes": MAX_WATER_MINUTES,
        }

    @app.get("/api/dashboard")
    def dashboard() -> dict[str, Any]:
        return garden.due_summary()

    # ---------------------------------------------------------------- crops

    @app.get("/api/crops")
    def list_crops() -> list[dict[str, Any]]:
        return db.list_crops()

    @app.post("/api/crops", status_code=201)
    def create_crop(crop: CropIn) -> dict[str, Any]:
        return db.create_crop(crop.model_dump())

    @app.patch("/api/crops/{crop_id}")
    def update_crop(crop_id: str, changes: dict[str, Any]) -> dict[str, Any]:
        return db.update_crop(crop_id, apply_changes(CropIn, db.get_crop(crop_id), changes))

    @app.post("/api/crops/{crop_id}/reset")
    def reset_crop(crop_id: str) -> dict[str, Any]:
        return db.reset_crop(crop_id, garden.options["climate_zone"])

    @app.delete("/api/crops/{crop_id}", status_code=204)
    def delete_crop(crop_id: str) -> None:
        db.delete_crop(crop_id)

    # ---------------------------------------------------------------- beds and plants

    @app.get("/api/beds")
    def list_beds() -> list[dict[str, Any]]:
        return db.list_beds()

    @app.post("/api/beds", status_code=201)
    def create_bed(bed: BedIn) -> dict[str, Any]:
        if bed.water_entity:
            db.set_setting(_sync_key(bed.water_entity), None)  # read its past week again for this bed
        return db.create_bed(bed.model_dump())

    @app.patch("/api/beds/{bed_id}")
    async def update_bed(bed_id: int, changes: dict[str, Any]) -> dict[str, Any]:
        current = await run_in_threadpool(db.get_bed, bed_id)
        values = apply_changes(BedIn, current, changes)
        if values["water_entity"] != current["water_entity"]:
            await _require_idle(current)
            if values["water_entity"]:
                await run_in_threadpool(db.set_setting, _sync_key(values["water_entity"]), None)
        return await run_in_threadpool(db.update_bed, bed_id, values)

    @app.delete("/api/beds/{bed_id}", status_code=204)
    async def delete_bed(bed_id: int) -> None:
        await _require_idle(await run_in_threadpool(db.get_bed, bed_id))
        await run_in_threadpool(db.delete_bed, bed_id)

    async def _require_idle(bed: dict[str, Any]) -> None:
        run = await garden.active_run(bed["water_entity"])
        # A device that can't be reached mustn't lock its bed for good. It is turned off when it returns.
        if run and run["minutes"] and not (run["last_error"] and run["ends_at"] <= utc_iso()):
            raise Conflict(f"{bed['name']} is being watered. Turn the water off first.")

    @app.get("/api/plants")
    def list_plants(bed_id: int | None = None, archived: bool = False) -> list[dict[str, Any]]:
        return db.list_plants(bed_id, archived)

    @app.post("/api/plants", status_code=201)
    def create_plants(planting: PlantingIn) -> list[dict[str, Any]]:
        values = planting.model_dump(mode="json", exclude={"positions"})
        planted_on = planting.planted_on or garden.today()
        values["planted_on"] = planted_on.isoformat()
        return db.create_plants(values, [p.model_dump() for p in planting.positions], garden.planting_time(planted_on))

    @app.patch("/api/plants/{plant_id}")
    def update_plant(plant_id: int, changes: dict[str, Any]) -> dict[str, Any]:
        values = apply_changes(PlantEdit, db.get_plant(plant_id), changes)
        return db.update_plant(plant_id, values, garden.planting_time(date.fromisoformat(values["planted_on"])))

    @app.post("/api/plants/{plant_id}/harvest")
    def harvest_plant(plant_id: int, harvest: HarvestIn) -> dict[str, Any]:
        at = garden.to_utc(harvest.occurred_at)
        return db.finish_plant(
            plant_id, today=garden.day_of(at).isoformat(), occurred_at=at, harvest=True,
            archive=harvest.remove, group=harvest.group, weight_g=harvest.weight_g,
            quantity=harvest.quantity, notes=harvest.notes,
        )

    @app.get("/api/harvests")
    def list_harvests() -> list[dict[str, Any]]:
        return db.list_harvests()

    @app.post("/api/plants/{plant_id}/remove")
    def remove_plant(plant_id: int, removal: RemoveIn) -> dict[str, Any]:
        return db.finish_plant(
            plant_id, today=garden.today().isoformat(), occurred_at=utc_iso(), harvest=False,
            archive=True, group=removal.group, reason=removal.reason,
        )

    @app.delete("/api/plants/{plant_id}", status_code=204)
    def delete_plant(plant_id: int) -> None:
        db.delete_plant(plant_id)

    # ---------------------------------------------------------------- crop rotation

    @app.get("/api/beds/{bed_id}/history")
    def bed_history(bed_id: int) -> dict[str, Any]:
        years = RotationSettings.model_validate(db.get_setting("rotation", {})).years
        return {"years": years, "crops": db.bed_history(bed_id)}

    @app.post("/api/beds/{bed_id}/history", status_code=201)
    def add_past_crop(bed_id: int, crop: PastCropIn) -> dict[str, Any]:
        if crop.ended_on > garden.today():
            raise Conflict("That date is in the future.")
        return db.add_past_crop(bed_id, crop.model_dump(mode="json"))

    @app.delete("/api/history/{past_id}", status_code=204)
    def delete_past_crop(past_id: int) -> None:
        db.delete_past_crop(past_id)

    @app.put("/api/rotation")
    def set_rotation(settings: RotationSettings) -> dict[str, int]:
        db.set_setting("rotation", settings.model_dump())
        return settings.model_dump()

    # ---------------------------------------------------------------- feeding

    @app.get("/api/feeds")
    def list_feeds() -> list[dict[str, Any]]:
        return db.list_feeds()

    @app.post("/api/feeds", status_code=201)
    def create_feed(feed: FeedIn) -> dict[str, Any]:
        return db.create_feed(feed.model_dump(mode="json"))

    @app.patch("/api/feeds/{feed_id}")
    def update_feed(feed_id: int, changes: dict[str, Any]) -> dict[str, Any]:
        return db.update_feed(feed_id, apply_changes(FeedIn, db.get_feed(feed_id), changes))

    @app.delete("/api/feeds/{feed_id}", status_code=204)
    def delete_feed(feed_id: int) -> None:
        db.delete_feed(feed_id)

    @app.post("/api/feeds/{feed_id}/apply")
    def apply_feed(feed_id: int) -> dict[str, Any]:
        return db.apply_feed(feed_id, garden.today(), utc_iso())

    # ---------------------------------------------------------------- activity log

    @app.get("/api/activity")
    def list_activity(
        bed_id: int | None = None,
        type: Annotated[list[str] | None, Query()] = None,
        before: Annotated[str | None, Query(pattern=r"^[0-9TZ:-]{20},\d+$")] = None,
        limit: Annotated[int, Query(ge=1, le=200)] = 30,
    ) -> dict[str, Any]:
        cursor = None
        if before:
            at, _, row_id = before.partition(",")
            cursor = (at, int(row_id))
        items = db.list_activity(bed_id=bed_id, types=type, before=cursor, limit=limit + 1)
        page = items[:limit]
        more = f"{page[-1]['occurred_at']},{page[-1]['id']}" if len(items) > limit else None
        return {"items": page, "next": more}

    @app.post("/api/activity", status_code=201)
    def add_activity(entry: ActivityIn) -> dict[str, Any]:
        values = entry.model_dump(exclude={"occurred_at"})
        titles = {"watering": "Watered by hand", "feeding": "Fed", "note": "Note"}
        values["title"] = values["title"] or titles[entry.type]
        return db.add_activity(values | {"source": "manual", "occurred_at": garden.to_utc(entry.occurred_at)})

    @app.delete("/api/activity/{activity_id}", status_code=204)
    def delete_activity(activity_id: int) -> None:
        db.delete_activity(activity_id)

    # ---------------------------------------------------------------- watering and Home Assistant

    @app.get("/api/watering")
    async def watering() -> dict[str, Any]:
        return await garden.watering_overview()

    @app.put("/api/watering/rain")
    async def set_rain(settings: RainSettings) -> dict[str, Any]:
        await run_in_threadpool(db.set_setting, "rain", settings.model_dump())
        return await garden.watering_overview()

    @app.post("/api/beds/{bed_id}/water/start")
    async def start_water(bed_id: int, request: WaterStart) -> dict[str, Any]:
        bed = await run_in_threadpool(db.get_bed, bed_id)
        await garden.start_water(bed, request.minutes or bed["water_minutes"])
        return await garden.watering_overview()

    @app.post("/api/beds/{bed_id}/water/stop")
    async def stop_water(bed_id: int) -> dict[str, Any]:
        await garden.stop_water(await run_in_threadpool(db.get_bed, bed_id))
        return await garden.watering_overview()

    @app.post("/api/ha/sync")
    async def sync_now() -> dict[str, int]:
        return {"added": await garden.sync_history()}

    @app.get("/api/ha/states")
    async def ha_states(domains: Annotated[str, Query(pattern=r"^[a-z_,]*$")] = "") -> list[dict[str, Any]]:
        """Entities for the pickers, read live from Home Assistant."""
        wanted = set(filter(None, domains.split(",")))
        states = await garden.ha.get_states()
        rows = [
            {"entity_id": s["entity_id"], "name": friendly_name(s), "state": s["state"],
             "device_class": (s.get("attributes") or {}).get("device_class"),
             "unit": (s.get("attributes") or {}).get("unit_of_measurement", "")}
            for s in states.values() if not wanted or domain_of(s["entity_id"]) in wanted
        ]
        return sorted(rows, key=lambda r: (str(r["name"]).lower(), r["entity_id"]))

    @app.get("/api/reminders")
    def reminders() -> dict[str, Any]:
        return garden.reminders_overview()

    @app.put("/api/reminders")
    async def set_reminders(settings: ReminderSettings) -> dict[str, Any]:
        await garden.save_reminders(settings)
        return await run_in_threadpool(garden.reminders_overview)

    @app.post("/api/notifications/test")
    async def test_notification() -> dict[str, str]:
        target = await garden.notify("Garden Manager", "Test message. Reminders will arrive here.")
        return {"sent_to": target}

    @app.post("/api/notifications/due")
    async def due_notification() -> dict[str, str | None]:
        message, _ = await garden.daily_message()
        if not message:
            return {"sent_to": None}
        return {"sent_to": await garden.notify("In the garden today", message)}

    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
    return app


logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
app = create_app()
