"""Timer engine tests with a fake clock: pytest tests/"""

from __future__ import annotations

import json

import pytest

from engine import COOKING, DONE, PAUSED, READY, RESTING, Engine, UserError, validate_setting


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


def heat(engine: Engine, clock: Clock, start: float, end: float, seconds: float) -> None:
    """Warm the probe steadily from start to end, read every 2 seconds like the real loop."""
    n = max(1, round(seconds / 2))
    for i in range(1, n + 1):
        run(engine, clock, seconds / n)
        engine.update_probe(start + (end - start) * i / n)


def waiting(make, clock, probe: float = 40) -> Engine:
    """A pan cook whose time is up while the probe still reads low."""
    e = make(probe_entity="sensor.probe")
    e.start()
    heat(e, clock, 5, probe, e.plan.cook_seconds + 1)
    assert e.waiting_for_probe
    return e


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
    heat(e, clock, 5, 40, oven.duration + 1)
    assert e.waiting_for_probe and e.step_index == 0
    assert alerts[-1][0] == "steak_timer_probe_wait"
    heat(e, clock, 40, 49.2, 300)
    assert e.current_step.key == "heat_pan"
    assert alerts[-1][1]["message"].startswith("Probe reads 49\u00a0°C.")
    # Above the oven target during the sear must not skip anything.
    heat(e, clock, 49.2, 54, 180)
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
    assert e.snapshot()["probe"]["problem"] == "hot"
    e.update_probe(18)  # now it's in the raw steak
    assert e.probe_armed
    heat(e, clock, 18, 53.5, 200)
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
    # A longer one picks up where the cook should be now.
    clock.t += 25 + e2.plan.steps[1].duration + 10
    e3 = make()
    assert e3.step_index == 2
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


@pytest.mark.parametrize("text", ["{not json", "null", "[]", ""])
def test_corrupt_state_file_is_ignored(env, text):
    make, _, _, path = env
    path.write_text(text)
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


# --------------------------------------------------------------------------- #
# The probe can't be trusted blindly
# --------------------------------------------------------------------------- #
def test_losing_the_probe_while_waiting_keeps_asking_for_help(env):
    make, clock, alerts, _ = env
    e = waiting(make, clock)
    n = len(alerts)
    for _ in range(150):  # 5 minutes with no reading
        run(e, clock, 2)
        e.update_probe(None)
    told = alerts[n:]
    assert {a[0] for a in told} == {"steak_timer_probe_check"} and len(told) == 3
    assert "last read 40\u00a0°C" in told[0][1]["message"] and "check the steak yourself" in told[0][1]["message"]
    assert e.snapshot()["probe"]["problem"] == "lost"
    # And it picks up again when the probe comes back.
    heat(e, clock, 45, 53.2, 60)
    assert e.status == RESTING


def test_frozen_probe_while_waiting_is_called_out(env):
    make, clock, alerts, _ = env
    e = waiting(make, clock)
    n = len(alerts)
    for _ in range(90):  # 3 minutes at exactly the same reading
        run(e, clock, 2)
        e.update_probe(40)
    assert "stuck on 40\u00a0°C" in alerts[n][1]["message"] and alerts[n][0] == "steak_timer_probe_check"


def test_losing_the_probe_mid_cook_falls_back_to_the_clock(env):
    make, clock, alerts, _ = env
    e = make(probe_entity="sensor.probe")
    e.start()
    heat(e, clock, 5, 20, 60)
    for _ in range(30):
        run(e, clock, 2)
        e.update_probe(None)
    lost = [a for a in alerts if a[0] == "steak_timer_probe_check"]
    assert len(lost) == 1 and "go by the clock" in lost[0][1]["message"]
    run(e, clock, e.plan.cook_seconds)
    assert e.status == RESTING


def test_brief_dropout_as_time_runs_out_still_waits(env):
    make, clock, _, _ = env
    e = make(probe_entity="sensor.probe")
    e.start()
    heat(e, clock, 5, 40, e.plan.cook_seconds - 4)
    e.update_probe(None)
    run(e, clock, 6)
    assert e.waiting_for_probe


def test_waiting_with_a_working_probe_gives_updates(env):
    make, clock, alerts, _ = env
    e = waiting(make, clock)
    n = len(alerts)
    heat(e, clock, 40, 46, 250)
    assert [a[0] for a in alerts[n:]] == ["steak_timer_probe_wait"] * 2


def test_one_wild_reading_cannot_end_the_cook(env):
    make, clock, alerts, _ = env
    e = make(probe_entity="sensor.probe")
    e.start()
    heat(e, clock, 5, 18, 30)
    e.update_probe(95)
    assert e.current_step.key == "side_1"
    run(e, clock, 2)
    e.update_probe(18.5)
    assert e.current_step.key == "side_1" and len(alerts) == 1


def test_probe_that_slipped_out_is_ignored_and_mentioned_once(env):
    make, clock, alerts, _ = env
    e = make(probe_entity="sensor.probe")
    e.start()
    heat(e, clock, 5, 18, 30)
    heat(e, clock, 95, 140, 120)  # touching the pan
    assert e.current_step.key == "side_1"
    assert [a[0] for a in alerts] == ["steak_timer_step", "steak_timer_probe_check"]
    assert "Check it's still in the middle" in alerts[-1][1]["message"]
    assert e.snapshot()["probe"]["problem"] == "jumped"


def test_leap_to_a_believable_temperature_counts_once_it_holds(env):
    make, clock, _, _ = env
    e = make(probe_entity="sensor.probe")
    e.start()
    e.update_probe(20)  # in the air
    e.update_probe(55)  # pushed into a steak that's already done
    assert e.status == COOKING
    heat(e, clock, 55, 56, 24)
    assert e.status == RESTING


def test_probe_that_got_there_during_a_pause_counts_on_resume(env):
    make, clock, _, _ = env
    e = waiting(make, clock)
    e.pause_resume()
    heat(e, clock, 40, 70, 120)
    assert e.status == PAUSED
    e.pause_resume()
    assert e.status == RESTING


def test_nonsense_probe_values_are_ignored(env):
    make, *_ = env
    e = make(probe_entity="sensor.probe")
    e.start()
    for bad in (float("nan"), float("inf")):
        e.update_probe(bad)
        assert e.snapshot()["probe"]["text"] is None


def test_reading_that_rounds_to_the_target_reads_sensibly(env):
    make, clock, alerts, _ = env
    waiting(make, clock, probe=52.7)
    assert "just short of 53\u00a0°C" in alerts[-1][1]["message"]


# --------------------------------------------------------------------------- #
# Next, Back and acknowledging
# --------------------------------------------------------------------------- #
def test_next_tapped_as_the_timer_moves_on_does_not_skip_a_step(env):
    make, clock, _, _ = env
    e = make()
    e.start()
    run(e, clock, e.plan.steps[0].duration)
    assert e.current_step.key == "side_2"
    e.next_step(expected=0)  # they tapped while looking at side 1
    assert e.current_step.key == "side_2"
    e.next_step(expected=1)
    assert e.current_step.key == "baste"


def test_back_undoes_an_accidental_next(env):
    make, clock, alerts, _ = env
    e = make()
    e.start()
    run(e, clock, 60)
    ends = e.step_ends_at
    e.next_step()
    run(e, clock, 5)
    e.previous_step()
    assert e.current_step.key == "side_1" and e.step_ends_at == ends
    assert alerts[-1][1]["message"].startswith("Back to Side 1")
    with pytest.raises(UserError):
        e.previous_step()


def test_back_to_a_finished_step_runs_it_again(env):
    make, clock, _, _ = env
    e = make()
    e.start()
    run(e, clock, e.plan.steps[0].duration + 10)
    e.previous_step()
    assert e.current_step.key == "side_1" and e.remaining() == e.plan.steps[0].duration


def test_back_from_the_rest_overrules_the_probe(env):
    make, clock, _, _ = env
    e = make(probe_entity="sensor.probe")
    e.start()
    heat(e, clock, 5, 53.2, 300)
    assert e.status == RESTING
    e.previous_step()
    heat(e, clock, 53.2, 54, 10)
    assert e.current_step.key == "baste"  # not bounced straight back to the rest


def test_only_alerts_nobody_asked_for_need_an_answer(env):
    make, clock, _, _ = env
    e = make()
    e.start()
    assert e.alert["acked"]
    run(e, clock, e.plan.steps[0].duration)
    assert not e.alert["acked"]
    e.acknowledge(e.alert["seq"] - 1)  # an answer to an older alert
    assert not e.alert["acked"]
    e.acknowledge(e.alert["seq"])
    assert e.alert["acked"]
    e.next_step()
    assert e.alert["acked"]


# --------------------------------------------------------------------------- #
# Restarts
# --------------------------------------------------------------------------- #
def test_missing_a_flip_during_a_restart_is_announced(env):
    make, clock, alerts, _ = env
    e = make()
    e.start()
    run(e, clock, e.plan.steps[0].duration - 10)
    clock.t += 40
    n = len(alerts)
    e2 = make()
    assert e2.current_step.key == "side_2" and len(alerts) == n + 1
    assert "Now: Side 2" in alerts[-1][1]["message"] and not e2.alert["acked"]
    make()  # restarting again within the same step has nothing new to say
    assert len(alerts) == n + 1


def test_restart_across_the_end_of_an_oven_step_checks_the_probe(env):
    make, clock, alerts, _ = env
    e = make(probe_entity="sensor.probe")
    e.start({"method": "reverse_sear", "thickness": 45})
    heat(e, clock, 5, 20, e.current_step.duration - 10)
    clock.t += 40
    e2 = make(probe_entity="sensor.probe")
    assert e2.current_step.key == "oven" and e2.waiting_for_probe
    heat(e2, clock, 20, 20.5, 10)
    assert alerts[-1][0] == "steak_timer_probe_wait"


def test_restart_long_after_the_cook_says_nothing(env):
    make, clock, alerts, _ = env
    e = make(probe_entity="sensor.probe")
    e.start()
    n = len(alerts)
    clock.t += 86_400
    assert make(probe_entity="sensor.probe").status == DONE and len(alerts) == n


def test_removing_the_probe_while_waiting_does_not_strand_the_cook(env):
    make, clock, _, _ = env
    waiting(make, clock)
    e = make()  # restarted without a probe
    run(e, clock, 1)
    assert e.status == RESTING


def test_infinite_thickness_is_refused():
    with pytest.raises(UserError):
        validate_setting("thickness", float("inf"))
