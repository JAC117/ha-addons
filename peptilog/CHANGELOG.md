# Changelog

## 2.5.4

- **Calculator → Apply to Existing Protocol matches vial size & syringe warning:** auto-selecting storage stock now requires the stock vial's strength to match the calculator's vial size (preventing a 5 mg freezer vial from being silently pulled for a 10 mg mix), and syringe capacity overflow warnings report the active calculator syringe size.
- **Cleaner vial & Fridge sync:** concurrent **New Vial** resets across two devices now close the losing vial's linked Fridge item in Storage alongside its Vial History record; editing a protocol's name or vial fields updates both the active Vial History record and its linked Fridge item; and recording a backdated new vial ends the previous vial on that replacement date instead of today.
- **Safer post-recovery sync & sample clearing:** once a device restores lost writes after a `.bak` recovery, the server clears its recovery marker (`clearRecovery`) so stale devices reconnecting later don't resurrect subsequent deletions, and restored lost doses are deducted from the server vial's remaining amount. Clearing Sample Data on a kept sample protocol with untouched demo depletion also reconciles its remaining amount with Vial History, and cleared optional form fields are deleted cleanly.

## 2.5.3

- **The draw always matches the vial.** When two devices each recorded a new vial, or one changed the dose while the other changed the vial, syncing could keep one vial with the other's size and show the wrong number of units. All of a vial's details now come from the same vial, and the draw is worked out again after every such sync. A new vial from one device is also no longer replaced by a date correction made on another. If you've recorded new vials on more than one device, check that each protocol card shows the vial size you actually mixed.
- **Clear Sample Data removes only the samples.** Protocols, doses, storage items and skips you added are kept, and so is a sample protocol you edited or logged a dose with. Previously it emptied the whole profile.
- **An undone skip stays undone.** Reloading the device that made the skip no longer brings it back on every device.
- **Skipping a deferred dose survives a reload.** It stays listed on the day it was deferred to, and Undo restores the deferral.
- **Edit forms save only what you changed.** A dose, pause or stock change that arrives from another device while a protocol or storage item is being edited is no longer undone by saving.
- **New Vial doesn't take the previous protocol's stock.** Changing the protocol in that window selects matching stock for the new one, or none. A vial you pulled from Storage yourself stays selected.
- **Safer recovery.** If the add-on falls back to its own backup file while PepiLog is open, the device sends the lost changes back with its next save. After a Home Assistant backup is restored, open devices also notice different data that happens to have the same revision number, instead of saving over it.

## 2.5.2

- **Additional doses now show in Today's Doses.** Doses taken today that don't fill a scheduled dose (extras from **Add extra dose**, a second dose logged from a protocol card, or a dose on a rest day or for a paused protocol) are listed as logged, labelled **Extra dose** or **Logged dose**, after the day's schedule. Previously they only appeared in History. They don't count toward the "completed" total, which stays about the schedule; the Today's Doses card notes how many additional doses were taken.

## 2.5.1

- **Backfilled doses are recorded against the right vial.** A dose logged for an earlier day is tagged with the vial that was open on that day and no longer deducts from the current vial or counts toward its usage. Recording a new vial as mixed on an earlier day moves doses logged after that day onto the new vial and deducts them from it (doses on the mixing day itself stay with the previous vial).
- **Restoring a Home Assistant backup is no longer undone by other devices.** The add-on now gives its data store a permanent ID and marks copies it restores from its own `.bak` backup. Devices re-push their data only after such an automatic recovery; an older copy restored from a Home Assistant backup is kept, re-applying only changes a device hadn't sent yet. A different store (e.g. a newly installed add-on) is taken as is, except that real data on a device is never replaced by sample data.
- **Calculator → Apply to Existing Protocol keeps the calculator's values.** Choosing the protocol no longer resets vial size and BAC water, and the calculator's syringe size is applied to the protocol.
- **Stock matching is exact.** Reconstitution and backup-vial counts only match storage items with the same compound name (ignoring strength and punctuation), so blends like "BPC-157/TB-500" or similar names like "GHK-Cu" vs "GH" are no longer pre-selected or counted.
- **Editing a protocol's vial size, BAC water or reconstitution date updates the active vial's record** in Vial History and its CSV export, including concentration.
- **A new vial started on two devices before they sync** no longer leaves a stray open vial: the other device's vial is closed as Replaced and its doses count against the kept vial.

## 2.5.0

- **Dashboard — Upcoming Doses:** added a collapsible **Upcoming Doses** section below **Today's Doses** with **7d / 14d / 30d** range toggles, grouping upcoming doses by day starting from **Tomorrow** and respecting active/paused/deleted protocols, cycling, specific weekdays, future start dates, skips, and carried-over deferrals.
- **History — Future Calendar Days:** future days with scheduled doses are now highlighted with a **`N due`** count and **Scheduled** legend swatch; clicking any future date opens a **Scheduled doses** breakdown for that day (or notes a rest day).

## 2.4.0

- **Unified vial reconstitution & cold storage linking:** **Protocols → New Vial**, **Storage → Pull 1 → Fridge**, and **Calculator → Apply to Existing Protocol…** now open a single `ReconstituteVialModal` with FEFO-sorted backup vial selection, expiration warnings, live old→new draw previews, optional diluent reference, previous-vial finishing, and double-submit protection.
- **Vial History & dose traceability:** tracks every reconstituted vial (`vialHistory`) with mix/end dates, concentration, lot/vendor/diluent, duration alerts (>28 days), doses drawn, and CSV export (`Vial ID` and `Batch #` appended after `Notes` to preserve existing column positions). Dose logs stamp `vialId` and `batchNumber` so same-day vial swaps never mis-restore old doses.
- **Protocol History & Undo/Restore:** deleting a protocol now soft-deletes it (preserving `doseAdjustments` and historical logs), shows an **Undo** toast, and lists deleted protocols in **History → Protocols → Recently Deleted** with **Restore** (paused/active) and **Delete Forever**.
- **Inventory & History fixes:** fixed false `"Low Stock (1 left)"` alerts on single reconstituted fridge vials, separated Storage KPIs, added `BAC Water (mL)` and `strengthAmount > 0` validation in `InventoryModal`, excluded soft-deleted protocols from `UserSwitcher` counts and `.ics` schedule exports, reset conflicting filters on **View doses**, and labeled deferred doses (`for <day>`) strictly on the day actually taken in History.
- **Includes all v2.3.1 fixes:** hardened sync/recovery, `mergeDoseAdjustment`, `loggedSlots` calendar counting, carried-over deferred adjustments in History, stub preservation for permanently deleted protocol logs in Today's Doses, stricter date/form/server validation, `useCurrentDate()` in Storage and Body Map, syringe graphic & SVG keyboard accessibility fixes, and `DOCS.md` update.

## 2.3.1

- **Hardened Home Assistant sync & recovery:** prevented overlapping startup hydrations, retried connection when `/api/health` fails on a previously synced device, re-pushed newer local state after a server `.bak` rollback instead of reverting, and retried after repeated sync conflicts.
- **Improved three-way conflict merges:** prevented concurrent skip vs. defer-time edits from producing invalid hybrid entries, and tracked same-day **New Vial** resets (`vialResetAt`) so prior-vial deductions aren't re-applied.
- **Fixed History calendar & log filtering:** duplicate logs on one slot no longer mark a missed slot complete, clicking a day with a deferred dose now lists that dose in the log table, and target days show carried-over deferred adjustments.
- **Fixed exports, forms & server validation:** JSON/CSV backup filenames now use the local calendar date, `.ics` schedule exports include doses deferred from earlier days, `parseDatetimeLocal` rejects calendar-rollover dates (e.g. Feb 30), Protocol form saves exact validated vial/water amounts without silent clamping, **Use recommended** only appears when a route-compatible site is enabled, `PUT /api/state` requires matching `baseRevision` on existing state, and `//` request paths no longer confuse URL parsing.
- **Kept completed doses in Today's Doses when a protocol is deleted:** deleting a protocol now only removes doses that haven't been logged yet; any dose already completed today stays on the checklist marked as `Removed protocol`.
- **Refreshed live dates & polish:** Storage and Body Map views refresh past midnight, Skip/Defer re-checks wall-clock time on submit, syringe stopper stays inside the barrel at 100% fill, SVG body map zones support keyboard navigation, and `DOCS.md` now uses the plain repository URL.

## 2.3.0

- **Fixed schedules drifting by a day after a daylight-saving change.** From the spring change until autumn, every-other-day and cycling schedules (and vial age, Storage tab day counts, and "Today/Tomorrow/Yesterday" labels) were off by one in time zones with daylight saving; every-other-day also skipped a dose at the spring change and doubled one in autumn. Days are now counted on calendar dates.
- **Failed saves are no longer lost.** When a save can't reach Home Assistant, the change stays on the device, a **Not synced to Home Assistant** banner appears with **Retry now**, and PepiLog retries automatically (after 2s, 5s, 15s, 30s, then every minute), when the app regains focus, and when the device comes back online.
- Changes that never reached Home Assistant before the app was closed, and edits made while the app was still loading, are now merged with the server's copy on the next sync instead of being replaced by it.
- If Home Assistant can't be reached when the app opens, PepiLog keeps trying to connect instead of staying unsynced until reload.
- The add-on now flushes each save to disk, keeps the previous good state as `peptilog-state.json.bak`, and recovers from a damaged state file automatically (the damaged copy is kept as `peptilog-state.json.corrupt-<timestamp>`). Previously a damaged file made every load and save fail.
- **Protocol form checks before saving.** It lists what's missing instead of saving a broken protocol: a name, vial amount, BAC water, a dose above zero (and no larger than the whole vial), at least one day for **Specific days** (with a hint as soon as none are ticked), and valid start and reconstitution dates.
- **Log Dose checks the injection site against the protocol's route.** Sites that don't suit it (e.g. abdomen for IM) are unavailable in the list; picking one on the Body Map blocks logging with **Use recommended**.
- **Invalid administration times are rejected** in Log Dose and Log several (e.g. a mistyped 5-digit year), instead of the Log button failing or silently using the current time.
- **Switching profile closes open dose, skip, protocol, and inventory dialogs and resets dose selection,** so a dose can't be logged into a different profile than the one it was opened for. Doses, batches, and skips for a protocol outside the current profile are ignored.
- **Pull 1 → Fridge** checks the latest freezer quantity, so a fast double tap can't create two fridge vials from one.
- Protocol and inventory forms left open past midnight no longer reset what you've typed.

## 2.2.0

- **Log several doses straight from Today's Doses.** The separate **Log Multiple** button and modal are replaced by **Select doses** on the checklist: every dose still due today starts ticked, rows toggle with a tap, and a bar at the bottom shows **N selected · Cancel · Log N doses**. **Add extra dose** adds an unscheduled dose of any active protocol (never preticked), replacing the old "Ad-hoc Dose" rows.
- **Log N doses** opens a short confirm sheet: the chosen doses (with **Change dose** for per-dose amounts), **one shared injection site** for all of them, the administration time, and shared notes. **Back** returns to the checklist with the selection kept.
- The shared site defaults to the least recently used zone that suits every selected dose's route and follows the selection until a site is picked by hand (**Use recommended** switches back). Zones that don't suit a selected route are unavailable in the list; choosing one on the Body Map blocks logging with an explanation.
- Extra doses are recorded as unscheduled: they deduct from the vial but never count as a scheduled dose, toward adherence, or toward the streak.
- Fixed logging only a twice-daily protocol's **PM** dose also marking its **AM** dose as logged. Logs now count only toward their own slot; doses logged from a protocol card still fill the next open slot.
- The dashboard and History now move to the new day at midnight and whenever the app is shown again, instead of keeping the day they were first opened on.

## 2.1.0

- Added **Skip** to each pending dose in **Today's Doses**. It opens a dialog to **defer** the dose (in 1 hour, in 3 hours, this evening, tomorrow, or a custom time up to 7 days ahead) or **skip** it with an optional reason (Feeling unwell, Traveling, Out of supply, Planned break, or a note).
- Deferred doses show their new time; doses deferred to another day appear on that day's checklist ("from Yesterday") and, when logged, count toward the day they were originally scheduled.
- Skipped doses are not deducted from the vial and are excluded from adherence and the streak, like rest days. Skips and deferrals can be undone from the checklist.
- History calendar shows skipped doses (new **Skipped** legend) and lists skipped/deferred doses for the selected day; **Log Multiple** leaves skipped doses out and includes deferred ones; the `.ics` schedule export omits skipped doses and moves deferred ones.
- Skips and deferrals sync across devices and merge per dose when two devices change them at once.

## 1.2.2

- Fixed multi-device sync conflicts silently discarding doses logged on this device: changes are now three-way merged onto the newer server copy (logs, protocols, inventory, disabled sites; vial `remainingMg` and inventory quantities combine both devices' deltas).
- Fixed **Log Dose** and **Log Multiple** forms resetting in-progress edits when a background Home Assistant sync refresh arrived while open.
- Batch log entries now stay on the same calendar day when logged just before midnight.
- `.ics` exports now fold long lines to 75 octets per RFC 5545; History-tab exports include the profile name in the filename and calendar title; schedule events no longer label non-daily protocols as "Daily".
- Dashboard checklist labels single doses of non-daily protocols as "Scheduled Dose" instead of "Daily Dose".
- Export download links now allow at most 3 GETs within their 60-second lifetime.

## 1.2.1

- Added server-backed `/api/download` attachment endpoints (`Content-Disposition: attachment`) so JSON, CSV, and `.ics` calendar exports download directly to the user's device inside Home Assistant Ingress and the iOS/Android Companion App.

## 1.2.0

- Added inline interactive Front/Back **Body Map** site selection to each row in the **Log Multiple** modal.
- Added RFC 5545 **Calendar Export (`.ics`)** for both upcoming 60-day protocol schedules (with 15-minute reminders) and logged dose history, accessible from the **Data** modal and the **History** header.

## 1.1.0

- Rebranded application, add-on display name, and exports to **PepiLog**.
- Added **Cold Storage Inventory Manager** (Freezer `-20°C`, Fridge `2–8°C`, Room Temp) with expiration/low-stock alerts, quantity steppers, and one-click **Pull 1 → Fridge**.
- Added **Log Multiple** batch dose logging with distinct auto-rotated injection sites and per-dose overrides.
- Fixed remaining vial volume updates so deleting a dose restores `remainingMg`, backdated doses from prior vials don't deduct from the current vial, and decimal dose counts avoid floating-point rounding drift.
- Inverted the **Front Body Map** view to mirror the user (Left on left, Right on right).

## 1.0.1

- Added `ingress_only` security option (enabled by default) restricting access to Home Assistant Ingress and local healthchecks.
- Hardened `server.mjs` with malformed-URL error handling, strict path-traversal boundaries, PID 1 `SIGTERM`/`SIGINT` graceful shutdown, serialized atomic state writes, and revision-based optimistic concurrency (`409 Conflict`).
- Separated per-device UI preferences (`theme`, `activeUserId`) from synced `/data/peptilog-state.json` user profiles, added first-boot seeding and tab-focus re-sync, and updated UI storage indicators via `/api/health`.
- Bundled self-hosted `Inter` and `JetBrains Mono` variable fonts for 100% offline/air-gapped operation.
- Dropped unsupported 32-bit `armv7` musl target, added Supervisor `watchdog` and Docker `HEALTHCHECK`, and added Add-on Store icons.

## 1.0.0

- Initial self-contained Home Assistant Add-on release.
- Home Assistant Ingress support (`panel_icon: mdi:needle`) with relative Vite asset paths.
- Optional `/data/peptilog-state.json` server-side persistence included in Home Assistant backups.
- Multi-user profiles, reconstitution calculator with visual SVG syringe, custom dose logging, interactive body map (4 abdomen quadrants, 4 zones per thigh, glutes, deltoids), and adherence calendar heatmap.
