"""Watering and sync, against the demo client and a stand-in for the real Core API."""

import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main
from app.database import Database, utc_iso
from app.ha_client import HAError, HomeAssistantClient, on_periods, rain_skip_active
from app.main import create_app


@pytest.fixture
def zone(client):
    return client.post("/api/beds", json={"name": "Drip bed", "width_cm": 200, "length_cm": 120,
                                          "water_entity": "switch.veggie_bed_drip"}).json()


def overview(client, bed):
    return next(z for z in client.get("/api/watering").json()["zones"] if z["bed_id"] == bed["id"])


def expire_runs(client):
    """Pretend the running time is up."""
    db = client.app.state.garden.db
    for run in db.active_runs():
        db.update_run(run["id"], ends_at=utc_iso(datetime.now(UTC) - timedelta(seconds=1)))


def test_water_now_turns_itself_off(client, zone, ha):
    started = client.post(f"/api/beds/{zone['id']}/water/start", json={"minutes": 5}).json()
    assert started["zones"][0]["on"] and started["zones"][0]["run"]["minutes"] == 5
    assert client.post(f"/api/beds/{zone['id']}/water/start", json={}).status_code == 409
    assert client.delete(f"/api/beds/{zone['id']}").status_code == 409
    assert client.patch(f"/api/beds/{zone['id']}", json={"water_entity": None}).status_code == 409
    expire_runs(client)
    client.portal.call(client.app.state.garden.check_runs)
    after = overview(client, zone)
    assert not after["on"] and after["run"] is None
    assert after["last_watered"]["source"] == "app"


def test_turning_off_by_hand(client, zone):
    client.post(f"/api/beds/{zone['id']}/water/start", json={"minutes": 5})
    client.post(f"/api/beds/{zone['id']}/water/stop")
    assert not overview(client, zone)["on"]
    # The sync sees the same run in Home Assistant's history and must not log it twice.
    client.post("/api/ha/sync")
    app_runs = [i for i in client.get("/api/activity?type=watering").json()["items"] if i["source"] == "app"]
    recent = [i for i in client.get("/api/activity?type=watering").json()["items"]
              if i["source"] == "ha" and i["occurred_at"] > utc_iso(datetime.now(UTC) - timedelta(minutes=5))]
    assert len(app_runs) == 1 and recent == []


def test_restart_closes_a_valve_left_open(make_client, tmp_path, ha):
    """A crash skips shutdown, so the next start has to finish the job."""
    db = Database(tmp_path / "garden.db")
    db.initialise()
    bed = db.create_bed({"name": "B", "width_cm": 100, "length_cm": 100, "water_entity": "valve.side_garden"})
    db.start_run("valve.side_garden", datetime.now(UTC) - timedelta(minutes=30), 10)
    with make_client() as client:
        client.portal.call(ha.call_service, "valve", "open_valve", {"entity_id": "valve.side_garden"})
        client.portal.call(client.app.state.garden.check_runs)
        zone = overview(client, bed)
        assert not zone["on"] and zone["run"] is None


def test_shutdown_closes_running_valves(make_client, ha):
    with make_client() as client:
        bed = client.post("/api/beds", json={"name": "B", "width_cm": 100, "length_cm": 100,
                                             "water_entity": "valve.side_garden"}).json()
        client.post(f"/api/beds/{bed['id']}/water/start", json={"minutes": 60})
        assert ha._state("valve.side_garden")["state"] == "open"
    assert ha._state("valve.side_garden")["state"] == "closed"


def test_failed_switch_off_is_retried(client, zone, ha, monkeypatch):
    client.post(f"/api/beds/{zone['id']}/water/start", json={"minutes": 5})
    working = ha.call_service

    async def broken(*_):
        raise HAError("Can't reach Home Assistant. It may be restarting.")

    monkeypatch.setattr(ha, "call_service", broken)
    assert client.post(f"/api/beds/{zone['id']}/water/stop").status_code == 502
    client.portal.call(client.app.state.garden.check_runs)
    assert "restarting" in overview(client, zone)["run"]["last_error"]
    monkeypatch.setattr(ha, "call_service", working)
    client.portal.call(client.app.state.garden.check_runs)
    assert not overview(client, zone)["on"]


def test_switched_off_elsewhere_ends_the_run(client, zone, ha):
    client.post(f"/api/beds/{zone['id']}/water/start", json={"minutes": 30})
    client.portal.call(ha.call_service, "switch", "turn_off", {"entity_id": "switch.veggie_bed_drip"})
    client.portal.call(client.app.state.garden.check_runs)
    assert overview(client, zone)["run"], "too early to trust the state"
    garden = client.app.state.garden
    with garden.db.connect() as conn:
        conn.execute("UPDATE water_runs SET started_at = ?", (utc_iso(datetime.now(UTC) - timedelta(minutes=4)),))
    client.portal.call(garden.check_runs)
    after = overview(client, zone)
    assert after["run"] is None and after["last_watered"]["duration_min"] == pytest.approx(4, abs=0.2)


def test_unavailable_and_script_entities(client):
    def bed_with(entity):
        return client.post("/api/beds", json={"name": entity, "width_cm": 100, "length_cm": 100,
                                              "water_entity": entity}).json()
    pump, script = bed_with("switch.old_bore_pump"), bed_with("script.water_citrus_pots")
    assert client.post(f"/api/beds/{pump['id']}/water/start", json={}).status_code == 409
    assert client.post(f"/api/beds/{script['id']}/water/start", json={}).status_code == 200
    zone = overview(client, script)
    assert zone["run"] is None and zone["last_watered"]["duration_min"] is None


def test_history_sync_is_idempotent_and_respects_deletes(client, zone):
    client.post("/api/ha/sync")
    items = client.get("/api/activity?type=watering").json()["items"]
    assert items and all(i["source"] == "ha" and i["duration_min"] == 12 for i in items)
    client.delete(f"/api/activity/{items[0]['id']}")
    client.patch(f"/api/beds/{zone['id']}", json={"water_entity": None})
    client.patch(f"/api/beds/{zone['id']}", json={"water_entity": "switch.veggie_bed_drip"})
    assert client.post("/api/ha/sync").json() == {"added": 0}
    assert len(client.get("/api/activity?type=watering").json()["items"]) == len(items) - 1


def test_rain_skip(client, zone, ha):
    assert overview(client, zone)["rain"] is None
    client.put("/api/watering/rain", json={"rain_entity": "sensor.rain_last_24_hours", "rain_threshold": 0.3})
    assert overview(client, zone)["rain"]["paused"] is True
    client.patch(f"/api/beds/{zone['id']}", json={"rain_entity": "binary_sensor.rain_skip"})
    rain = overview(client, zone)["rain"]
    assert rain["paused"] is False and rain["own"]
    assert rain_skip_active("sensor.x", "unavailable", 5) is None
    assert rain_skip_active("sensor.x", "Raining", 5) is True
    assert rain_skip_active("sensor.x", "4.9", 5) is False


def test_soil_moisture(client, ha):
    def soil(entity, limit=None):
        body = {"name": "Bed", "width_cm": 100, "length_cm": 100, "soil_entity": entity, "soil_limit": limit}
        bed = client.post("/api/beds", json=body).json()
        return overview(client, bed)["soil"]

    ha._attributes["binary_sensor.pot"], ha._changed["binary_sensor.pot"] = {}, [(datetime.now(UTC), "off")]
    ha._attributes["sensor.odd"], ha._changed["sensor.odd"] = {}, [(datetime.now(UTC), "nan")]
    kitchen = soil("sensor.kitchen_bed_soil")
    assert kitchen["dry"] is True and kitchen["value"] == 14 and kitchen["unit"] == "%" and kitchen["limit"] == 25
    assert soil("sensor.kitchen_bed_soil", 14)["dry"] is False, "at the limit is still fine"
    assert soil("sensor.herb_bed_soil")["dry"] is False and soil("sensor.herb_bed_soil", 40)["dry"] is True
    assert soil("binary_sensor.pot")["dry"] is True and soil("binary_sensor.pot")["limit"] is None
    ha._changed["binary_sensor.pot"].append((datetime.now(UTC), "on"))
    assert soil("binary_sensor.pot")["dry"] is False
    assert soil("sensor.odd")["dry"] is None and soil("sensor.gone")["dry"] is None
    assert soil(None) is None


def test_soil_settings_are_checked(client, zone):
    path = f"/api/beds/{zone['id']}"
    assert client.patch(path, json={"soil_entity": "switch.veggie_bed_drip"}).status_code == 422
    assert client.patch(path, json={"soil_limit": 101}).status_code == 422
    changed = client.patch(path, json={"soil_entity": "sensor.herb_bed_soil", "soil_limit": 30}).json()
    assert (changed["soil_entity"], changed["soil_limit"]) == ("sensor.herb_bed_soil", 30)
    assert changed["water_entity"] == zone["water_entity"]


def test_on_periods_ignores_gaps_and_unknown_starts():
    t0 = datetime(2026, 1, 1, tzinfo=UTC)
    rows = [("on", 0), ("off", 5), ("on", 10), ("unavailable", 12), ("on", 13), ("off", 20), ("on", 30)]
    history = [{"state": s, "last_changed": (t0 + timedelta(minutes=m)).isoformat()} for s, m in rows]
    assert on_periods(history, t0) == [(t0 + timedelta(minutes=10), t0 + timedelta(minutes=20))]


# ---------------------------------------------------------------- live client


class FakeCore:
    """Answers like the Home Assistant Core API behind the Supervisor proxy."""

    def __init__(self):
        self.calls, self.valve, self.down = [], "closed", False

    def __call__(self, request):
        if self.down:
            raise httpx.ConnectError("refused", request=request)
        path = request.url.path.removeprefix("/core/api")
        assert request.headers["authorization"] == "Bearer secret-token"
        if path == "/config":
            return httpx.Response(200, json={"location_name": "Home", "time_zone": "Australia/Perth"})
        if path == "/states":
            return httpx.Response(200, json=[self.state()])
        if path.startswith("/states/"):
            return httpx.Response(200, json=self.state())
        if path.startswith("/history/period/"):
            assert request.url.params["filter_entity_id"] == "valve.bore"
            start = datetime.fromisoformat(path.rpartition("/")[2])
            at = lambda h: (start + timedelta(hours=h)).isoformat()  # noqa: E731
            return httpx.Response(200, json=[[
                {"entity_id": "valve.bore", "state": "closed", "last_changed": at(0)},
                {"state": "open", "last_changed": at(5)}, {"state": "closed", "last_changed": at(5.5)}]])
        if path == "/services":
            return httpx.Response(200, json=[{"domain": "notify", "services": {"notify": {}}}])
        assert request.method == "POST" and path.startswith("/services/")
        self.calls.append((path, json.loads(request.content)))
        self.valve = {"open_valve": "open", "close_valve": "closed"}.get(path.rpartition("/")[2], self.valve)
        return httpx.Response(200, json=[])

    def state(self):
        return {"entity_id": "valve.bore", "state": self.valve, "attributes": {"friendly_name": "Bore"}}


@pytest.fixture
def core():
    return FakeCore()


@pytest.fixture
def live(core, make_client, monkeypatch):
    """The app on a real client. Its background jobs are off, as their first sync would race with the test's own."""
    async def idle(*_):
        return None

    monkeypatch.setattr(main, "repeat", idle)
    ha = HomeAssistantClient("secret-token", transport=httpx.MockTransport(core))
    with make_client(ha=ha) as client:
        client.portal.call(client.app.state.garden.refresh_config)
        yield client


def test_live_client_round_trip(live, core):
    bed = live.post("/api/beds", json={"name": "Bore bed", "width_cm": 100, "length_cm": 100,
                                       "water_entity": "valve.bore"}).json()
    assert live.post("/api/ha/sync").json() == {"added": 1}
    entry, = live.get("/api/activity").json()["items"]
    assert entry["title"] == "Bore ran" and entry["duration_min"] == 30
    live.post(f"/api/beds/{bed['id']}/water/start", json={"minutes": 3})
    live.post(f"/api/beds/{bed['id']}/water/stop")
    assert core.calls == [("/services/valve/open_valve", {"entity_id": "valve.bore"}),
                          ("/services/valve/close_valve", {"entity_id": "valve.bore"})]
    status = live.get("/api/status").json()
    assert status["mode"] == "live" and status["connected"] and status["time_zone"] == "Australia/Perth"


def test_page_still_works_while_home_assistant_restarts(live, core):
    live.post("/api/beds", json={"name": "Bore bed", "width_cm": 100, "length_cm": 100, "water_entity": "valve.bore"})
    core.down = True
    live.app.state.garden.ha.forget_states()
    overview = live.get("/api/watering").json()
    assert "restarting" in overview["error"] and overview["zones"][0]["state"] == "unavailable"
    assert live.get("/api/status").json()["connected"] is False
    assert live.get("/api/ha/states").status_code == 502


# ---------------------------------------------------------------- ingress


def test_only_ingress_may_connect_under_the_supervisor(monkeypatch, tmp_path, ha):
    monkeypatch.setenv("SUPERVISOR_TOKEN", "secret-token")
    app = create_app(db=Database(tmp_path / "garden.db"), ha=ha, options=None)
    with TestClient(app, client=("172.30.32.2", 5000)) as allowed:
        assert allowed.get("/").status_code == 200
        assert allowed.get("/api/docs").status_code == 404
        # A spoofed header must not help a neighbour container.
        outsider = TestClient(app, client=("172.30.33.7", 5000), headers={"X-Forwarded-For": "172.30.32.2"})
        assert outsider.get("/api/beds").status_code == 403


def test_page_uses_only_relative_urls(client):
    page = client.get("/").text
    for forbidden in ('"/api', "'/api", "`/api", 'src="/', 'href="/', "http://", "https://cdn"):
        assert forbidden not in page.replace("http://www.w3.org/2000/svg", ""), forbidden
