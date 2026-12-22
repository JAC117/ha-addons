"""Automatic reminders and heat warnings: sent once, at the right local time, and never lost quietly."""

import asyncio
import json
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest

from app import main
from app.ha_client import HAError, HAUnreachable, HomeAssistantClient, daily_highs

TODAY = date.today()
PERTH = ZoneInfo("Australia/Perth")


def ago(days):
    return (TODAY - timedelta(days=days)).isoformat()


class Garden:
    """The app with a clock that can be set, and a phone that collects messages."""

    def __init__(self, client, ha, monkeypatch):
        self.client, self.ha, self.patch = client, ha, monkeypatch
        self.garden = client.app.state.garden
        self.at("06:00")

    def at(self, clock, day=0):
        moment = datetime.combine(TODAY + timedelta(days=day), time.fromisoformat(clock), PERTH)
        self.patch.setattr(self.garden, "now", lambda: moment)
        return self

    def check(self):
        """What the background job does every half minute. Returns the messages that it sent."""
        before = len(self.ha.sent_notifications)
        self.client.portal.call(self.garden.check_reminders)
        return [(m["title"], m["message"]) for m in self.ha.sent_notifications[before:]]

    def set(self, **settings):
        return self.client.put("/api/reminders", json=settings)

    @property
    def state(self):
        return self.client.get("/api/reminders").json()

    def bed(self, name="Kitchen bed", **extra):
        return self.client.post("/api/beds", json={"name": name, "width_cm": 200, "length_cm": 200} | extra).json()

    def plant(self, bed, crop, days_ago, x=50, **extra):
        return self.client.post("/api/plants", json={
            "bed_id": bed["id"], "crop_id": crop, "planted_on": ago(days_ago), "positions": [{"x_cm": x, "y_cm": 50}],
        } | extra).json()[0]

    def feed(self, bed, product="Seaweed", days_ago=0, **extra):
        return self.client.post("/api/feeds", json={
            "product": product, "feed_type": "liquid", "interval_days": 14, "next_due": ago(days_ago), "bed_id": bed["id"],
        } | extra).json()

    def fail(self, error, on="call_service"):
        """Make Home Assistant fail from here on. Returns a function that ends it."""
        async def broken(*_, **__):
            raise error
        working = getattr(self.ha, on)
        self.patch.setattr(self.ha, on, broken)
        return lambda: self.patch.setattr(self.ha, on, working)


@pytest.fixture
def garden(client, ha, monkeypatch):
    return Garden(client, ha, monkeypatch)


# ---------------------------------------------------------------- the daily reminder


def test_nothing_is_sent_unless_asked_for(garden):
    garden.feed(garden.bed())
    assert garden.at("07:00").check() == []
    assert garden.state["next"] == {} and garden.state["daily_at"] == "07:00"


def test_daily_reminder_goes_out_once_at_its_time(garden):
    garden.feed(garden.bed(), days_ago=2, dose_amount=10, dose_per=9)
    assert garden.set(daily=True).json()["next"]["daily"].startswith(f"{TODAY}T07:00")
    assert garden.at("06:59").check() == []
    assert garden.at("07:00").check() == [
        ("In the garden today", "Feeds due:\n• Seaweed for Kitchen bed, 10 mL per 9 L (2 days overdue)")]
    assert garden.at("07:01").check() == [] and garden.at("23:59").check() == []
    assert garden.state["next"]["daily"].startswith(f"{TODAY + timedelta(days=1)}T07:00")
    (_, text), = garden.at("07:00", day=1).check()
    assert "(3 days overdue)" in text


def test_nothing_due_sends_nothing(garden):
    bed = garden.bed()
    garden.set(daily=True)
    assert garden.at("07:00").check() == []
    garden.feed(bed)
    assert garden.at("07:01").check() == [], "it had its turn today"
    assert len(garden.at("07:00", day=1).check()) == 1


def test_ready_crops_are_mentioned_once(garden):
    bed = garden.bed()
    garden.plant(bed, "radish", 35, x=20, method="seed")
    garden.plant(bed, "radish", 35, x=40, method="seed")
    garden.plant(bed, "lettuce", 34, x=80)
    garden.set(daily=True)
    (_, text), = garden.at("07:00").check()
    assert text.count("Radish in Kitchen bed") == 1 and text.startswith("Ready to harvest:")
    known = {p["id"]: p["harvest_from"] for p in garden.client.get("/api/plants").json()}
    later = max(date.fromisoformat(d) for d in known.values())
    news = [garden.at("07:00", day=n).check() for n in range(1, max((later - TODAY).days, 0) + 3)]
    assert sum(len(day) for day in news) == (1 if later > TODAY else 0), "only when the lettuce turns ready"
    assert all("Radish" not in text for day in news for _, text in day)
    # Asked for by hand, everything that is ready is listed again.
    garden.at("12:00")
    garden.client.post("/api/notifications/due")
    assert "Radish in Kitchen bed" in garden.ha.sent_notifications[-1]["message"]


def test_dry_beds_are_included(garden):
    garden.bed(soil_entity="sensor.kitchen_bed_soil")
    garden.bed("Herbs", soil_entity="sensor.herb_bed_soil")
    garden.set(daily=True)
    assert garden.at("07:00").check() == [("In the garden today", "Dry soil:\n• Kitchen bed, 14 %")]


def test_reminder_waits_for_home_assistant(garden):
    garden.feed(garden.bed())
    garden.set(daily=True)
    back = garden.fail(HAUnreachable("Can't reach Home Assistant. It may be restarting."), on="get_states")
    assert garden.at("07:00").check() == []
    assert garden.state["errors"] == ["Can't reach Home Assistant. It may be restarting."]
    back()
    assert garden.at("07:00").check() == [], "not before a minute has passed"
    assert len(garden.at("07:01").check()) == 1
    assert garden.state["errors"] == [] and garden.at("07:02").check() == []


def test_reminder_is_given_up_when_it_is_too_late(garden):
    garden.feed(garden.bed())
    garden.set(daily=True)
    back, tries = garden.fail(HAError("No such service.", 400, refused=True)), 0
    for minute in range(0, 24 * 60 - 7 * 60):
        before = garden.state["errors"], garden.garden._retries.get("daily")
        garden.at(f"{7 + minute // 60:02d}:{minute % 60:02d}").check()
        tries += garden.garden._retries.get("daily") != before[1]
    assert 5 <= tries <= 8, "spread out over three hours"
    back()
    assert garden.at("23:00").check() == [] and garden.state["errors"] == ["No such service."]
    assert len(garden.at("07:00", day=1).check()) == 1 and garden.state["errors"] == []


def test_message_that_may_have_arrived_is_not_repeated(garden):
    garden.feed(garden.bed())
    garden.set(daily=True)
    back = garden.fail(HAUnreachable("Home Assistant took too long to answer.", 504))
    garden.at("07:00").check()
    assert "may have arrived" in garden.state["errors"][0]
    back()
    assert garden.at("07:30").check() == []
    assert len(garden.at("07:00", day=1).check()) == 1


def test_changing_the_time_takes_effect_from_the_next_time(garden):
    garden.feed(garden.bed())
    garden.at("08:00").set(daily=True, daily_at="07:00")
    assert garden.state["next"]["daily"].startswith(f"{TODAY + timedelta(days=1)}T07:00")
    assert garden.at("08:01").check() == [], "seven o'clock has passed"
    garden.at("08:05").set(daily=True, daily_at="09:00")
    assert garden.at("08:59").check() == [] and len(garden.at("09:00").check()) == 1
    garden.at("09:05").set(daily=True, daily_at="09:00", heat_from=40)
    assert garden.at("09:06").check() == [], "nothing about it changed"
    garden.at("09:10").set(daily=True, daily_at="09:12")
    assert len(garden.at("09:12").check()) == 1, "moved to later today, so it counts today"


def test_restart_does_not_repeat_or_lose_a_reminder(make_client, ha, monkeypatch):
    with make_client() as client:
        first = Garden(client, ha, monkeypatch)
        first.feed(first.bed())
        first.set(daily=True)
        assert len(first.at("07:00").check()) == 1
    with make_client() as client:
        second = Garden(client, ha, monkeypatch)
        assert second.at("07:05").check() == []
        assert len(second.at("08:30", day=1).check()) == 1, "it was off at seven, but it isn't too late"


def test_without_a_notification_service_nothing_is_tried(make_client, ha, monkeypatch):
    options = {"climate_zone": "au_wa_perth", "notification_service": "", "default_unit": "metric"}
    with make_client(options=options) as client:
        garden = Garden(client, ha, monkeypatch)
        garden.plant(garden.bed(), "lettuce", 5)
        assert garden.set(daily=True, heat=True, weather_entity="weather.perth").json()["service"] == ""
        assert garden.at("07:00").check() == [] and garden.at("18:00").check() == []
        assert garden.state["errors"] == [] and garden.state["hot"], "hot days are still shown"


@pytest.mark.parametrize("settings", [
    {"daily_at": "7:00"}, {"daily_at": "24:00"}, {"heat_at": ""}, {"heat_from": 19}, {"heat_from": None},
    {"heat": True}, {"weather_entity": "sensor.temperature"}, {"unknown": 1},
])
def test_bad_reminder_settings_are_refused(garden, settings):
    assert garden.set(**settings).status_code == 422
    assert garden.state["heat"] is False


# ---------------------------------------------------------------- heat warnings


def warned(garden, **settings):
    return garden.set(**{"heat": True, "weather_entity": "weather.perth"} | settings)


def test_heat_warning_the_evening_before(garden):
    kitchen, herbs = garden.bed(), garden.bed("Herbs")
    garden.plant(kitchen, "tomato", 60, x=30)
    garden.plant(kitchen, "basil", 5, x=80)
    garden.plant(kitchen, "basil", 9, x=110)
    garden.plant(herbs, "lettuce", 40)
    garden.plant(herbs, "cucumber", -3, x=120)
    assert warned(garden).json()["next"]["heat"].startswith(f"{TODAY}T18:00")
    assert garden.at("17:59").check() == []
    (title, text), = garden.at("18:00").check()
    assert title == "Hot day tomorrow: 39 °C"
    weekday = main.WEEKDAYS[(TODAY + timedelta(days=2)).weekday()]
    assert text.split("\n") == [
        "Water early in the morning, and put up shade cloth if you have it.", "Look after these first:",
        "• Lettuce in Herbs", "• Basil in Kitchen bed, planted 5 days ago", f"More heat after that: 41 °C on {weekday}."]
    assert garden.at("18:01").check() == []
    # What the dashboard shows. The demo forecast is 34, 39, 41 and 36 degrees from today.
    state = garden.at("12:00").state
    assert [(d["day"], d["high"]) for d in state["hot"]] == [(ago(-1), 39), (ago(-2), 41)]
    assert [r["crop_name"] for r in state["at_risk"]] == ["Lettuce", "Basil"]


def test_no_heat_warning_without_reason(garden):
    warned(garden)
    assert garden.at("18:00").check() == [], "nothing is growing"
    garden.plant(garden.bed(), "tomato", 60)
    warned(garden, heat_from=39.5, heat_at="19:00")
    assert garden.at("19:00").check() == [], "tomorrow stays below the limit"
    assert garden.state["errors"] == [] and [d["high"] for d in garden.state["hot"]] == [41]


def test_heat_warning_in_fahrenheit(make_client, ha, monkeypatch):
    options = {"climate_zone": "au_wa_perth", "notification_service": "notify.mobile_app_demo_phone", "default_unit": "imperial"}
    with make_client(options=options) as client:
        garden = Garden(client, ha, monkeypatch)
        garden.plant(garden.bed(), "tomato", 60)
        warned(garden)
        assert garden.at("18:00").check()[0][0] == "Hot day tomorrow: 102 °F"


def test_forecast_is_refreshed_and_outlives_a_short_outage(garden, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(main, "monotonic", lambda: clock[0])
    garden.plant(garden.bed(), "tomato", 60)
    warned(garden)
    calls, forecast = [], garden.ha.get_forecast

    async def counted(*args):
        calls.append(args)
        return await forecast(*args)

    monkeypatch.setattr(garden.ha, "get_forecast", counted)
    garden.check()
    assert calls == [], "just read when the settings were saved"
    clock[0] += main.FORECAST_SECONDS
    garden.check()
    garden.check()
    assert len(calls) == 1
    back = garden.fail(HAUnreachable("Can't reach Home Assistant. It may be restarting."), on="get_forecast")
    clock[0] += main.FORECAST_SECONDS
    assert len(garden.at("18:00").check()) == 1, "the last forecast is still good enough"
    assert garden.state["forecast_error"] is None and garden.state["hot"]
    clock[0] += 6 * 3600
    assert garden.at("18:00", day=1).check() == [] and garden.state["hot"] == []
    assert "restarting" in garden.state["errors"][0] and "restarting" in garden.state["forecast_error"], "too old to go by"
    back()
    clock[0] += 120
    garden.at("18:01", day=1).check()
    assert garden.state["errors"] == [] and garden.state["forecast_error"] is None


def test_other_settings_can_change_without_the_forecast(garden):
    warned(garden)
    garden.fail(HAUnreachable("Can't reach Home Assistant. It may be restarting."), on="get_forecast")
    assert warned(garden, daily=True, heat_from=35).status_code == 200
    assert garden.state["daily"] and garden.state["heat_from"] == 35
    garden.set(daily=True)
    assert warned(garden).status_code == 502, "switched on again, so it is checked"


def test_weather_entity_is_checked_when_saving(garden):
    refused = warned(garden, weather_entity="weather.nowhere")
    assert refused.status_code == 404 and "no entity called weather.nowhere" in refused.json()["detail"]
    garden.ha._attributes["weather.perth"]["supported_features"] = 0
    assert "doesn't give a forecast" in warned(garden).json()["detail"]
    assert garden.state["heat"] is False


# ---------------------------------------------------------------- reading a real forecast


def highs(entries, features=1, unit="°C", state="sunny", zone=PERTH):
    """What daily_highs makes of an answer from Home Assistant, and the requests it took."""
    requests = []

    def core(request):
        requests.append((request.method, request.url.path, dict(request.url.params), request.content and json.loads(request.content)))
        if request.method == "GET":
            return httpx.Response(200, json={"entity_id": "weather.home", "state": state, "attributes": {
                "friendly_name": "Home", "supported_features": features, "temperature_unit": unit}})
        return httpx.Response(200, json={"changed_states": [], "service_response": {"weather.home": {"forecast": entries}}})

    async def ask():
        client = HomeAssistantClient("token", transport=httpx.MockTransport(core))
        try:
            return await daily_highs(client, "weather.home", zone)
        finally:
            await client.close()

    return asyncio.run(ask()), requests


def test_daily_forecast_falls_on_local_days():
    # Midnight in Perth is 16:00 the day before in UTC.
    found, requests = highs([{"datetime": "2026-12-22T16:00:00+00:00", "temperature": 39.4, "templow": 21},
                             {"datetime": "2026-12-24T12:00:00+08:00", "temperature": 41},
                             {"datetime": "2026-12-25", "temperature": 30}, {"datetime": "2026-12-26T00:00:00Z", "temperature": None}])
    assert found == {date(2026, 12, 23): 39.4, date(2026, 12, 24): 41, date(2026, 12, 25): 30}
    assert requests[1] == ("POST", "/core/api/services/weather/get_forecasts", {"return_response": "true"},
                           {"entity_id": "weather.home", "type": "daily"})


@pytest.mark.parametrize(("features", "kind"), [(1, "daily"), (7, "daily"), (6, "twice_daily"), (4, "twice_daily"), (2, "hourly")])
def test_best_kind_of_forecast_is_used(features, kind):
    entries = [{"datetime": f"2026-12-23T{h:02d}:00:00+08:00", "temperature": t} for h, t in ((6, 22), (14, 38.5), (20, 29))]
    found, requests = highs(entries, features)
    assert found == {date(2026, 12, 23): 38.5} and requests[1][3]["type"] == kind


def test_fahrenheit_forecast_is_converted():
    assert highs([{"datetime": "2026-12-23T12:00:00+08:00", "temperature": 104}], unit="°F")[0] == {date(2026, 12, 23): pytest.approx(40)}


@pytest.mark.parametrize(("entries", "options", "problem"), [
    ([], {}, "didn't give a forecast"), (None, {}, "didn't give a forecast"),
    ([], {"state": "unavailable"}, "unavailable"), ([], {"features": 0}, "doesn't give a forecast"),
])
def test_missing_forecast_is_explained(entries, options, problem):
    with pytest.raises(HAError, match=problem):
        highs(entries, **options)


def test_reminders_know_the_time_zone_first(garden):
    """Right after a start the time zone isn't known yet, and the clock could be hours off."""
    garden.feed(garden.bed())
    garden.set(daily=True)
    garden.garden._configured = False
    asked = []

    async def config():
        asked.append(datetime.now(UTC))
        raise HAUnreachable("Can't reach Home Assistant. It may be restarting.")

    garden.patch.setattr(garden.ha, "get_config", config)
    with pytest.raises(HAUnreachable):
        garden.at("07:00").check()
    assert asked and garden.ha.sent_notifications == []
