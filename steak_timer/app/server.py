"""Steak Timer app: the web page (via Home Assistant ingress) plus the timer loop."""

from __future__ import annotations

import json
import logging
import os
import signal
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from engine import Engine, UserError, meta  # noqa: E402
from ha import DEFAULT_API, Announcer, HomeAssistant  # noqa: E402

_LOGGER = logging.getLogger("steak_timer")

# Only the Supervisor's ingress proxy (and localhost) may talk to us.
INGRESS_CLIENTS = {"172.30.32.2", "127.0.0.1", "::1"}
MAX_BODY = 16 * 1024


def load_options(path: Path) -> dict[str, Any]:
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as err:
        _LOGGER.warning("Couldn't read %s: %s", path, err)
        return {}


class SteakTimerApp:
    """Wires the engine, Home Assistant and the background loops together."""

    def __init__(
        self,
        options: dict[str, Any],
        data_dir: Path,
        token: str | None,
        api_url: str = DEFAULT_API,
        allow_all: bool = False,
    ) -> None:
        self.options = options
        self.allow_all = allow_all
        self.unit_pref = options.get("temperature_unit") or "auto"
        self.probe_entity = (options.get("probe_entity") or "").strip() or None
        self.ha = HomeAssistant(token, api_url)
        self.announcer = Announcer(self.ha, options)
        data_dir.mkdir(parents=True, exist_ok=True)
        self.engine = Engine(
            state_path=data_dir / "state.json",
            on_alert=self.announcer,
            fahrenheit=self.unit_pref == "fahrenheit",
            probe_entity=self.probe_entity,
        )
        self.index_html = (HERE / "web" / "index.html").read_bytes()
        self._stop = threading.Event()

    def start_background(self) -> None:
        threading.Thread(target=self._tick_loop, name="tick", daemon=True).start()
        if self.ha.available:
            threading.Thread(target=self._ha_loop, name="ha-poll", daemon=True).start()
        else:
            _LOGGER.warning("No SUPERVISOR_TOKEN: running without Home Assistant (no probe or notifications)")

    def stop(self) -> None:
        self._stop.set()

    def _tick_loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.engine.tick()
            except Exception:  # noqa: BLE001
                _LOGGER.exception("Timer tick failed")
            self._stop.wait(0.25)

    def _ha_loop(self) -> None:
        self._units_done = self.unit_pref != "auto"
        self._next_units = self._last_probe = 0.0
        while not self._stop.is_set():
            try:
                self._poll_ha(time.monotonic())
            except Exception:  # noqa: BLE001 - whatever goes wrong, keep watching the steak
                _LOGGER.exception("Couldn't read from Home Assistant")
                self.engine.update_probe(None)
            self._stop.wait(0.5)

    def _poll_ha(self, now: float) -> None:
        # The probe first: units can wait, the steak can't.
        # Every 2 s while cooking (checked each loop, so a new cook speeds it up at once), else every 15 s.
        if self.probe_entity and now - self._last_probe >= (2 if self.engine.is_running else 15):
            self._last_probe = now
            self.engine.update_probe(self.ha.probe_celsius(self.probe_entity))
        if not self._units_done and now >= self._next_units:
            unit = self.ha.temperature_unit()
            if unit:
                self.engine.set_fahrenheit(unit == "°F")
                self._units_done = True
                _LOGGER.info("Using %s from Home Assistant", unit)
            else:
                self._next_units = now + 30

    def meta(self) -> dict[str, Any]:
        return {
            **meta(self.engine.fahrenheit),
            "home_assistant": {
                "connected": self.ha.available,
                "notifications": self.announcer.notify,
                "speaker": self.announcer.speaker if self.announcer.tts_entity else None,
                "probe": self.probe_entity,
            },
        }


def step_number(body: dict[str, Any] | None) -> int | None:
    """The step the person was looking at when they tapped, if the page said."""
    step = (body or {}).get("step")
    return step if isinstance(step, int) else None


def make_handler(app: SteakTimerApp) -> type[BaseHTTPRequestHandler]:
    engine = app.engine

    actions = {
        "/api/settings": lambda body: engine.set_settings(body or {}),
        "/api/start": lambda body: engine.start(body or None),
        "/api/next": lambda body: engine.next_step(step_number(body)),
        "/api/back": lambda body: engine.previous_step(step_number(body)),
        "/api/ack": lambda body: engine.acknowledge((body or {}).get("seq")),
        "/api/pause": lambda body: engine.pause_resume(),
        "/api/stop": lambda body: engine.stop(),
    }

    class Handler(BaseHTTPRequestHandler):
        server_version = "SteakTimer/1.1"
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:  # quiet access log
            _LOGGER.debug("%s - %s", self.client_address[0], fmt % args)

        def _allowed(self) -> bool:
            if app.allow_all or self.client_address[0] in INGRESS_CLIENTS:
                return True
            self._send(HTTPStatus.FORBIDDEN, b"Open Steak Timer from the Home Assistant sidebar.", "text/plain")
            return False

        def _send(self, status: HTTPStatus, body: bytes, content_type: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, data: Any, status: HTTPStatus = HTTPStatus.OK) -> None:
            self._send(status, json.dumps(data).encode(), "application/json")

        def do_HEAD(self) -> None:
            self.do_GET()

        def do_GET(self) -> None:
            if not self._allowed():
                return
            path = self.path.split("?", 1)[0]
            if path in ("/", "/index.html"):
                self._send(HTTPStatus.OK, app.index_html, "text/html; charset=utf-8")
            elif path == "/api/state":
                self._json(engine.snapshot())
            elif path == "/api/meta":
                self._json(app.meta())
            elif path == "/api/health":
                self._json({"ok": True})
            else:
                self._json({"error": "Not found."}, HTTPStatus.NOT_FOUND)

        def do_POST(self) -> None:
            if not self._allowed():
                return
            path = self.path.split("?", 1)[0]
            action = actions.get(path)
            if action is None:
                self._json({"error": "Not found."}, HTTPStatus.NOT_FOUND)
                return
            length = int(self.headers.get("Content-Length") or 0)
            if length > MAX_BODY:
                self._json({"error": "Request too large."}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                return
            raw = self.rfile.read(length) if length else b""
            try:
                body = json.loads(raw) if raw.strip() else None
            except ValueError:
                self._json({"error": "Send JSON."}, HTTPStatus.BAD_REQUEST)
                return
            if body is not None and not isinstance(body, dict):
                self._json({"error": "Send a JSON object."}, HTTPStatus.BAD_REQUEST)
                return
            try:
                action(body)
            except UserError as err:
                self._json({"error": str(err)}, HTTPStatus.BAD_REQUEST)
                return
            self._json(engine.snapshot())

    return Handler


def main() -> None:
    logging.basicConfig(
        level=logging.DEBUG if os.environ.get("STEAK_TIMER_DEBUG") else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    data_dir = Path(os.environ.get("STEAK_TIMER_DATA", "/data"))
    app = SteakTimerApp(
        options=load_options(data_dir / "options.json"),
        data_dir=data_dir,
        token=os.environ.get("SUPERVISOR_TOKEN"),
        api_url=os.environ.get("STEAK_TIMER_HA_API", DEFAULT_API),
        allow_all=os.environ.get("STEAK_TIMER_ALLOW_ALL") == "1",
    )
    port = int(os.environ.get("STEAK_TIMER_PORT", "8099"))
    server = ThreadingHTTPServer(("0.0.0.0", port), make_handler(app))  # noqa: S104 - ingress needs it
    server.daemon_threads = True

    def shutdown(*_: Any) -> None:
        app.stop()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    app.start_background()
    _LOGGER.info("Steak Timer listening on port %s", port)
    server.serve_forever()
    _LOGGER.info("Steak Timer stopped")


if __name__ == "__main__":
    main()
