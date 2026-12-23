"""Web API tests: a real HTTP server on a random port, no Home Assistant."""

from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

import ha
from ha import Announcer, HomeAssistant, parse_temperature, split_action
from server import SteakTimerApp, make_handler


@pytest.fixture
def base(tmp_path):
    app = SteakTimerApp(options={}, data_dir=tmp_path, token=None)
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(app))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}/"
    server.shutdown()


def call(url, body=None, method=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method or ("POST" if body is not None else "GET"),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as err:
        return err.code, err.read()


def test_page_and_api(base):
    status, html = call(base)
    assert status == 200 and b"<title>Steak Timer</title>" in html
    status, raw = call(base + "api/meta")
    meta = json.loads(raw)
    assert len(meta["cuts"]) == 10 and meta["home_assistant"]["connected"] is False
    status, raw = call(base + "api/state")
    assert json.loads(raw)["status"] == "ready"

    status, raw = call(base + "api/settings", {"doneness": "rare", "thickness": 25})
    state = json.loads(raw)
    assert status == 200 and state["settings"]["doneness"] == "rare" and state["settings"]["thickness"] == 25

    status, raw = call(base + "api/settings", {"doneness": "crispy"})
    assert status == 400 and "isn't a valid doneness" in json.loads(raw)["error"]

    status, raw = call(base + "api/start", {})
    assert status == 200 and json.loads(raw)["status"] == "cooking"
    status, raw = call(base + "api/start", {})
    assert status == 400 and "Already cooking" in json.loads(raw)["error"]
    assert json.loads(call(base + "api/pause", {})[1])["status"] == "paused"
    assert json.loads(call(base + "api/pause", {})[1])["status"] == "cooking"
    assert json.loads(call(base + "api/next", {})[1])["step_index"] == 1
    assert json.loads(call(base + "api/next", {"step": 0})[1])["step_index"] == 1  # a tap meant for the last step
    assert json.loads(call(base + "api/back", {"step": 1})[1])["step_index"] == 0
    assert json.loads(call(base + "api/ack", {"seq": 1})[1])["alert"]["acked"] is True
    assert json.loads(call(base + "api/stop", {})[1])["status"] == "ready"


def test_bad_requests(base):
    assert call(base + "api/next")[0] == 404  # actions are POST only
    assert call(base + "nope")[0] == 404
    req = urllib.request.Request(base + "api/settings", data=b"[1,2]", method="POST")
    with pytest.raises(urllib.error.HTTPError) as err:
        urllib.request.urlopen(req)
    assert err.value.code == 400


class FakeHA:
    def __init__(self):
        self.calls = []

    def fire_event(self, event, data):
        self.calls.append(("event", event, data))

    def call_action(self, domain, action, data):
        self.calls.append(("action", f"{domain}.{action}", data))


def test_announcer():
    ha = FakeHA()
    Announcer(ha, {"notify_service": "mobile_app_pixel", "tts_entity": "tts.google", "speaker": "media_player.kitchen"})(
        "steak_timer_step", {"message": "Flip!"}
    )
    assert [c[1] for c in ha.calls] == ["steak_timer_step", "notify.mobile_app_pixel", "tts.speak"]
    assert ha.calls[1][2]["data"]["tag"] == "steak_timer"
    assert ha.calls[2][2] == {"entity_id": "tts.google", "media_player_entity_id": "media_player.kitchen", "message": "Flip!"}
    ha2 = FakeHA()
    Announcer(ha2, {"notify_service": "notify.telegram"})("steak_timer_stopped", {"message": "x"})
    assert [c[1] for c in ha2.calls] == ["steak_timer_stopped"]  # stopping doesn't notify
    ha3 = FakeHA()
    Announcer(ha3, {"notify_service": "notify.telegram"})("steak_timer_finished", {"message": "Eat"})
    assert "data" not in ha3.calls[1][2]  # mobile-app extras only for mobile_app_ targets


def test_parsers():
    assert split_action("notify.mobile_app_x", "notify") == ("notify", "mobile_app_x")
    assert split_action("mobile_app_x", "notify") == ("notify", "mobile_app_x")
    assert parse_temperature({"state": "131", "attributes": {"unit_of_measurement": "°F"}}) == pytest.approx(55)
    assert parse_temperature({"state": "55.5", "attributes": {"unit_of_measurement": "°C"}}) == 55.5
    assert parse_temperature({"state": "unavailable"}) is None
    assert parse_temperature({"state": "abc"}) is None
    assert parse_temperature({"state": "nan"}) is None
    assert parse_temperature(["not", "a", "state"]) is None


# --------------------------------------------------------------------------- #
# A Home Assistant that misbehaves
# --------------------------------------------------------------------------- #
class StubHA:
    """A real HTTP server standing in for Home Assistant."""

    def __init__(self):
        self.got: list[tuple[float, str, str | None]] = []
        self.slow: dict[str, float] = {}
        self.status = 200
        self.cut_off = False
        self.reading = "21"
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def _reply(self, code, body, claim=None):
                self.send_response(code)
                self.send_header("Content-Length", str(claim or len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                body = json.dumps({"state": stub.reading, "attributes": {"unit_of_measurement": "°C"}}).encode()
                self._reply(stub.status, body, claim=500 if stub.cut_off else None)

            def do_POST(self):
                message = json.loads(self.rfile.read(int(self.headers["Content-Length"]))).get("message")
                time.sleep(next((s for part, s in stub.slow.items() if part in self.path), 0))
                if stub.status == 200:
                    stub.got.append((time.monotonic(), self.path, message))
                self._reply(stub.status, b"[]")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def messages(self, part):
        return [m for _, path, m in self.got if part in path]


@pytest.fixture
def stub():
    s = StubHA()
    yield s
    s.server.shutdown()


def wait_for(check, seconds=5.0):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.02)
    return False


def test_probe_reading_survives_a_reply_that_is_cut_off(stub, tmp_path):
    app = SteakTimerApp({"probe_entity": "sensor.p", "temperature_unit": "celsius"}, tmp_path, "t", stub.url)
    app.engine.start()
    app.start_background()
    try:
        assert wait_for(lambda: app.engine.probe_c == 21)
        stub.cut_off = True
        assert wait_for(lambda: app.engine.probe_c is None)  # not left showing the old temperature
        stub.cut_off, stub.reading = False, "24"
        assert wait_for(lambda: app.engine.probe_c == 24)
    finally:
        app.stop()


def test_poll_loop_survives_anything(tmp_path):
    app = SteakTimerApp({"probe_entity": "sensor.p", "temperature_unit": "celsius"}, tmp_path, "t", "http://127.0.0.1:1")
    app.engine.start()
    calls = []

    def broken(_):
        calls.append(1)
        raise RuntimeError("surprise")

    app.ha.probe_celsius = broken
    app.start_background()
    try:
        assert wait_for(lambda: len(calls) >= 2)
    finally:
        app.stop()


def test_probe_name_with_a_space_is_reported_not_fatal(stub, caplog):
    stub.status = 404
    client = HomeAssistant("t", stub.url)
    for _ in range(3):
        assert client.probe_celsius("Meat probe") is None
    assert [r.message for r in caplog.records] == [
        "Home Assistant has no entity called 'Meat probe'. Check the Meat probe option."
    ]


def test_bad_notification_name_does_not_delay_speech(stub):
    announce = Announcer(HomeAssistant("t", stub.url), {"notify_service": "my phone", "tts_entity": "tts.x", "speaker": "media_player.k"})
    announce("steak_timer_step", {"message": "Side 1"})
    assert wait_for(lambda: stub.messages("tts") == ["Side 1"], 2)
    announce("steak_timer_step", {"message": "Flip!"})
    assert wait_for(lambda: stub.messages("tts") == ["Side 1", "Flip!"], 2)


def test_slow_phone_alert_does_not_delay_speech(stub):
    stub.slow = {"notify": 2}
    announce = Announcer(HomeAssistant("t", stub.url), {"notify_service": "notify.p", "tts_entity": "tts.x", "speaker": "media_player.k"})
    announce("steak_timer_step", {"message": "Flip!"})
    assert wait_for(lambda: stub.messages("tts") == ["Flip!"], 1)


def test_alerts_wait_for_home_assistant_to_come_back_and_stale_ones_are_dropped(stub, monkeypatch):
    monkeypatch.setattr(ha, "RETRY_EVERY_S", 0.1)
    stub.status = 502
    announce = Announcer(HomeAssistant("t", stub.url), {"notify_service": "notify.p"})
    announce("steak_timer_step", {"message": "Flip!"})
    time.sleep(0.3)
    announce("steak_timer_step", {"message": "Off the heat!"})
    time.sleep(0.3)
    stub.status = 200
    assert wait_for(lambda: stub.messages("notify") == ["Off the heat!"])
    assert wait_for(lambda: stub.messages("events") == ["Flip!", "Off the heat!"])  # automations get them all


def test_everyone_in_the_house_can_see_the_page():
    import pathlib

    config = (pathlib.Path(__file__).parents[1] / "config.yaml").read_text()
    assert "panel_admin: false" in config.splitlines()
