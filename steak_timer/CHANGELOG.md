# Changelog

## 1.1.0

New

- **Back** button: undo an accidental **Next step**, or give the last step another go.
- Alerts repeat until you tap **Got it**. Answering on one device quiets them all.
- Everyone with a login can see Steak Timer in the sidebar, not just administrators.
- New event for automations, `steak_timer_probe_check`, when the probe needs a look.

Fixed: the page

- It could stop following the timer after a failed settings change, so you'd never see the next flip.
- **Next step** tapped just as the timer moved on by itself skipped a step.
- **Start cooking** straight after moving the thickness slider used the old thickness.
- A failed change was left on the page as if it had worked.
- Pausing while waiting for the probe still said it was waiting.
- A slow connection to Google Fonts kept the page blank.
- Over `http`, where browsers won't let a page keep the screen on, it now says so.

Fixed: the probe

- A probe that dropped out or froze could leave the timer waiting forever, without a word.
- One wild reading could send a raw steak to the rest.
- One bad reply from Home Assistant, or a space in the probe's name, stopped probe readings until the app restarted.

Fixed: alerts and restarts

- A flip that came due during a restart was never announced, and a step could end without checking the probe.
- A mistyped notification name made spoken steps run one step behind, and a slow phone alert held up the speaker.
- Alerts are retried for a minute while Home Assistant restarts.

Fixed: cooking times

- Blue steaks over 40 mm got nearly twice the heat of a 40 mm one.
- Flip often now gives both sides the same number of turns, and says the interval it really uses.

## 1.0.0

- First release as a Home Assistant app with its own page in the sidebar.
- Cooking guide for 10 cuts, 6 donenesses and 4 methods (pan sear, BBQ/grill, reverse sear, sous vide).
- Step-by-step timer with sound, vibration and keep-awake on the page.
- Optional meat probe, phone notifications, spoken steps and Home Assistant events.
- Keeps going through restarts of the app or Home Assistant.
