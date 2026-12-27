# Documentation screenshot tooling

Reproducible generator for the images under `docs/screenshots/`. Drives the
local **hass-test** instance with Playwright and shoots element-level crops of
the card, badge and editor — in both light and dark themes.

## Setup

```bash
python3 -m venv tmp/.venv
tmp/.venv/bin/pip install playwright
tmp/.venv/bin/playwright install chromium
```

## Auth

`capture_docs.py` shoots authenticated dashboard views, so it needs a hass-test
long-lived token (the dedicated `bot` user), injected into `localStorage`, and
**never committed**. `capture_editors.py` needs no token and no Home Assistant
at all: it serves the built bundle itself.

```bash
export HASS_TOKEN=$(cat tmp/.ha_token)   # or paste the token; capture_docs only
# optional: export HASS_URL=http://localhost:8123
#           export HASS_DIR=../hass-test
```

## Fixtures

Configs live under `docs/screenshots/fixtures/` so the image set is reproducible:

- `cards.json` — one card per layout/feature (`name` → config); shot by index.
- `badges.json` — the badge-variant row.
- `editors.json`: the card and badge editor configs.
- `diy_sauna.yaml` — a self-contained Home Assistant package of helper entities
  (input_number / input_boolean, template switches/sensors/binary_sensors and a
  `generic_thermostat`) that simulates a DIY / non-Harvia sauna. Drop it into
  `hass-test/config/packages/` (enable `homeassistant: packages: !include_dir_named packages`)
  so the **manual adapter** has real entities to map. Doubles as an example
  manual-mapping setup.

## Capture

`capture_docs.py` writes a throwaway **Docs** view into the `sauna-test`
dashboard, restarts HA, then shoots each `sauna-card` and the badge row:

```bash
tmp/.venv/bin/python scripts/screenshots/capture_docs.py            # setup + restart + shoot
tmp/.venv/bin/python scripts/screenshots/capture_docs.py --no-setup # shoot only
```

`capture_editors.py` shoots the card and badge editors from `dist/sauna-card.js`
(run `npm run build` first) on a standalone page served from Playwright routes;
every other request is cut off, so it never reaches a Home Assistant instance.
`ha_stubs.js` stands in for `ha-form`, `ha-expansion-panel`, `ha-entity-picker`
and `ha-icon`: the stubs copy HA's layout and spacing, so the whole editor shows,
but the fields only look like HA's own. `--states` shoots each editor folded (as
it opens) and unfolded (every panel open), for before/after comparisons:

```bash
tmp/.venv/bin/python scripts/screenshots/capture_editors.py
tmp/.venv/bin/python scripts/screenshots/capture_editors.py --states --out DIR --prefix before_
```

`capture_manual.py` shoots the **manual adapter** cards from the `Manual / DIY`
view (`/sauna-test/manual`), which maps the `diy_sauna.yaml` helper entities:

```bash
tmp/.venv/bin/python scripts/screenshots/capture_manual.py            # shoot only
tmp/.venv/bin/python scripts/screenshots/capture_manual.py --restart  # restart HA first
```

Both write `<name>.png` (light) and `<name>-dark.png` (dark). The card images
reflect the **live** test device's current state (it exposes only the entities
the integration enables), so a heating-state hero needs the device heating at
capture time.

## The editors in Home Assistant itself

`capture_editors.py` uses stand-ins for Home Assistant's elements, so it shows structure and spacing but not every picker. `live_editor.py` mounts the real card or badge editor inside a running Home Assistant page instead, folded and with every panel unfolded, and reports anything the editor would save just by opening. Service calls are held back, and nothing is saved to Home Assistant. The editor is mounted inside Home Assistant's own tree, because pickers such as the device selector get their data from it and stay empty outside.

```bash
tmp/.venv/bin/python scripts/screenshots/live_editor.py card '{"name":"Sauna"}' tmp/editor
tmp/.venv/bin/python scripts/screenshots/live_editor.py badge '{}' tmp/badge-editor
```
