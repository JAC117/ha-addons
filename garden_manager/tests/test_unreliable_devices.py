"""Water must end up off, and the log must stay true, when devices or connections misbehave."""

from datetime import UTC, datetime, timedelta

import pytest

from app import main
from app.database import utc_iso
from app.ha_client import HAError, HAUnreachable, on_periods

DRIP = "switch.veggie_bed_drip"
VALVE = "valve.side_garden"
SCRIPT = "script.water_citrus_pots"


class Garden:
    """The app, one bed on a device, and shortcuts for the device's side of the story."""

    def __init__(self, client, ha, entity=DRIP):
        self.client, self.ha, self.entity = client, ha, entity
        body = {"name": "Drip bed", "width_cm": 200, "length_cm": 120, "water_entity": entity}
        beds = [b for b in client.get("/api/beds").json() if b["water_entity"] == entity]
        self.bed = beds[0] if beds else client.post("/api/beds", json=body).json()

    def start(self, minutes=10):
        return self.client.post(f"/api/beds/{self.bed['id']}/water/start", json={"minutes": minutes})

    def stop(self):
        return self.client.post(f"/api/beds/{self.bed['id']}/water/stop")

    def check(self):
        self.client.portal.call(self.client.app.state.garden.check_runs)

    @property
    def zone(self):
        zones = self.client.get("/api/watering").json()["zones"]
        return next(z for z in zones if z["bed_id"] == self.bed["id"])

    @property
    def log(self):
        items = self.client.get(f"/api/activity?type=watering&bed_id={self.bed['id']}").json()["items"]
        return [i for i in items if i["source"] == "app"]

    @property
    def runs(self):
        with self.client.app.state.garden.db.connect() as conn:
            return [dict(r) for r in conn.execute("SELECT * FROM water_runs ORDER BY id")]

    def shift(self, started, ends):
        """Pretend that the latest run started and should end this many minutes from now."""
        now = datetime.now(UTC)
        with self.client.app.state.garden.db.connect() as conn:
            latest = conn.execute("SELECT MAX(id) FROM water_runs").fetchone()[0]
            conn.execute("UPDATE water_runs SET started_at = ?, ends_at = ? WHERE id = ?",
                         (utc_iso(now + timedelta(minutes=started)), utc_iso(now + timedelta(minutes=ends)), latest))

    def report(self, state, minutes=0.0):
        """Let the device report a state. Older reports of this run are replaced when it is backdated."""
        at = datetime.now(UTC) + timedelta(minutes=minutes)
        history = self.ha._changed[self.entity]
        self.ha._changed[self.entity] = [*(row for row in history if row[0] < at), (at, state)]

    @property
    def water(self):
        return self.ha._state(self.entity)["state"]


@pytest.fixture
def garden(client, ha):
    return Garden(client, ha)


@pytest.fixture
def commands(ha, monkeypatch):
    """Record the commands sent to Home Assistant."""
    sent, real = [], ha.call_service

    async def record(domain, service, data):
        sent.append(service)
        return await real(domain, service, data)

    monkeypatch.setattr(ha, "call_service", record)
    return sent


# ---------------------------------------------------------------- turning off


def test_device_offline_when_time_is_up_is_turned_off_when_it_returns(garden):
    garden.start()
    garden.shift(-10, 0)
    garden.report("unavailable")
    garden.check()
    zone = garden.zone
    assert zone["on"] and zone["run"], "still offers Turn off"
    assert zone["run"]["last_error"] == "The device is offline in Home Assistant."
    assert garden.log == []
    refused = garden.stop()
    assert refused.status_code == 502 and "keep trying" in refused.json()["detail"]
    garden.report("on")
    garden.check()
    assert garden.water == "off" and garden.zone["run"] is None
    assert [e["duration_min"] for e in garden.log] == [pytest.approx(10, abs=0.2)]
    assert garden.runs[-1]["status"] == "completed"


def test_device_offline_at_shutdown_is_turned_off_after_the_next_start(make_client, ha):
    with make_client() as client:
        garden = Garden(client, ha)
        garden.start()
        garden.report("unavailable")
    ha._changed[DRIP].append((datetime.now(UTC), "on"))
    with make_client() as client:
        garden = Garden(client, ha)
        garden.check()
        assert garden.water == "off" and garden.zone["run"] is None


def test_entity_that_has_not_loaded_yet_is_not_forgotten(garden, ha):
    garden.start()
    garden.shift(-10, 0)
    history = ha._changed.pop(DRIP)  # as in the first seconds after Home Assistant restarts
    garden.check()
    assert "no entity called" in garden.zone["run"]["last_error"]
    ha._changed[DRIP] = history
    garden.check()
    assert garden.water == "off" and garden.zone["run"] is None


@pytest.fixture
def starting(ha, monkeypatch):
    """Home Assistant while it starts: it answers, but shows states from before. Call to finish."""
    async def config():
        return {"location_name": "Demo garden", "time_zone": None, "state": "NOT_RUNNING"}

    with monkeypatch.context() as patch:
        patch.setattr(ha, "get_config", config)
        yield patch.undo


def test_states_from_before_a_restart_prove_nothing(garden, starting):
    garden.client.app.state.garden.db.start_run(DRIP, datetime.now(UTC), 10)  # before Home Assistant went down
    garden.shift(-10, 0)
    garden.report("off")
    garden.check()
    assert garden.zone["run"]["last_error"] == "Home Assistant is still starting." and garden.log == []
    starting()
    garden.report("unavailable")
    garden.check()
    assert garden.zone["run"]
    garden.report("on")
    garden.check()
    assert garden.water == "off" and garden.zone["run"] is None


def test_restart_of_home_assistant_does_not_cut_a_run_short(garden, starting):
    starting()
    garden.start(10)
    garden.shift(-5, 5)
    garden.ha.get_config = _config("STARTING")
    garden.report("off")
    garden.check()
    garden.ha.get_config = _config("RUNNING")
    garden.report("on")
    garden.check()
    assert garden.zone["run"]["ends_at"] > utc_iso() and garden.water == "on"
    garden.report("off")
    garden.check()
    assert garden.zone["run"] is None, "but someone turning it off does"


def _config(state):
    async def config():
        return {"location_name": "Demo garden", "time_zone": None, "state": state}
    return config


def test_nothing_is_started_or_stopped_while_home_assistant_starts(garden, starting, commands):
    for answer in (garden.start(), garden.stop()):
        assert answer.status_code == 503 and "still starting" in answer.json()["detail"]
    assert commands == [] and garden.runs == []


def test_device_that_does_not_report_is_told_more_than_once(garden, commands):
    garden.start(10)
    garden.shift(-10, 0)
    garden.ha._changed[DRIP] = [(datetime.now(UTC) - timedelta(minutes=9), "unknown")]
    real, garden.ha.call_service = garden.ha.call_service, _record(commands)
    commands.clear()
    garden.check()
    garden.check()
    assert commands == ["turn_off"] * 2 and garden.zone["run"]["last_error"] is None
    garden.shift(-12, -2)
    garden.check()
    garden.ha.call_service = real
    entry, = garden.log
    assert garden.zone["run"] is None and entry["duration_min"] == 10 and "didn't confirm" in entry["notes"]


def _record(commands):
    async def call_service(domain, service, data):
        commands.append(service)
        return []
    return call_service


def test_device_that_ignores_the_command_is_told_again(garden, ha, commands, monkeypatch):
    garden.start()
    garden.shift(-10, 0)
    clock = [1000.0]
    monkeypatch.setattr(main, "monotonic", lambda: clock[0])
    real = ha.call_service

    async def deaf(domain, service, data):
        commands.append(service)

    monkeypatch.setattr(ha, "call_service", deaf)
    commands.clear()
    for _ in range(5 * 12):  # five minutes of checks
        garden.check()
        clock[0] += 5
    assert 13 <= len(commands) <= 18, "every check for a minute, then once a minute"
    assert garden.zone["run"]
    garden.shift(-10, -1)
    garden.check()
    assert "hasn't confirmed" in garden.zone["run"]["last_error"]
    monkeypatch.setattr(ha, "call_service", real)
    clock[0] += 60
    garden.check()
    assert garden.water == "off" and garden.zone["run"] is None


def test_slow_answer_to_turn_off_is_not_an_error(garden, ha, monkeypatch):
    garden.start()
    monkeypatch.setattr(main, "CONFIRM_SECONDS", 0)

    async def slow(*_):
        return []

    monkeypatch.setattr(ha, "call_service", slow)
    zone = garden.stop().json()["zones"][0]
    assert zone["on"] and zone["run"]["last_error"] is None and zone["run"]["ends_at"] <= utc_iso()
    garden.report("off")
    garden.check()
    assert garden.zone["run"] is None and len(garden.log) == 1
    assert garden.runs[-1]["status"] == "stopped"


def test_one_failing_valve_does_not_keep_another_open(client, ha, monkeypatch):
    first, second = Garden(client, ha, DRIP), Garden(client, ha, VALVE)
    for garden in (first, second):
        garden.start()
        garden.shift(-10, 0)
    real = ha.get_state

    async def broken(entity_id):
        if entity_id == DRIP:
            raise ValueError("unexpected")
        return await real(entity_id)

    monkeypatch.setattr(ha, "get_state", broken)
    second.check()
    assert second.water == "closed" and first.water == "on"
    monkeypatch.setattr(ha, "get_state", real)
    first.check()
    assert first.water == "off"


def test_integration_that_objects_to_closing_a_closed_valve(garden, ha, monkeypatch):
    garden.start()
    garden.shift(-10, 0)
    garden.report("off")

    async def objects(*_):
        raise HAError("Home Assistant returned an error (500).")

    monkeypatch.setattr(ha, "call_service", objects)
    garden.check()
    assert garden.zone["run"], "one error is not proof"
    garden.shift(-13, -3)
    garden.check()
    assert garden.zone["run"] is None


def test_unreachable_device_does_not_lock_its_bed(garden, ha):
    garden.start()
    garden.report("unavailable")
    url = f"/api/beds/{garden.bed['id']}"
    assert garden.client.patch(url, json={"water_entity": VALVE}).status_code == 409, "still running"
    garden.stop()
    assert garden.client.patch(url, json={"water_entity": VALVE}).status_code == 200
    garden.report("on")
    garden.check()
    assert garden.water == "off", "unlinked, but not forgotten"


def test_removed_entity_is_dropped_once_nothing_uses_it(garden, ha):
    garden.start()
    garden.shift(-70, -61)
    del ha._changed[DRIP]
    garden.check()
    assert garden.runs[-1]["status"] == "active", "a bed still uses it"
    garden.client.patch(f"/api/beds/{garden.bed['id']}", json={"water_entity": None})
    garden.check()
    assert garden.runs[-1]["status"] == "failed"


# ---------------------------------------------------------------- starting


def lose_replies(ha, monkeypatch, delivered=("turn_on",)):
    """Every reply gets lost. Only the named commands still reach the device."""
    real = ha.call_service

    async def lossy(domain, service, data):
        if service in delivered:
            await real(domain, service, data)
        raise HAUnreachable("Home Assistant took too long to answer.", 504)

    monkeypatch.setattr(ha, "call_service", lossy)
    return lambda: monkeypatch.setattr(ha, "call_service", real)


def test_lost_start_reply_keeps_the_valve_in_view(garden, ha, monkeypatch):
    repair = lose_replies(ha, monkeypatch)
    failed = garden.start()
    assert failed.status_code == 504 and "The water may be on" in failed.json()["detail"]
    assert garden.water == "on" and garden.zone["on"]
    repair()
    garden.check()
    assert garden.water == "off" and not garden.zone["on"]
    assert garden.runs[-1]["status"] == "active", "the lost command could still get through"
    garden.report("on")
    garden.check()
    assert garden.water == "off"
    garden.shift(-3, -3)
    garden.check()
    assert garden.runs[-1]["status"] == "failed" and garden.log == []


def test_failed_start_can_be_tried_again_at_once(garden, ha, monkeypatch):
    repair = lose_replies(ha, monkeypatch, delivered=("turn_off",))
    assert garden.start().status_code == 504
    assert garden.water == "off" and not garden.zone["on"]
    repair()
    assert garden.start(5).status_code == 200
    assert garden.water == "on" and garden.zone["run"]["minutes"] == 5
    garden.check()
    assert garden.water == "on"
    assert [r["status"] for r in garden.runs] == ["failed", "active"]


def test_refused_start_leaves_nothing_behind(garden, ha, commands, monkeypatch):
    async def refuse(domain, service, data):
        commands.append(service)
        raise HAError("Home Assistant returned an error (400).", refused=True)

    monkeypatch.setattr(ha, "call_service", refuse)
    assert garden.start().status_code == 502
    assert commands == ["turn_on"] and garden.zone["run"] is None


def test_slow_valve_keeps_its_full_time(client, ha, monkeypatch):
    garden = Garden(client, ha, VALVE)
    real = ha.call_service

    async def silent(*_):
        return []

    monkeypatch.setattr(ha, "call_service", silent)
    zone = garden.start(10).json()["zones"][0]
    assert zone["on"] and zone["state"] == "closed", "can be turned off before it reports"
    garden.shift(-4, 6)
    garden.check()
    assert garden.zone["run"], "closed from before the start proves nothing"
    garden.report("open", minutes=-1)  # three minutes late
    garden.shift(-10, 0)
    monkeypatch.setattr(ha, "call_service", real)
    garden.check()
    assert garden.water == "closed"
    entry, = garden.log
    assert entry["duration_min"] == pytest.approx(10, abs=0.2) and entry["notes"] == ""
    # Home Assistant's history has it opening minutes after the run began. It is still the same watering.
    client.post("/api/ha/sync")
    today = utc_iso(datetime.now(UTC) - timedelta(minutes=30))
    assert [i["source"] for i in client.get("/api/activity?type=watering").json()["items"]
            if i["occurred_at"] > today] == ["app"]


def test_valve_that_never_reports_on_is_logged_with_a_note(garden, ha, monkeypatch):
    async def silent(*_):
        return []

    monkeypatch.setattr(ha, "call_service", silent)
    garden.start(10)
    garden.shift(-10, 0)
    garden.check()
    entry, = garden.log
    assert entry["duration_min"] == 10 and "never reported" in entry["notes"]


# ---------------------------------------------------------------- scripts


def test_script_is_never_cut_short(client, ha, commands, monkeypatch):
    garden = Garden(client, ha, SCRIPT)
    garden.report("on")
    commands.clear()
    refused = garden.stop()
    assert refused.status_code == 409 and "could leave the tap open" in refused.json()["detail"]
    garden.report("off")
    lose_replies(ha, monkeypatch)
    commands.clear()
    failed = garden.start()
    assert "Check whether the script is running" in failed.json()["detail"]
    assert "turn_off" not in commands and garden.zone["run"] is None


# ---------------------------------------------------------------- how long it ran


@pytest.mark.parametrize(("reports", "minutes", "note"), [
    ([("on", -540), ("off", -536)], 4, ""),  # only Garden Manager was down
    ([("on", -540), ("off", -1)], 10, "estimate"),  # everything was, until a minute ago
    ([("on", -540)], 540, ""),  # and this one really ran all night
])
def test_run_time_after_garden_manager_was_down(garden, reports, minutes, note):
    garden.start(10)
    for state, at in reports:
        garden.report(state, at)
    garden.shift(-540.1, -530.1)
    garden.check()
    entry, = garden.log
    assert entry["duration_min"] == pytest.approx(minutes, abs=0.3)
    assert note in entry["notes"] and bool(note) == bool(entry["notes"])


def test_run_time_when_contact_is_lost_after_the_end(garden, monkeypatch):
    garden.start(10)
    garden.shift(-12, -2)
    garden.report("on", -12)
    monkeypatch.setattr(garden.ha, "call_service", lambda *_: _nothing())
    garden.check()  # still on two minutes late
    garden.report("unavailable")
    garden.check()
    garden.report("off")
    garden.check()
    assert garden.log[0]["duration_min"] == pytest.approx(12, abs=0.3)


async def _nothing():
    return []


def test_same_watering_is_not_logged_again_when_the_window_opens_in_a_gap():
    t0 = datetime(2026, 1, 1, tzinfo=UTC)
    rows = [("on", 0), ("unavailable", 10), ("on", 20), ("off", 30), ("on", 60), ("off", 70)]
    history = [{"state": s, "last_changed": (t0 + timedelta(minutes=m)).isoformat()} for s, m in rows]
    later = (t0 + timedelta(minutes=60), t0 + timedelta(minutes=70))
    assert on_periods(history, t0 - timedelta(hours=1)) == [(t0, t0 + timedelta(minutes=30)), later]
    inside = [{**history[1], "last_changed": (t0 + timedelta(minutes=15)).isoformat()}, *history[2:]]
    assert on_periods(inside, t0 + timedelta(minutes=15)) == [later]


# ---------------------------------------------------------------- history and rain


def test_one_unreadable_history_does_not_stop_the_others(client, ha, monkeypatch):
    pots, valve = Garden(client, ha, SCRIPT), Garden(client, ha, VALVE)
    real = ha.get_history

    async def broken(entity_id, start, end):
        if entity_id == pots.entity:
            raise HAError("Home Assistant returned an error (500).")
        return await real(entity_id, start, end)

    monkeypatch.setattr(ha, "get_history", broken)
    failed = client.post("/api/ha/sync")
    assert failed.status_code == 502 and SCRIPT in failed.json()["detail"] and VALVE not in failed.json()["detail"]
    assert valve.zone["last_watered"]["source"] == "ha"


@pytest.mark.parametrize(("unit", "reading", "paused", "limit"), [
    ("in", "1.5", True, 0.2), ("in", "0.1", False, 0.2), ("cm", "0.6", True, 0.5), ("mm", "4.9", False, 5),
    ("in/d", "0.3", True, 0.2),
])
def test_rain_limit_is_compared_in_the_unit_of_the_gauge(client, ha, unit, reading, paused, limit):
    gauge = "sensor.rain_last_24_hours"
    ha._attributes[gauge]["unit_of_measurement"] = unit
    ha._changed[gauge].append((datetime.now(UTC), reading))
    rain = client.put("/api/watering/rain", json={"rain_entity": gauge, "rain_threshold": 5}).json()["rain"]
    assert (rain["paused"], rain["threshold"]) == (paused, limit)
