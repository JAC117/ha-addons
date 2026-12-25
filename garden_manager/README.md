# Garden Manager

A Home Assistant app (formerly called an add-on) for planning and running a vegetable garden, with beds, pots and fruit trees. It opens in the Home Assistant sidebar and stores everything on your own machine.

- **Dashboard:** feeds that are due, zones that are watering, dry beds, hot days ahead, crops nearly ready to pick, what to plant this month, and one activity log.
- **Beds and pots:** a to-scale plan of each bed on a 10 cm grid, and of each pot on a 5 cm grid. Click to place a plant or drag to plant a row. To move a plant, drag it, or select it and choose **Move**. On a touch screen, hold it for a moment before you drag. Good and poor neighbours are marked as you go, and so is planting the same family in the same spot too soon. Click an empty spot to see which crops fit there. You can plant one that needs more room too.
- **Watering:** link beds to `switch`, `valve` or `script` entities, water for a set time, log hand watering, show when a rain sensor says to skip, and see which beds are dry from soil moisture sensors.
- **Feeding:** repeating schedules with dose rates and a dilution calculator.
- **Harvest:** what you've picked, added up for each crop, bed or pot, and season.
- **Reminders:** a daily message with what there is to do, and a warning on the evening before a hot day.
- **Planner:** sowing, transplanting and harvest months for 40 crops and 16 fruit trees in Perth, Western Australia. Edit them or add your own.

## Install

You need Home Assistant OS, because only it can run apps.

1. In Home Assistant, go to **Settings > Apps** and select **Install app**. On versions before 2026.2, go to **Settings > Add-ons** and open the add-on store.
2. Open the menu in the top right, select **Repositories** and add `https://github.com/JAC117/ha-addons`.
3. Open **Garden Manager** in the store and select **Install**. If you don't see it, refresh the page. The first build takes a few minutes.
4. Select **Start**, then turn on **Show in sidebar**.

Did you install Garden Manager earlier by copying its folder? Then [your garden won't come along by itself](#if-you-installed-it-by-copying-the-folder).

### First steps

1. On **Beds**, select **Add bed** or **Add pot** and enter its size. Choose a crop from the list, then click the plan to plant it. For something that is already growing, set **Date planted** first.
2. On **Watering**, select the link button beside a bed or pot to connect its valve, rain sensor or soil moisture sensor. It works without any of them.
3. On **Feeding**, select **Add schedule** for each product you use.
4. On the dashboard, select **Reminders** to choose what you want to be told, and when.

### Update

New versions show up under **Settings > System > Updates**. Open the one for Garden Manager, make sure that **Keep backup of the last version** is on, and select **Update**. Your garden is kept. [CHANGELOG.md](CHANGELOG.md) lists what changed.

You need that backup if you ever want to go back, because an older version can't open a garden that a newer one has used. **Update all** doesn't make one.

### If you installed it by copying the folder

To Home Assistant, the copied folder and this repository are two separate apps, each with a garden of its own. If you install Garden Manager from the repository, it starts with an empty garden, and there is no built-in way to move yours across.

To keep your garden, stay with the copied version for now and update it like this:

1. Make a backup in Home Assistant.
2. Copy the new `garden_manager` folder from this repository over the old one:
   - Samba: in the `local_apps` share. Older versions call it `addons`.
   - SSH: in `/addons`. If there is no such folder, look for `/local_apps`.
3. In the app store, choose **Check for updates** from the menu. Then open **Garden Manager** under **Local apps** and select **Update**.

### If dropdown lists look odd on Android

Update **Android System WebView** in the Play Store. Garden Manager draws its own lists from version 135 on, which is from April 2025. With older versions, Android draws them.

## Options

Set these in the app's **Configuration** tab, then restart it.

| Option | Default | What it does |
| --- | --- | --- |
| `climate_zone` | `au_wa_perth` | Which crop calendar to load. Perth is the only one supplied. |
| `notification_service` | empty | Where reminders go, for example `notify.mobile_app_phone`. Without it, nothing can be sent. |
| `default_unit` | `metric` | `metric` or `imperial`. Changes display and entry only. The grid stays at 10 cm. |

Everything else is set in Garden Manager itself.

## Reminders and heat warnings

Select **Reminders** on the dashboard to set them up. Both are off to begin with. To get messages you also need `notification_service`.

- **Every day**, at the time you choose, you get the feeds that are due, crops that have become ready and beds with dry soil. A crop is mentioned once, on the first reminder after it becomes ready. On days with nothing to do you get no message.
- **Before a hot day** you get a warning on the evening before, with the plants to look after first: crops that like shade, and anything planted in the past three weeks. You choose how hot counts as hot. The forecast comes from a weather service that you have set up in Home Assistant. Hot days in the next three days also show on the dashboard.
- If Home Assistant is down at that moment, Garden Manager keeps trying for up to three hours. If a reminder can't be sent, the dashboard says why.

**Send what's due now** on the Feeding page sends the daily message at once, with every crop that is ready.

## How watering works

- **Water now** on a switch or valve always has a time limit, up to 180 minutes. The end time is saved before the water is turned on, so Garden Manager still turns it off after a crash or restart.
- A run only counts as finished once the device reports that it's off. Until then Garden Manager keeps trying: every 5 seconds for the first minute, then once a minute. If the device is offline or doesn't confirm, the Watering page says so. A device that never reports its state is told to turn off for two minutes, and the log notes that it didn't confirm.
- Stopping, updating or backing up the app turns off any water it turned on. If a device can't be reached at that moment, Garden Manager tries again when it next starts.
- A script runs for as long as it was written to, and turns its own water off. There is no **Turn off** button for scripts, because stopping one halfway could leave its tap open.
- **Nothing can turn off a device that is offline, or while the whole machine is off.** For real protection against flooding, also set a maximum run time on the valve or controller itself.
- Link the device's own entity where you can. A template or group that still says "off" while the device behind it is offline hides the problem from Garden Manager.
- The rain sensor is for information. It doesn't stop your own automations.
- Soil moisture sensors are for information too. They mark dry beds, but never start the water. Sensors differ a lot, so set the limit for each bed: about half of what the sensor reads the day after a thorough watering is a good start.
- Irrigation that Home Assistant runs by itself is copied into the activity log every 5 minutes. The first sync goes back 7 days.

## Crop rotation and suggestions

- Plants that grew in a bed for two weeks or more are listed on its page once you remove them. Add what grew there earlier with **Add an earlier crop**.
- When you choose a crop, the places where the same family grew recently are shaded, and planting there gives a warning. It never stops you. The usual advice is to wait three years or more. You can change that on the bed page.
- Suggestions for an empty spot are crops to sow or plant this month. Good neighbours come first. Crops with a poor neighbour, too little sun or the same family before them come next, with the reason.
- Crops that need more room than there is are listed under **Not enough room**. You can plant them all the same. Only the exact spot of another plant is taken.

## Pots and fruit trees

- Each crop has the narrowest pot in which it does well, for example 40 cm for a tomato. In a smaller pot you can still plant it, but you get a warning. You can change the size with **Edit crop**.
- To repot, select **Edit pot** and enter the new size. What stood in the middle stays in the middle. Moving a plant to another pot or bed isn't possible.
- Fruit trees are at the end of the crop list. Set **Date planted** to when the tree went in, so that the app knows when it is old enough to bear. The number of years is for a young, grafted tree.
- A tree is ready to pick in the same months every year. Logging a harvest never removes it. If a tree of yours is earlier or later, change its harvest months with **Edit crop**.
- Vegetables and herbs can grow beside a young tree. As the tree grows, they need to stand further away.

## Data and access

- The database is `/data/garden.db`. Home Assistant backups include it, and the app stops for a few seconds while one is made.
- The page can only be reached through Home Assistant, which handles sign-in. By default only administrators see it in the sidebar.
- No outside services are used. The page loads no fonts, scripts or styles from the internet.

## About the crop data

The months in `app/crops_au_wa.json` were compiled from published Perth planting calendars, which don't always agree, and from general growing guides. For fruit trees the variety matters even more: a Navel orange ripens months before a Valencia. Treat them as a starting point and adjust them to your garden. Companion planting is mostly tradition rather than settled science.

`days_to_maturity` counts from sowing seed. For seedlings, Garden Manager takes off the crop's usual seedling age when it estimates a harvest.

## Run it on a desktop

You need Python 3.12 or newer.

```bash
cd garden_manager
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8099
```

Open <http://127.0.0.1:8099>. Without a `SUPERVISOR_TOKEN` it runs in demo mode with made-up devices and saves to `./garden.db`. API documentation is at `/api/docs`.

| Variable | Purpose |
| --- | --- |
| `GARDEN_DB_PATH` | Use a different database file. |
| `GARDEN_OPTIONS_PATH` | Read options from a different JSON file. |
| `SUPERVISOR_TOKEN` and `HA_API_URL` | Connect to a real Home Assistant with a long-lived access token, for example `HA_API_URL=http://homeassistant.local:8123/api`. |

To run the tests, from the top folder of this repository:

```bash
pip install -r garden_manager/requirements.txt pytest
pytest garden_manager/tests
```

When you change the app, raise the version in `config.yaml` and `app/main.py`, and describe it in `CHANGELOG.md`. Home Assistant only offers an update when the version goes up. A test checks that all three agree.
