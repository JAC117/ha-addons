# Changelog

## 1.3.0

This version upgrades the database, so make a backup when you update. An older version can't open it afterwards.

New

- **Pots.** Select **Add pot** on the Beds page for a round pot, or for a square pot or planter. Spots in a pot are 5 cm apart and counted from the middle. If you change the size of a pot, its plants keep their place around the middle.
- **Pot sizes.** Every supplied crop has the narrowest pot in which it does well. A pot that is too small gives a warning, but never stops you.
- **Fruit trees.** Lemon, lime, orange, mandarin, grapefruit, fig, mulberry, apple, peach, nectarine, plum, apricot, avocado, mango, olive and pomegranate, with planting and harvest months for Perth. A tree stays after a harvest and is ready again every year, once it is old enough to bear.
- You can add your own trees too: choose **Fruit tree** as the type of a crop.
- The Planner can show fruit trees only.

Changed

- Vegetables and herbs can stand beside a young tree without a warning. The room that a tree needs from them grows as it does.

## 1.2.0

- Plants can be moved on a touch screen. Select a plant, choose **Move**, then tap its new spot. Or hold the plant for a moment and drag it. Before, only a mouse or a keyboard could move plants.
- A message after each move lets you undo it.
- Where plants overlap, you now select the one whose middle is closest to your finger or pointer. Before, it was the one that was drawn last.
- The plan no longer shifts while you aim at a spot.

## 1.1.2

- You can plant a crop in a spot that is too small for it. When you select an empty spot, such crops are now listed under **Not enough room**, with the distance they need. Before, they were left out, and you had to choose the crop first.
- Dropdown lists now follow the theme of the page. Before, Android drew its own: dark on a light page, and with broken lines on large screens.
- On wide screens, the list of crops to plant has several columns, so you see more of it at once.
- The lists of devices and sensors are no longer squeezed into small windows.
- On a touch screen, planting in exactly the same spot as another plant now tells you that it is taken. Before, nothing happened.

## 1.1.1

- Pages no longer slide sideways. On tablets and in narrow windows the tabs at the top were wider than the screen, and on phones a long device name could do the same.
- The family list and the search box on the Planner keep working when the screen changes height, for example because a keyboard opens or closes. Before, your choice could be ignored and the cursor could jump.
- When you add or edit a crop, its plant family is a list with every family in it. Before, it often showed only the current one.
- An iPhone no longer zooms in when you tap a field.

## 1.1.0

New

- **Daily reminders.** Feeds that are due, crops that have become ready and dry beds, at the time you choose. Set them up with **Reminders** on the dashboard.
- **Heat warnings.** A message on the evening before a hot day, with the plants to look after first. Hot days also show on the dashboard. This needs a weather service in Home Assistant.
- **Crop rotation.** Each bed lists what grew there before, and warns when the same plant family would return to the same spot within three years. You can change the period and add earlier crops by hand.
- **Crop suggestions.** Click an empty spot in a bed to see what fits there this month, best choices first.
- **Soil moisture.** Link a sensor to a bed to see when it is dry.
- **Harvest totals.** A new page adds up what you've picked for each crop, bed and season. You can log a harvest there too, and give it an earlier date.

Changed

- **Send a test** has moved from the Feeding page to **Reminders**.

## 1.0.1

Watering

- A device that is offline when its time is up is now turned off when it comes back. Before, the run was logged as finished and the water stayed on. The same goes for devices and states that aren't ready yet just after Home Assistant restarts.
- If the connection drops just as watering starts, Garden Manager checks whether the water came on and turns it off again.
- Scripts no longer have a **Turn off** button. It stopped the script before it could close its tap.
- **Turn off** stays available while a running device is offline or slow to report, and the page says what is wrong.
- Slow valves are no longer shut early.
- Rain gauges that report inches or centimetres are compared correctly with a limit in mm.

Log and dates

- Run times stay right after a crash or a lost connection, and a device that drops out halfway no longer gives two entries.
- New plants get today's date even if the page has been open for days.
- Plants dated ahead appear in the log on their own day, and changing a planting date moves its log entry.
- Trouble reading one zone's history no longer holds up the others.

Pages

- An open page no longer breaks when something is added, changed or deleted on another phone or computer, and it says when it has lost its connection.
- Dose rates such as 0.25 mL are no longer rounded.
- Moving a plant with the arrow keys always saves the last spot, and a plant put back where it was no longer stays faded.
- The device list shows every device, not just the linked one, and **Save** works at the first click while it is open.
- A crop of your own can be deleted once none of it is growing. Its history stays.
- Switching a bed to feet no longer changes its size.
- The dashboard follows the date, and says when a card has more to show.

App

- Stopping the app is no longer reported as an error.

## 1.0.0

First version.
