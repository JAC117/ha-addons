# JAC117 Home Assistant Add-ons

A unified repository for custom Home Assistant add-ons.

## Add-ons

- **[Steak Timer](steak_timer/)** — Step-by-step steak timer and cooking guide in your sidebar (v1.1.0)
- **[Garden Manager](garden_manager/)** — Plan raised beds and pots, track watering and feeding, and know what to plant in Perth (v1.3.0)
- **[PepiLog](peptilog/)** — Privacy-first peptide protocol tracker, reconstitution calculator, cold storage inventory, and injection site rotation (v2.5.4). Moving from the old `JAC117/peptilog` repository? See [Moving from the old PepiLog repository](peptilog/DOCS.md#moving-from-the-old-pepilog-repository) so you don't lose your data.

## Adding This Repository to Home Assistant

1. Open Home Assistant and go to **Settings › Apps › App store** (called **Add-ons › Add-on Store** before Home Assistant 2026.2).
2. Click the menu icon (**⋮**) in the top right and select **Repositories**.
3. Add the following URL:
   ```
   https://github.com/JAC117/ha-addons
   ```
4. Click **Add** and refresh the store.

## Structure

Each add-on lives in its own top-level directory containing at least a `config.yaml` and a `Dockerfile` (or `image` reference in `config.yaml`):

```text
ha-addons/
├── repository.yaml
├── README.md
├── garden_manager/
│   ├── config.yaml
│   ├── Dockerfile
│   └── ...
├── peptilog/
│   ├── config.yaml
│   ├── Dockerfile
│   └── ...
└── steak_timer/
    ├── config.yaml
    ├── Dockerfile
    └── ...
```
