"""Timer engine tests with a fake clock: pytest tests/"""

from __future__ import annotations

import json

import pytest

from engine import COOKING, DONE, PAUSED, READY, RESTING, Engine, UserError


class Clock:
    def __init__(self) -> None:
        self.t = 1_000_000.0

    def __call__(self) -> float:
        return self.t


def run(engine: Engine, clock: Clock, seconds: float, step: float = 0.25) -> None:
    """Advance time, ticking like the real loop does."""
    end = clock.t + seconds
    while clock.t < end:
        clock.t = min(end, clock.t + step)
        engine.tick()


@pytest.fixture
def env(tmp_path):
    clock = Clock()
    alerts: list[tuple[str, dict]] = []
    path = tmp_path / "state.json"

    def make(**kw) -> Engine:
        return Engine(state_path=path, clock=clock, on_alert=lambda e, d: alerts.append((e, d)), **kw)

    return make, clock, alerts, path


def test_full_cook(env):
    make, clock, alerts, _ = env
    e = make()
    assert e.status == READY
    assert [s.key for s in e.plan.steps] == ["side_1", "side_2", "baste", "rest"]
    e.start()
    assert e.status == COOKING and e.step_index == 0
    with pytest.raises(UserError):
        e.set_settings({"doneness": "rare"})
    total = e.plan.total_seconds
    assert e.finish_at() == clock.t + total
    run(e, clock, total + 1)
    assert e.status == DONE
    events = [a[0] for a in alerts]
    assert events == ["steak_timer_step"] * 4 + ["steak_timer_finished"]
    assert alerts[1][1]["message"].startswith("Flip!")
    assert e.alert["seq"] == 5
    e.set_settings({"doneness": "rare"})
    assert e.status == READY and e.plan.doneness.key == "rare"


def test_steps_do_not_drift(env):
    make, clock, _, _ = env
    e = make()
    start = clock.t
    e.start()
    run(e, clock, e.plan.steps[0].duration + e.plan.steps[1].duration + 0.9, step=0.7)
    # Ends are chained from the schedule, not from when the tick noticed.
    assert e.step_ends_at == start + sum(s.duration for s in e.plan.steps[:3])


def test_pause_resume_next_stop(env):
    make, clock, alerts, _ = env
    e = make()
    e.start({"method": "sous_vide", "thickness": 30, "doneness": "medium"})
    bath = e.plan.steps[0].duration
    run(e, clock, 600)
    e.pause_resume()
    assert e.status == PAUSED and e.remaining() == pytest.approx(bath - 600)
    run(e, clock, 10_000)
    assert e.status == PAUSED and e.step_index == 0
    e.pause_resume()
    assert e.status == COOKING and e.remaining() == pytest.approx(bath - 600)
    e.next_step()
    assert e.current_step.key == "dry"
    e.stop()
    assert e.status == READY and alerts[-1][0] == "steak_timer_stopped"
    with pytest.raises(UserError):
        e.next_step()
    with pytest.raises(UserError):
        e.start({"thickness": 5})
    with pytest.raises(UserError):
        e.start({"cut": "wagyu_burger"})


def test_probe_waits_then_moves_on(env):
    make, clock, alerts, _ = env
    e = make(probe_entity="sensor.probe")
    e.set_settings({"method": "reverse_sear", "thickness": 45})
    e.start()
    oven = e.current_step
    assert oven.key == "oven" and oven.probe_target_c == 49
    e.update_probe(40)
    run(e, clock, oven.duration + 1)
    assert e.waiting_for_probe and e.step_index == 0
    assert alerts[-1][0] == "steak_timer_probe_wait"
    e.update_probe(49.2)
    assert e.current_step.key == "heat_pan"
    assert alerts[-1][1]["message"].startswith("Probe reads 49\u00a0°C.")
    # Above the oven target during the sear must not skip anything.
    run(e, clock, 180)
    e.update_probe(54)
    assert e.current_step.key == "sear_1"


def test_probe_reaching_pull_skips_to_rest(env):
    make, clock, _, _ = env
    e = make(probe_entity="sensor.probe")
    e.start()
    e.update_probe(20)
    run(e, clock, e.plan.steps[0].duration + 30)
    e.update_probe(50)
    assert e.current_step.key == "side_2"
    e.update_probe(53.2)
    assert e.status == RESTING


def test_stale_probe_reading_cannot_skip_a_raw_steak(env):
    make, clock, _, _ = env
    e = make(probe_entity="sensor.probe")
    e.update_probe(60)  # left over from the last cook
    e.start()
    assert e.current_step.key == "side_1"  # start discards the old reading
    e.update_probe(60)  # still reads hot (e.g. in a hot pan): not trusted yet
    assert e.current_step.key == "side_1" and not e.probe_armed
    assert e.snapshot()["probe"]["armed"] is False
    e.update_probe(18)  # now it's in the raw steak
    assert e.probe_armed
    e.update_probe(53.5)
    assert e.status == RESTING


def test_restore_after_restart(env):
    make, clock, alerts, path = env
    e = make()
    e.set_settings({"cut": "porterhouse", "thickness": 25})
    e.start()
    run(e, clock, 30)
    clock.t += 5
    e2 = make()
    assert e2.settings["cut"] == "porterhouse" and e2.status == COOKING and e2.step_index == 0
    assert e2.remaining() == pytest.approx(25)
    # A long outage skips silently to where the cook should be now.
    clock.t += 25 + e2.plan.steps[1].duration + 10
    n = len(alerts)
    e3 = make()
    assert e3.step_index == 2 and len(alerts) == n
    clock.t += 3600
    assert make().status == DONE
    # Paused cooks stay paused.
    e4 = make()
    e4.stop()
    e4.start()
    run(e4, clock, 20)
    e4.pause_resume()
    clock.t += 999
    e5 = make()
    assert e5.status == PAUSED and e5.remaining() == pytest.approx(40)
    assert json.loads(path.read_text())["run"]["status"] == PAUSED


def test_corrupt_state_file_is_ignored(env):
    make, _, _, path = env
    path.write_text("{not json")
    assert make().status == READY


def test_fahrenheit_text(env):
    make, *_ = env
    e = make(fahrenheit=True)
    snap = e.snapshot()
    assert snap["plan"]["final_temperature"] == "133\u00a0°F"
    e.set_fahrenheit(False)
    assert e.snapshot()["plan"]["final_temperature"] == "56\u00a0°C"


def test_alert_handler_errors_are_contained(tmp_path):
    def boom(*_):
        raise RuntimeError("notify broke")

    e = Engine(state_path=tmp_path / "s.json", on_alert=boom)
    e.start()  # must not raise
    assert e.status == COOKING
