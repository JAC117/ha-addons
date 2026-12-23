"""Tests for the cooking model (no Home Assistant needed): pytest tests/"""

from __future__ import annotations

import itertools
import pathlib
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).parents[1] / "app"))

from guide import (  # noqa: E402
    CUTS,
    DONENESS,
    DONENESS_ORDER,
    FLIP_STYLES,
    METHODS,
    PHASE_REST,
    build_plan,
    fmt_clock,
    fmt_human,
    fmt_temp,
)

ALL = list(
    itertools.product(CUTS, DONENESS, METHODS, [10, 20, 30, 45, 60, 80], FLIP_STYLES)
)


@pytest.mark.parametrize(("cut", "doneness", "method", "mm", "flip"), ALL)
def test_every_combination_builds_a_sane_plan(cut, doneness, method, mm, flip):
    plan = build_plan(cut, doneness, method, mm, flip)
    assert plan.steps, "no steps"
    assert plan.steps[-1].phase == PHASE_REST
    assert all(s.duration > 0 for s in plan.steps)
    assert sum(1 for s in plan.steps if s.phase == PHASE_REST) == 1
    assert plan.pull_c <= plan.final_c
    assert len(plan.summary()) <= 255
    assert len({s.key for s in plan.steps}) == len(plan.steps), "duplicate step keys"
    # Sensible bounds (an 80 mm steak in a water bath genuinely needs ~11 hours).
    assert plan.total_seconds < {"sous_vide": 12, "reverse_sear": 3}.get(method, 2) * 3600
    if method in ("pan_sear", "grill"):
        assert plan.cook_seconds < 75 * 60
        assert plan.probe_done_c == plan.pull_c
        # The last cooking step carries the probe target.
        last_cook = [s for s in plan.steps if s.phase != PHASE_REST][-1]
        assert last_cook.probe_target_c == plan.pull_c
    else:
        assert plan.probe_done_c is None
    assert plan.markdown().startswith("### ")


@pytest.mark.parametrize("method", ["pan_sear", "grill", "reverse_sear"])
def test_more_done_takes_longer(method):
    times = [build_plan("scotch_fillet", d, method, 30).cook_seconds for d in DONENESS_ORDER]
    assert times == sorted(times)


@pytest.mark.parametrize("method", list(METHODS))
def test_thicker_takes_longer(method):
    times = [build_plan("scotch_fillet", "medium_rare", method, mm).cook_seconds for mm in (15, 25, 35, 50, 70)]
    assert times == sorted(times)


def test_doneness_temperatures_rise():
    temps = [DONENESS[d].final_c for d in DONENESS_ORDER]
    assert temps == sorted(temps)


def test_reference_pan_sear_timing():
    # 25 mm medium-rare porterhouse: ~3.5 min a side, flipped once.
    plan = build_plan("porterhouse", "medium_rare", "pan_sear", 25)
    sides = sum(s.duration for s in plan.steps if s.key in ("side_1", "side_2", "baste"))
    assert 6 * 60 <= sides <= 8 * 60
    assert plan.steps[0].key == "fat_edge"


def test_thick_pan_sear_finishes_in_oven():
    plan = build_plan("eye_fillet", "medium_rare", "pan_sear", 50)
    assert [s.key for s in plan.steps] == ["sear_1", "sear_2", "oven", "rest"]


def test_sous_vide_has_no_carryover_and_warns_when_long_and_low():
    plan = build_plan("scotch_fillet", "rare", "sous_vide", 50)
    assert plan.pull_c == plan.final_c and plan.carryover_c == 0
    assert any("2½ hours" in w for w in plan.warnings)
    assert not build_plan("scotch_fillet", "medium_rare", "sous_vide", 50).warnings


def test_lean_cut_warning():
    assert any("tough" in w for w in build_plan("skirt", "well_done", "grill", 15).warnings)
    assert not build_plan("skirt", "medium_rare", "grill", 15).warnings


def test_fahrenheit_text():
    plan = build_plan("rump", "medium", "pan_sear", 25, fahrenheit=True)
    assert "°F" in plan.markdown() and "°C" not in plan.markdown()


def test_formatting():
    assert fmt_clock(0) == "0:00"
    assert fmt_clock(59.2) == "1:00"
    assert fmt_clock(3725) == "1:02:05"
    assert fmt_human(45) == "45\u00a0s"
    assert fmt_human(210) == "3\u00a0min 30\u00a0s"
    assert fmt_human(4800) == "1\u00a0h 20\u00a0min"
    assert fmt_temp(56) == "56\u00a0°C"
    assert fmt_temp(56, True) == "133\u00a0°F"


def test_bad_input():
    with pytest.raises(ValueError):
        build_plan("wagyu_burger")
    with pytest.raises(ValueError):
        build_plan(flip_style="sideways")
    assert build_plan(thickness_mm=500).thickness_mm == 80


@pytest.mark.parametrize("cut", list(CUTS))
@pytest.mark.parametrize("doneness", DONENESS_ORDER)
@pytest.mark.parametrize("method", ["pan_sear", "grill"])
def test_time_on_the_heat_never_leaps_with_one_more_millimetre(cut, doneness, method):
    times = [build_plan(cut, doneness, method, mm).cook_seconds for mm in range(10, 81)]
    for mm, (a, b) in enumerate(zip(times, times[1:]), 11):
        assert b <= a * 1.2 + 10, f"{a} s at {mm - 1} mm, {b} s at {mm} mm"


@pytest.mark.parametrize("cut", list(CUTS))
@pytest.mark.parametrize("doneness", DONENESS_ORDER)
@pytest.mark.parametrize("method", ["pan_sear", "grill"])
def test_flip_often_gives_both_sides_the_same_heat(cut, doneness, method):
    for mm in range(10, 81):
        turns = [s for s in build_plan(cut, doneness, method, mm, "frequent").steps if s.key.startswith("turn_")]
        if turns:
            assert sum(s.duration for s in turns[::2]) == sum(s.duration for s in turns[1::2])
            assert f"every {turns[0].duration} seconds" in turns[0].instruction
