"""The web page, in a real browser. Skipped unless Playwright and a Chrome or Chromium are installed:

pip install playwright && playwright install chromium
"""

from __future__ import annotations

import shutil
import threading
import time
from http.server import ThreadingHTTPServer

import pytest

sync_api = pytest.importorskip("playwright.sync_api")

from server import SteakTimerApp, make_handler  # noqa: E402


@pytest.fixture(scope="module")
def browser():
    with sync_api.sync_playwright() as p:
        args = ["--no-sandbox", "--host-resolver-rules=MAP homeassistant.test 127.0.0.1"]
        try:
            b = p.chromium.launch(args=args)
        except sync_api.Error:
            chrome = shutil.which("google-chrome") or shutil.which("chromium")
            if not chrome:
                pytest.skip("no browser installed")
            b = p.chromium.launch(args=args, executable_path=chrome)
        yield b
        b.close()


class Site:
    """The app on a real port, with a clock the test can wind forward."""

    def __init__(self, tmp_path, browser, options=None):
        self.app = SteakTimerApp(options or {}, tmp_path, None)
        self.engine = self.app.engine
        self.ahead = 0.0
        self.engine.clock = lambda: time.time() + self.ahead
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.app))
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.app.start_background()
        self.browser = browser
        self.contexts = []

    def open(self, host="localhost", fonts=lambda route: route.abort(), **kw):
        context = self.browser.new_context(viewport={"width": 390, "height": 844}, **kw)
        self.contexts.append(context)
        context.route("**/*googleapis*/**", fonts)
        page = context.new_page()
        page.goto(f"http://{host}:{self.port}/", wait_until="commit")
        page.wait_for_function("typeof S !== 'undefined' && S !== null")
        return page

    def skip(self, seconds):
        self.ahead += seconds

    def close(self):
        for c in self.contexts:
            c.close()
        self.app.stop()
        self.server.shutdown()


@pytest.fixture
def site(tmp_path, browser):
    s = Site(tmp_path, browser)
    yield s
    s.close()


@pytest.fixture
def probe_site(tmp_path, browser):
    s = Site(tmp_path, browser, {"probe_entity": "sensor.probe"})
    yield s
    s.close()


def title_becomes(page, text, seconds=6):
    page.wait_for_function("(t) => document.getElementById('title').textContent === t", arg=text, timeout=seconds * 1000)


def test_keeps_up_after_a_refused_change(site):
    page = site.open()
    site.engine.start()  # from another device
    page.evaluate("change('doneness', 'rare')")
    title_becomes(page, "Side 1")
    site.skip(site.engine.plan.steps[0].duration)
    title_becomes(page, "Side 2")
    assert page.is_visible("#alert")


def test_keeps_up_after_the_network_drops(site):
    page = site.open()
    page.context.set_offline(True)
    page.click("#opt-doneness [data-value=rare]")
    page.wait_for_selector("#offline", state="visible")
    # The page doesn't pretend the change went through.
    assert page.get_attribute("#opt-doneness [data-value=medium_rare]", "aria-checked") == "true"
    page.context.set_offline(False)
    page.wait_for_selector("#offline", state="hidden", timeout=8000)
    page.click("#btn-start")
    title_becomes(page, "Side 1")
    site.skip(site.engine.plan.steps[0].duration)
    title_becomes(page, "Side 2")


def test_a_failed_thickness_change_is_not_left_on_the_page(site):
    page = site.open()
    page.context.set_offline(True)
    page.evaluate("(() => { const r = $('thick'); r.value = 55; r.dispatchEvent(new Event('input')); })()")
    page.wait_for_function("$('thick-out').textContent === '30mm' && $('thick').value === '30'", timeout=5000)


def test_start_uses_the_thickness_on_the_screen(site):
    page = site.open()
    page.evaluate("(() => { const r = $('thick'); r.value = 35; r.dispatchEvent(new Event('input')); $('btn-start').click(); })()")
    title_becomes(page, "Side 1")
    assert site.engine.plan.thickness_mm == 35
    page.wait_for_timeout(500)
    assert not page.is_visible("#toast")


def test_next_tapped_as_the_timer_moves_on(site):
    page = site.open()
    page.click("#btn-start")
    title_becomes(page, "Side 1")
    site.skip(site.engine.plan.steps[0].duration)
    while site.engine.step_index == 0:
        time.sleep(0.01)
    page.evaluate("$('btn-next').click()")  # the page still says side 1
    title_becomes(page, "Side 2")
    page.wait_for_timeout(1200)
    assert site.engine.current_step.key == "side_2"


def test_back(site):
    page = site.open()
    page.click("#btn-start")
    title_becomes(page, "Side 1")
    assert page.is_disabled("#btn-back")
    page.click("#btn-next")
    title_becomes(page, "Side 2")
    page.click("#btn-back")
    title_becomes(page, "Side 1")


def test_beeps_until_someone_answers(site):
    page, other = site.open(), site.open()
    for p in (page, other):
        p.evaluate("window.beeps = 0; chime = () => { window.beeps++; }; null")
    page.click("#btn-start")
    title_becomes(other, "Side 1")
    page.wait_for_timeout(5000)
    assert page.evaluate("beeps") == 1  # your own tap: once is enough
    site.skip(site.engine.plan.steps[0].duration)
    title_becomes(page, "Side 2")
    page.wait_for_timeout(9000)
    assert page.evaluate("beeps") >= 3
    page.click("#alert-ok")
    other.wait_for_selector("#alert", state="hidden", timeout=3000)  # answered for everyone
    before = page.evaluate("beeps"), other.evaluate("beeps")
    page.wait_for_timeout(5000)
    assert (page.evaluate("beeps"), other.evaluate("beeps")) == before


def test_alert_after_an_app_restart_is_new(site):
    page = site.open()
    page.click("#btn-start")
    title_becomes(page, "Side 1")
    page.click("#alert-ok")
    # The app restarts mid-flip: its alert counter starts again at 1.
    with site.engine._lock:
        site.engine.alert = {**site.engine.alert, "seq": 0}
        site.engine._emit("steak_timer_step", "Steak Timer restarted and missed a change.")
    page.wait_for_selector("#alert", state="visible", timeout=3000)


def test_pausing_while_waiting_for_the_probe(probe_site):
    engine = probe_site.engine
    page = probe_site.open()
    page.click("#btn-start")
    title_becomes(page, "Side 1")
    engine.update_probe(40)
    for reading in (41, 42, 43):  # side 1, side 2, baste
        probe_site.skip(engine.remaining() + 1)
        time.sleep(0.6)
        engine.update_probe(reading)
    page.wait_for_function("$('instruction').textContent.includes('Waiting for the probe')", timeout=4000)
    page.click("#btn-pause")
    page.wait_for_function("$('instruction').textContent.includes('Press Resume')", timeout=4000)
    assert "Paused" in page.inner_text("#kicker")


def test_lost_probe_shows_what_to_do(probe_site):
    engine = probe_site.engine
    page = probe_site.open()
    page.click("#btn-start")
    title_becomes(page, "Side 1")
    engine.update_probe(40)
    for _ in range(3):
        probe_site.skip(engine.remaining() + 1)
        time.sleep(0.6)
    engine.update_probe(None)
    probe_site.skip(31)
    page.wait_for_function("$('instruction').textContent.includes('Check the steak yourself')", timeout=4000)
    page.wait_for_function("$('alert-text').textContent.includes('lost the probe')", timeout=4000)


def test_says_so_when_it_cannot_keep_the_screen_on(site):
    page = site.open(host="homeassistant.test")
    assert page.evaluate("isSecureContext") is False
    page.click("#btn-start")
    page.wait_for_selector("#awake-note", state="visible")
    assert "https" in page.inner_text("#awake-note")


def test_slow_fonts_do_not_hold_up_the_page(site):
    start = time.monotonic()
    page = site.open(fonts=lambda route: None)  # never answered
    page.wait_for_function("performance.getEntriesByName('first-contentful-paint').length > 0", timeout=3000)
    assert time.monotonic() - start < 4


def test_sound_wakes_up_on_the_first_touch(site):
    page = site.open(has_touch=True, is_mobile=True)
    assert page.inner_text("#sound") == "Tap for sound"
    page.tap("h1")
    page.wait_for_function("audio && audio.state === 'running'", timeout=3000)
    assert page.inner_text("#sound") == "Sound on"
