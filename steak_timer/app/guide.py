"""Steak cooking guide and timing model for Steak Timer.

This module has no Home Assistant imports so it can be unit tested on its own.

Timing model (a solid starting point; a probe thermometer is always the final word):

* Pan / grill: seconds per side for a 25 mm steak in a smoking-hot pan, scaled
  by (thickness / 25 mm) ** 1.3, a per-cut factor and a heat factor (grill 1.1).
  Steaks over 40 mm get a hard sear, then an oven finish (pan) or indirect heat
  (grill), so the crust doesn't burn before the centre is done. Thick steaks that
  barely need the finish (blue) skip it.
* Reverse sear: 120 °C oven until the centre is ~7 °C under the eating
  temperature, then about a minute a side in a smoking-hot pan.
* Sous vide: bath at the eating temperature; minimum time ~0.1 x mm² minutes.
* Carry-over: a steak keeps rising 1-5 °C while it rests (more when thicker),
  so it comes off the heat below the temperature you eat it at.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

MIN_THICKNESS_MM = 10
MAX_THICKNESS_MM = 80
THICK_FINISH_MM = 40  # above this, pan/grill switch to sear + oven/indirect finish
THICK_SEAR_S = 150  # sear per side before that finish
MIN_FINISH_S = 60  # a finish shorter than this isn't worth it: do it all on direct heat
OVEN_FINISH_C = 200
REVERSE_SEAR_OVEN_C = 120
SOUS_VIDE_SAFE_C = 54.5  # below this, keep total bath time short

PHASE_COOK = "cook"
PHASE_REST = "rest"

MINCE_SAFE_C = 71


def safety_note(fahrenheit: bool = False) -> str:
    """Short food-safety note."""
    return (
        "Whole-muscle steak can be eaten pink because bacteria sit on the surface, "
        "and searing kills them. Mince, burgers and needle-tenderised, rolled or "
        f"injected meat need to reach {fmt_temp(MINCE_SAFE_C, fahrenheit)} in the centre."
    )


# --------------------------------------------------------------------------- #
# Formatting helpers
# --------------------------------------------------------------------------- #
def fmt_temp(celsius: float, fahrenheit: bool = False) -> str:
    """Format an absolute temperature."""
    if fahrenheit:
        return f"{round(celsius * 9 / 5 + 32)}\u00a0°F"
    return f"{round(celsius)}\u00a0°C"


def fmt_temp_delta(celsius: float, fahrenheit: bool = False) -> str:
    """Format a temperature difference."""
    if fahrenheit:
        return f"{round(celsius * 9 / 5)}\u00a0°F"
    return f"{round(celsius)}\u00a0°C"


def fmt_clock(seconds: float | None) -> str:
    """Format seconds as m:ss (or h:mm:ss). Rounds up so 0:00 means really done."""
    if seconds is None:
        return "—"
    total = max(0, math.ceil(seconds - 1e-6))
    hours, rem = divmod(total, 3600)
    minutes, secs = divmod(rem, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes}:{secs:02d}"


def fmt_human(seconds: float) -> str:
    """Format seconds for reading aloud: '45 s', '3 min 30 s', '1 h 20 min'."""
    nb = "\u00a0"  # keep numbers and units together when text wraps
    total = int(round(seconds))
    if total < 60:
        return f"{total}{nb}s"
    hours, rem = divmod(total, 3600)
    minutes, secs = divmod(rem, 60)
    if hours:
        return f"{hours}{nb}h {minutes}{nb}min" if minutes else f"{hours}{nb}h"
    return f"{minutes}{nb}min {secs}{nb}s" if secs else f"{minutes}{nb}min"


def _r5(seconds: float) -> int:
    """Round to the nearest 5 seconds (minimum 5)."""
    return max(5, int(5 * round(seconds / 5)))


# --------------------------------------------------------------------------- #
# Reference data
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class Doneness:
    """A doneness level."""

    key: str
    label: str
    final_c: float  # temperature to eat at, after resting
    pan_side_s: int  # seconds per side: 25 mm steak, smoking-hot pan, flipped once
    oven_factor: float  # reverse-sear oven time relative to medium rare
    look: str
    touch: str


DONENESS: dict[str, Doneness] = {
    d.key: d
    for d in (
        Doneness(
            "blue", "Blue", 49, 60, 0.70,
            "Seared crust, cool purple-red centre",
            "Very soft, like the base of your thumb with your hand relaxed",
        ),
        Doneness(
            "rare", "Rare", 52, 150, 0.85,
            "Cool, bright red centre",
            "Soft and spongy: thumb touching index finger",
        ),
        Doneness(
            "medium_rare", "Medium rare", 56, 210, 1.0,
            "Warm red-pink centre",
            "Gentle give: thumb touching middle finger",
        ),
        Doneness(
            "medium", "Medium", 61, 270, 1.15,
            "Warm pink centre",
            "Springy: thumb touching ring finger",
        ),
        Doneness(
            "medium_well", "Medium well", 66, 330, 1.30,
            "Just a hint of pink",
            "Firm: thumb touching little finger",
        ),
        Doneness(
            "well_done", "Well done", 71, 420, 1.50,
            "Brown-grey throughout, no pink",
            "Very firm",
        ),
    )
}
DONENESS_ORDER = list(DONENESS)


@dataclass(frozen=True)
class Cut:
    """A cut of beef."""

    key: str
    label: str
    aka: str
    time_factor: float
    fat_edge: bool
    bone_in: bool
    max_doneness: str | None
    typical_mm: tuple[int, int]
    notes: str


CUTS: dict[str, Cut] = {
    c.key: c
    for c in (
        Cut(
            "scotch_fillet", "Scotch fillet", "ribeye", 1.0, False, False, None, (25, 40),
            "Well marbled and forgiving. Medium rare to medium melts the marbling best.",
        ),
        Cut(
            "porterhouse", "Porterhouse / sirloin", "New York strip", 1.0, True, False, None, (25, 35),
            "Firm and beefy with a fat edge. Render the fat first so it turns crisp, not chewy.",
        ),
        Cut(
            "eye_fillet", "Eye fillet", "tenderloin, filet mignon", 1.05, False, False, "medium", (35, 50),
            "The most tender and the leanest cut. It's usually thick, so reverse sear suits it well.",
        ),
        Cut(
            "rump", "Rump", "top sirloin", 1.0, True, False, None, (20, 30),
            "Big flavour and a little chewier. Slice it thinly across the grain.",
        ),
        Cut(
            "t_bone", "T-bone", "porterhouse (US)", 1.1, True, True, None, (30, 40),
            "Two steaks in one: the small fillet side cooks faster, so keep it towards the cooler part of the pan or grill.",
        ),
        Cut(
            "tomahawk", "Tomahawk", "bone-in ribeye", 1.15, True, True, None, (45, 70),
            "Very thick and bone-in. Reverse sear or a two-zone BBQ gives the most even result.",
        ),
        Cut(
            "picanha", "Rump cap / picanha", "coulotte", 1.0, True, False, None, (25, 40),
            "Keep the fat cap on and render it well. Slice across the grain.",
        ),
        Cut(
            "flank", "Flank", "bavette", 0.9, False, False, "medium", (15, 25),
            "Lean and coarse-grained. Cook it hot and fast, then slice thinly against the grain.",
        ),
        Cut(
            "skirt", "Skirt", "outside skirt", 0.85, False, False, "medium", (10, 20),
            "Thin and loose-grained. Use the fiercest heat you have, then slice against the grain.",
        ),
        Cut(
            "hanger", "Hanger", "onglet", 0.95, False, False, "medium", (20, 35),
            "Rich and tender when kept pink. Cut out the tough central sinew before or after cooking.",
        ),
    )
}


@dataclass(frozen=True)
class Method:
    """A cooking method."""

    key: str
    label: str
    notes: str


METHODS: dict[str, Method] = {
    m.key: m
    for m in (
        Method(
            "pan_sear", "Pan sear",
            "A heavy cast-iron or carbon-steel pan gives the best crust. Get it smoking hot before the steak goes in.",
        ),
        Method(
            "grill", "BBQ / grill",
            "Hot, clean, oiled grates. Lid up for thin steaks; thick ones finish on the cooler side with the lid down.",
        ),
        Method(
            "reverse_sear", "Reverse sear",
            "Gentle oven first, hard sear last: pink from edge to edge with almost no grey band. Best for steaks 30 mm and thicker.",
        ),
        Method(
            "sous_vide", "Sous vide + sear",
            "A water bath at exactly the temperature you want to eat it at, then a fast sear for the crust. Very forgiving on timing.",
        ),
    )
}

FLIP_STYLES: dict[str, str] = {"once": "Flip once", "frequent": "Flip often"}


# --------------------------------------------------------------------------- #
# Plan
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class Step:
    """One timed step of a cook."""

    key: str
    title: str
    instruction: str
    alert: str  # short message announced when the step starts
    duration: int  # seconds
    phase: str = PHASE_COOK
    probe_target_c: float | None = None  # step ends early when the probe reaches this

    def as_dict(self) -> dict[str, Any]:
        """Return a JSON-friendly summary."""
        return {
            "key": self.key,
            "title": self.title,
            "time": fmt_clock(self.duration),
            "seconds": self.duration,
            "phase": self.phase,
            "instruction": self.instruction,
        }


@dataclass(frozen=True)
class Plan:
    """A complete cook: steps plus the guide that goes with them."""

    cut: Cut
    doneness: Doneness
    method: Method
    thickness_mm: int
    flip_style: str
    fahrenheit: bool
    pull_c: float
    pull_label: str
    carryover_c: float
    steps: tuple[Step, ...]
    start_hint: str
    prep: tuple[str, ...]
    tips: tuple[str, ...]
    warnings: tuple[str, ...]
    # Pan/grill only: once the probe reads this during any cooking step, go straight to the rest.
    probe_done_c: float | None = None

    @property
    def final_c(self) -> float:
        """Temperature to eat at."""
        return self.doneness.final_c

    @property
    def total_seconds(self) -> int:
        """All steps, rest included."""
        return sum(s.duration for s in self.steps)

    @property
    def cook_seconds(self) -> int:
        """Time on the heat."""
        return sum(s.duration for s in self.steps if s.phase == PHASE_COOK)

    @property
    def rest_seconds(self) -> int:
        """Resting time."""
        return sum(s.duration for s in self.steps if s.phase == PHASE_REST)

    def temp(self, celsius: float) -> str:
        """Format a temperature in the plan's unit."""
        return fmt_temp(celsius, self.fahrenheit)

    def summary(self) -> str:
        """One-line summary (fits a 255-character sensor state)."""
        return (
            f"{self.doneness.label} {self.cut.label.lower()}, {self.thickness_mm} mm · "
            f"{self.method.label} · {fmt_human(self.total_seconds)} · eat at {self.temp(self.final_c)}"
        )[:255]

    def markdown(self) -> str:
        """The full cooking guide as Markdown (for a Markdown card)."""
        t = self.temp
        lines = [
            f"### 🥩 {self.cut.label}, {self.thickness_mm} mm: {self.doneness.label.lower()}",
            f"**{self.method.label}**"
            + (f" · {FLIP_STYLES[self.flip_style].lower()}" if self.method.key in ("pan_sear", "grill") else "")
            + f" · about **{fmt_human(self.total_seconds)}** "
            f"({fmt_human(self.cook_seconds)} cooking + {fmt_human(self.rest_seconds)} "
            f"{'to serve' if self.method.key == 'sous_vide' else 'rest'})",
            "",
            "| | |",
            "|---|---|",
            f"| Eat at | **{t(self.final_c)}** |",
            f"| {self.pull_label} | **{t(self.pull_c)}** |",
            f"| Looks like | {self.doneness.look} |",
            f"| Touch test | {self.doneness.touch} |",
            "",
        ]
        if self.warnings:
            lines += [f"> ⚠️ {w}" for w in self.warnings] + [""]
        lines += ["**Before you start**", *[f"- {p}" for p in self.prep], ""]
        lines += ["**Steps**"]
        lines += [
            f"{i}. **{s.title}** · {fmt_clock(s.duration)}: {s.instruction}"
            for i, s in enumerate(self.steps, 1)
        ]
        lines += [
            "",
            f"**About {self.cut.label.lower()}** ({self.cut.aka})",
            self.cut.notes,
            "",
            "**Tips**",
            *[f"- {tip}" for tip in self.tips],
            "",
            f"_{safety_note(self.fahrenheit)}_",
        ]
        return "\n".join(lines)

    def as_attributes(self) -> dict[str, Any]:
        """Everything a dashboard might want, as sensor attributes."""
        return {
            "cut": self.cut.label,
            "also_called": self.cut.aka,
            "doneness": self.doneness.label,
            "method": self.method.label,
            "thickness_mm": self.thickness_mm,
            "flip_style": FLIP_STYLES[self.flip_style],
            "final_temperature": self.temp(self.final_c),
            "pull_temperature": self.temp(self.pull_c),
            "pull_label": self.pull_label,
            "carryover": fmt_temp_delta(self.carryover_c, self.fahrenheit),
            "total_time": fmt_human(self.total_seconds),
            "cook_time": fmt_human(self.cook_seconds),
            "rest_time": fmt_human(self.rest_seconds),
            "look": self.doneness.look,
            "touch_test": self.doneness.touch,
            "cut_notes": self.cut.notes,
            "method_notes": self.method.notes,
            "start_hint": self.start_hint,
            "prep": list(self.prep),
            "steps": [s.as_dict() for s in self.steps],
            "tips": list(self.tips),
            "warnings": list(self.warnings),
            "safety": safety_note(self.fahrenheit),
            "markdown": self.markdown(),
        }


def carryover_c(thickness_mm: float) -> int:
    """How far the centre keeps rising while resting after pan/grill cooking."""
    if thickness_mm <= 15:
        return 1
    if thickness_mm <= 25:
        return 2
    if thickness_mm <= 35:
        return 3
    if thickness_mm <= 50:
        return 4
    return 5


def side_seconds(cut: Cut, doneness: Doneness, thickness_mm: float, heat_factor: float = 1.0) -> float:
    """Seconds per side for a steak flipped once over direct high heat."""
    return max(
        30.0,
        doneness.pan_side_s * (thickness_mm / 25) ** 1.3 * cut.time_factor * heat_factor,
    )


def _rest_step(seconds: int, final: str) -> Step:
    return Step(
        "rest",
        "Rest",
        f"Off the heat onto a board or rack. Rest {fmt_human(seconds)}; it will rise to about {final}.",
        f"Off the heat! Rest for {fmt_human(seconds)}.",
        seconds,
        PHASE_REST,
    )


# --------------------------------------------------------------------------- #
# Method builders
# --------------------------------------------------------------------------- #
def _direct_heat(cut: Cut, don: Doneness, mm: int, method: str, flip_style: str, f: bool) -> dict[str, Any]:
    """Pan sear or BBQ/grill."""
    grill = method == "grill"
    t = lambda c: fmt_temp(c, f)  # noqa: E731
    side = side_seconds(cut, don, mm, 1.1 if grill else 1.0)
    carry = carryover_c(mm)
    pull = don.final_c - carry
    where = "on the grill" if grill else "in the pan"
    steps: list[Step] = []
    prep: list[str] = []
    warnings: list[str] = []

    lead = "Steak in!"
    if cut.fat_edge:
        steps.append(
            Step(
                "fat_edge",
                "Render the fat edge",
                "Stand the steak on its fat edge with tongs until the fat is golden and rendering.",
                "Steak in, fat edge first. Hold it on its edge with tongs.",
                60,
            )
        )
        lead = "Lay it flat."

    finish = (2 * side - 2 * THICK_SEAR_S) * 0.8
    if mm > 50:
        warnings.append("This is a very thick steak. Reverse sear or sous vide will cook it more evenly.")
    if mm > THICK_FINISH_MM and finish >= MIN_FINISH_S:
        sear = THICK_SEAR_S
        steps += [
            Step("sear_1", "Sear side 1", f"Hard sear {where}. Don't move it.",
                 f"{lead} Sear side 1 for {fmt_human(sear)}.", sear),
            Step("sear_2", "Sear side 2", "Flip and sear the second side.",
                 f"Flip! Sear side 2 for {fmt_human(sear)}.", sear),
        ]
        if grill:
            half = _r5(finish / 2)
            steps += [
                Step("indirect_1", "Indirect heat", "Move it to the cool side of the BBQ and close the lid.",
                     f"Move it to the cool side, lid down, for {fmt_human(half)}.", half),
                Step("indirect_2", "Indirect heat, flipped", "Flip, lid down again.",
                     f"Flip, lid down. About {fmt_human(half)} to go; off at {t(pull)}.",
                     half, probe_target_c=pull),
            ]
            prep.append("Set up two zones: one side of the BBQ on high, the other side off.")
        else:
            fin = _r5(finish)
            steps.append(
                Step("oven", "Oven finish",
                     f"Into a {t(OVEN_FINISH_C)} oven, in the pan if it's oven-safe or on a tray.",
                     f"Into the oven for about {fmt_human(fin)}. Off at {t(pull)}.",
                     fin, probe_target_c=pull)
            )
            prep.append(f"Preheat the oven to {t(OVEN_FINISH_C)}.")
        if flip_style == "frequent":
            warnings.append(
                "Flip often doesn't apply to steaks this thick: they're seared, then finished "
                + ("with indirect heat." if grill else "in the oven.")
            )
    elif flip_style == "frequent":
        total = 2 * side * 0.9  # frequent flipping cooks a little faster and more evenly
        interval = 30 if total < 240 else 60
        n = 2 * max(1, round(total / interval / 2))  # an even number, so both sides get the same heat
        each = _r5(total / n)
        for i in range(n):
            last = i == n - 1
            if i == 0:
                alert = f"{lead} Turn it every {each} seconds."
                instruction = f"Lay the steak {where}. You'll turn it every {each} seconds for an even cook."
            elif last:
                alert = f"Last turn! Off the heat at {t(pull)}."
                instruction = "Final turn."
            else:
                alert = f"Flip! ({i + 1} of {n})"
                instruction = "Flip it over."
            steps.append(
                Step(f"turn_{i + 1}", f"Turn {i + 1} of {n}", instruction, alert, each,
                     probe_target_c=pull if last else None)
            )
    else:
        s = _r5(side)
        if grill and s >= 90:
            a = _r5(s / 2)
            b = max(5, s - a)
            steps += [
                Step("side_1", "Side 1", "Lay the steak at 45° to the bars and leave it alone.",
                     f"{lead} Side 1. Rotate in {fmt_human(a)}.", a),
                Step("rotate_1", "Rotate 90°", "Same side down, turned a quarter for crosshatch marks.",
                     f"Rotate 90° for crosshatch marks, {fmt_human(b)}.", b),
                Step("side_2", "Side 2", "Flip, again at 45° to the bars.",
                     f"Flip! Side 2. Rotate in {fmt_human(a)}.", a),
                Step("rotate_2", "Rotate 90°", "Quarter turn for crosshatch marks.",
                     f"Rotate 90°, {fmt_human(b)} left. Off at {t(pull)}.", b, probe_target_c=pull),
            ]
        elif not grill and s >= 150:
            steps += [
                Step("side_1", "Side 1", "Lay the steak in the pan, away from you, and leave it alone to build a crust.",
                     f"{lead} Side 1 for {fmt_human(s)}.", s),
                Step("side_2", "Side 2", "Flip and leave it alone.",
                     f"Flip! Side 2 for {fmt_human(s)}; butter goes in for the last minute.", s - 60),
                Step("baste", "Butter baste",
                     "Add a knob of butter, crushed garlic and thyme. Tilt the pan and spoon the foaming butter over the steak.",
                     f"Butter, garlic and thyme in. Baste for the last minute; off at {t(pull)}.",
                     60, probe_target_c=pull),
            ]
        else:
            steps += [
                Step("side_1", "Side 1", f"Lay the steak {where} and leave it alone to build a crust.",
                     f"{lead} Side 1 for {fmt_human(s)}.", s),
                Step("side_2", "Side 2", "Flip and leave it alone.",
                     f"Flip! Side 2 for {fmt_human(s)}. Off at {t(pull)}.", s, probe_target_c=pull),
            ]

    cook = sum(st.duration for st in steps)
    rest = int(min(600, max(180, 30 * round(cook * 0.5 / 30))))
    steps.append(_rest_step(rest, t(don.final_c)))

    if grill:
        prep.insert(0, "Heat the BBQ on high for 10–15 minutes, then clean and oil the grates.")
        hint = "Get the BBQ hot, then press Start as the steak goes on."
    else:
        prep.insert(0, "Heat a heavy pan on high until a thin film of high-smoke-point oil just starts to smoke.")
        hint = "Get the pan smoking hot, then press Start as the steak goes in."

    return {
        "steps": steps,
        "pull": pull,
        "pull_label": "Off the heat at",
        "carry": carry,
        "hint": hint,
        "prep": prep,
        "warnings": warnings,
        "tips": [f"A probe beats any timer: take it off the heat at {t(pull)}."],
    }


def _reverse_sear(cut: Cut, don: Doneness, mm: int, f: bool) -> dict[str, Any]:
    t = lambda c: fmt_temp(c, f)  # noqa: E731
    oven_target = don.final_c - 7
    minutes = 30 * (mm / 40) ** 1.6 * don.oven_factor * cut.time_factor
    oven = max(600, 60 * math.ceil(minutes))
    steps = [
        Step("oven", "Low oven",
             f"Steak on a rack over a tray in a {t(REVERSE_SEAR_OVEN_C)} oven until the centre reads {t(oven_target)}.",
             f"Steak in the oven for about {fmt_human(oven)}, until the centre hits {t(oven_target)}.",
             oven, probe_target_c=oven_target),
        Step("heat_pan", "Heat the pan",
             "Out of the oven. Get a heavy pan (or the BBQ) smoking hot while the steak waits.",
             "Out of the oven! Get the pan smoking hot.", 180),
    ]
    lead = "Steak in!"
    if cut.fat_edge:
        steps.append(Step("fat_edge", "Sear the fat edge", "Hold it on its fat edge with tongs until golden.",
                          "Steak in, fat edge first.", 45))
        lead = "Lay it flat."
    steps += [
        Step("sear_1", "Sear side 1", "Hard sear. Don't move it.", f"{lead} Sear side 1 for 1 minute.", 60),
        Step("sear_2", "Sear side 2", "Flip and sear. Add butter, garlic and thyme now if you like.",
             "Flip! Side 2 for 1 minute.", 60),
        Step("rest", "Rest", f"A short rest is all it needs. It should be about {t(don.final_c)}.",
             "Off the heat! Rest for 2 minutes.", 120, PHASE_REST),
    ]
    warnings = []
    if mm < 30:
        warnings.append(
            "Reverse sear suits steaks 30 mm and thicker. A thinner steak can overcook during the sear; try Pan sear."
        )
    return {
        "steps": steps,
        "pull": oven_target,
        "pull_label": "Out of the oven at",
        "carry": don.final_c - oven_target,
        "hint": f"Preheat the oven to {t(REVERSE_SEAR_OVEN_C)}, then press Start as the steak goes in.",
        "prep": [f"Preheat the oven to {t(REVERSE_SEAR_OVEN_C)} and set a rack over a tray."],
        "warnings": warnings,
        "tips": [f"A probe makes this foolproof: the oven step ends when the centre reaches {t(oven_target)}."],
    }


def _sous_vide(cut: Cut, don: Doneness, mm: int, f: bool) -> dict[str, Any]:
    t = lambda c: fmt_temp(c, f)  # noqa: E731
    minutes = max(45.0, 0.1 * mm * mm * (1.1 if cut.bone_in else 1.0))
    bath = 300 * math.ceil(minutes * 60 / 300)
    low_temp = don.final_c < SOUS_VIDE_SAFE_C
    extra = (
        "At this temperature, keep the total time under 2½ hours."
        if low_temp
        else "Another hour or two won't overcook it, though the texture slowly softens."
    )
    steps = [
        Step("bath", "Water bath", f"Seasoned, sealed steak into the {t(don.final_c)} bath. This is the minimum time. {extra}",
             f"Bag in! At least {fmt_human(bath)} in the {t(don.final_c)} bath.", bath),
        Step("dry", "Dry and heat the pan", "Out of the bag. Pat it very dry while a pan gets smoking hot.",
             "Bath done! Pat it dry and get the pan smoking hot.", 120),
    ]
    lead = "Steak in!"
    if cut.fat_edge:
        steps.append(Step("fat_edge", "Sear the fat edge", "Hold it on its fat edge with tongs until golden.",
                          "Steak in, fat edge first.", 30))
        lead = "Lay it flat."
    steps += [
        Step("sear_1", "Sear side 1", "Hard and fast, just for the crust.", f"{lead} Sear side 1 for 45 seconds.", 45),
        Step("sear_2", "Sear side 2", "Flip and sear.", "Flip! 45 seconds.", 45),
        Step("rest", "Serve", "No real rest needed. Slice and serve.", "Done! Slice and serve.", 60, PHASE_REST),
    ]
    warnings = []
    if low_temp and bath > 150 * 60:
        warnings.append(
            f"This steak needs {fmt_human(bath)}, but below about {t(SOUS_VIDE_SAFE_C)} the bath time should stay "
            "under 2½ hours for food safety. Cook it medium rare, or use a thinner steak."
        )
    return {
        "steps": steps,
        "pull": float(don.final_c),
        "pull_label": "Water bath at",
        "carry": 0,
        "hint": f"Heat the bath to {t(don.final_c)}, then press Start as the bag goes in.",
        "prep": [f"Set the water bath to {t(don.final_c)}.", "Season the steak and vacuum-seal it (or use a zip bag and the water-displacement method)."],
        "warnings": warnings,
        "tips": ["Ice-chill the bag for a few minutes before searing if you want an even thicker crust without overcooking."],
    }


def build_plan(
    cut: str = "scotch_fillet",
    doneness: str = "medium_rare",
    method: str = "pan_sear",
    thickness_mm: float = 30,
    flip_style: str = "once",
    fahrenheit: bool = False,
) -> Plan:
    """Build a step-by-step cooking plan and guide."""
    try:
        c = CUTS[cut]
        d = DONENESS[doneness]
        m = METHODS[method]
    except KeyError as err:
        raise ValueError(f"Unknown option {err}") from None
    if flip_style not in FLIP_STYLES:
        raise ValueError(f"Unknown flip style {flip_style!r}")
    mm = int(min(MAX_THICKNESS_MM, max(MIN_THICKNESS_MM, round(thickness_mm))))

    if method in ("pan_sear", "grill"):
        r = _direct_heat(c, d, mm, method, flip_style, fahrenheit)
    elif method == "reverse_sear":
        r = _reverse_sear(c, d, mm, fahrenheit)
    else:
        r = _sous_vide(c, d, mm, fahrenheit)

    prep = list(r["prep"])
    if method != "sous_vide":
        prep.insert(0, "Take the steak out of the fridge 30–40 minutes before cooking.")
        prep.insert(1, "Pat it dry and salt it well, either just before cooking or at least 40 minutes ahead.")

    warnings = list(r["warnings"])
    if c.max_doneness and DONENESS_ORDER.index(d.key) > DONENESS_ORDER.index(c.max_doneness):
        warnings.insert(
            0,
            f"{c.label} is best at {DONENESS[c.max_doneness].label.lower()} or less; beyond that it turns tough and dry.",
        )
    lo, hi = c.typical_mm
    tips = list(r["tips"]) + [
        f"{c.label} is usually cut {lo}–{hi} mm thick. Measure at the thickest point.",
        "Slice across the grain.",
    ]

    return Plan(
        cut=c,
        doneness=d,
        method=m,
        thickness_mm=mm,
        flip_style=flip_style,
        fahrenheit=fahrenheit,
        pull_c=float(r["pull"]),
        pull_label=r["pull_label"],
        carryover_c=float(r["carry"]),
        steps=tuple(r["steps"]),
        start_hint=r["hint"],
        prep=tuple(prep),
        tips=tuple(tips),
        warnings=tuple(warnings),
        probe_done_c=float(r["pull"]) if method in ("pan_sear", "grill") else None,
    )
