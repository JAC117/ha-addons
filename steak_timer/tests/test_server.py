"""Web API tests: a real HTTP server on a random port, no Home Assistant."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import pytest

from ha import Announcer, parse_temperature, split_action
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
    assert json.loads(call(base + "api/stop", {})[1])["status"] == "ready"


def test_bad_requests(base):
    assert call(base + "api/next")[0] == 404  # actions are POST only
    assert call(base + "nope")[0] == 404
    req = urllib.request.Request(base + "api/settings", data=b"[1,2]", method="POST")
    try:
        urllib.request.urlopen(req)
    except urllib.error.HTTPError as err:
        assert err.code == 400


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
