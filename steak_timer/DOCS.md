# Steak Timer

A step-by-step steak timer and cooking guide with its own page in your Home Assistant sidebar.

After starting the app, turn on **Show in sidebar** on its Info tab, then open **Steak Timer** from the sidebar. It works in the Home Assistant phone app too.

## Cooking a steak

1. Pick the cut, thickness, doneness and method. For pan and BBQ cooks, also choose whether to flip once or often. The drawing shows how the inside will look, and the guide underneath lists every step, the prep, and how it should look and feel.
2. Get the pan or BBQ hot, then press **Start cooking** as the steak goes on.
3. The page counts down each step: rendering the fat, side 1, flip, butter baste, oven, rest. When it's time to act it shows a banner, beeps and vibrates, and it keeps your screen on while you cook.
   - **Next step** moves on now, for example if you've already flipped.
   - **Pause** and **Resume** hold the current step.
   - **Stop** needs a second tap, so you can't cancel a cook with one stray tap.

The timer runs inside the app, not in the page. You can close the page, open it on another device, or restart Home Assistant, and it carries on where it was.

Browsers block sound until you tap the page. If you open the page partway through a cook, tap **Tap for sound** once.

## Configuration

All options are optional.

| Option | What it does |
|---|---|
| Phone notifications | A notify action such as `notify.mobile_app_your_phone`. Each alert replaces the last one. On Android they use a "Steak Timer" channel, so you can give it its own sound; on iOS they're time-sensitive. |
| Meat probe | A temperature sensor in the steak, from any probe that shows up in Home Assistant (for example a Meater, Inkbird or ThermoPro). °C and °F both work. |
| Text-to-speech and Speaker | Set both to have each step read out, for example `tts.google_translate_en_com` on `media_player.kitchen`. |
| Temperature unit | `auto` follows your Home Assistant settings. |

## How the meat probe is used

- When the probe reaches the target, the timer moves on straight away. For pan and BBQ cooks, reaching the "off the heat" temperature at any point skips to the rest.
- If the time is up before the steak reaches the target, the timer waits for the probe and tells you why.
- The app ignores probe readings until it has seen the steak below the target during this cook. A leftover reading, or a probe still sitting in a hot pan, can't skip a raw steak to the rest. If the probe already reads hot, the page asks whether it's in the centre of the steak.

## Events for automations

Each alert also fires an event in Home Assistant. Every event includes `message` (ready to read aloud), `status`, `step`, `title`, `instruction`, `step_number`, `total_steps`, `duration`, `ends_at` and `probe_temperature`.

| Event | When |
|---|---|
| `steak_timer_step` | A step starts: steak in, flip, baste, into the oven, rest… |
| `steak_timer_probe_wait` | Time's up, but the probe is below the target |
| `steak_timer_finished` | The rest is over |
| `steak_timer_stopped` | You pressed Stop |

For example, to flash the kitchen light at every flip and rest:

```yaml
alias: "Steak Timer: flash the kitchen light"
triggers:
  - trigger: event
    event_type: steak_timer_step
conditions:
  - condition: template
    value_template: "{{ trigger.event.data.step not in ['side_1', 'oven', 'bath'] }}"
actions:
  - repeat:
      count: 2
      sequence:
        - action: light.toggle
          target:
            entity_id: light.kitchen
        - delay: 1
        - action: light.toggle
          target:
            entity_id: light.kitchen
        - delay: 1
```

## Timings

Times are a starting point; a probe or the touch test is the final word.

- **Pan and BBQ:** time per side for a 25 mm steak in a smoking-hot pan (blue 1 min, rare 2½, medium rare 3½, medium 4½, medium well 5½, well done 7), adjusted for thickness and cut. BBQ cooks run 10% longer, and flipping often makes the cook about 10% shorter. Steaks over 40 mm are seared, then finished in a 200 °C oven or on the cool side of the BBQ.
- **Reverse sear:** a 120 °C oven until the centre is 7 °C under your eating temperature, then a minute a side.
- **Sous vide:** the bath at your eating temperature for a minimum time based on thickness, then 45 seconds a side. Below 54 °C it warns you to keep the bath under 2½ hours.
- **Rest:** about half the cooking time (3–10 minutes) for pan and BBQ, because the centre keeps rising 1–5 °C.

## Good to know

- The page is only reachable through Home Assistant, so it's covered by your Home Assistant login. The app opens no ports.
- The page loads its two typefaces from Google Fonts. Without internet access it uses your device's own fonts instead.
- Your settings and any cook in progress are saved in the app's data folder, which is included in Home Assistant backups.
