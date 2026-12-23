# PepiLog Home Assistant Add-on

A privacy-first web application for tracking peptide protocols, calculating reconstitution dosages with a visual U-100 syringe aid, rotating injection sites on an interactive anatomical body map, and managing multiple local user profiles.

## Installation

1. In Home Assistant, go to **Settings › Apps › App store** (called **Add-ons › Add-on Store** before Home Assistant 2026.2).
2. Click the three-dot menu (**⋮**) in the top right and select **Repositories**.
3. Add this repository URL:
   ```text
   https://github.com/JAC117/ha-addons
   ```
4. Refresh the store, select **PepiLog**, and click **Install**.
5. Start the add-on and enable **Show in sidebar** to open PepiLog directly via Home Assistant Ingress.

## Moving from the old PepiLog repository

PepiLog used to be installed from `https://github.com/JAC117/peptilog`. Home Assistant treats the copy from this repository as a **separate add-on with its own, empty storage**, and uninstalling the old one **deletes its data**. To move without losing anything:

1. **Back up first.** In the old PepiLog, open **Data** (gear icon) → **Full JSON backup** and keep the downloaded `pepilog-backup-YYYY-MM-DD.json`. Also create a Home Assistant backup that includes the old PepiLog add-on (**Settings → System → Backups**).
2. **Install alongside.** Add this repository, install PepiLog from it, and start it. Leave the old add-on installed for now.
3. **Import.** Open the new PepiLog on the device you use most, go to **Data → Import Data (JSON)**, and choose the backup file. Check your protocols, history, Storage and Vial History, then open it on another device to confirm it synced.
4. **Retire the old add-on.** Stop using the old one, then uninstall it and remove the `https://github.com/JAC117/peptilog` repository. Update any automations that start or stop the add-on, since its ID changes with the repository.

Both copies run at the same Home Assistant address, so browsers share PepiLog's saved data between them. From 2.5.1 a device never replaces its real data with the new add-on's sample data, but importing the backup straight away, and not using both add-ons side by side, keeps things simple.

## Configuration

| Option | Default | Description |
| --- | --- | --- |
| `persist_on_server` | `true` | Stores user profiles, protocols, and logs in `/data/peptilog-state.json` so data is included in Home Assistant backups and stays synced across devices. Per-device UI settings (light/dark theme and currently selected profile) remain stored in each browser's `localStorage`. Set to `false` to keep all data strictly in browser `localStorage`. Each save is flushed to disk, the previous good copy is kept as `/data/peptilog-state.json.bak`, and a damaged state file is moved aside and restored from that backup automatically. |
| `ingress_only` | `true` | Restricts requests to Home Assistant Supervisor Ingress (`172.30.32.2`) and local container healthchecks so all access is protected by Home Assistant authentication. |

## Network Access & Security

- **Home Assistant Ingress** is enabled by default on internal port `8099` (no exposed host port required) and inherits your Home Assistant user authentication.
- **Direct LAN Access (Optional):** If you assign a host port under **Network** (`8099/tcp`) and set `ingress_only: false`, be aware that direct port access **bypasses Home Assistant authentication**—anyone who can reach that port on your network can view or modify stored profiles and logs. Never expose port `8099` to the public internet.

## Disclaimer

PepiLog is for personal record-keeping and educational calculation purposes only and does not constitute medical advice, diagnosis, or treatment.
