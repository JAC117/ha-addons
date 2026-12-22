# JAC117 Home Assistant Add-ons

A unified repository for custom Home Assistant add-ons.

## Adding This Repository to Home Assistant

1. Open Home Assistant and go to **Settings → Add-ons → Add-on Store**.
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
└── my-addon/
    ├── config.yaml
    ├── Dockerfile
    └── run.sh
```
