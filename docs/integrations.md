# Integrations and compatibility

`sauna-card` talks to a sauna through an **adapter**. There are two sources to choose from:

- **[Harvia (`ha-harvia-sauna`)](https://github.com/WiesiDeluxe/ha-harvia-sauna)**: auto-detected. Harvia **Xenio WiFi** (via myHarvia) and **Fenix** (via harvia.io).
- **Manual mapping**: point the card at your own Home Assistant entities. This is for DIY, KNX and other non-Harvia saunas, or any setup that exposes a `climate` entity plus some switches and sensors.

The card auto-detects a Harvia device when the integration is installed; for everything else, pick **Custom mapping** in the editor.

| Source | How it's selected | Notes |
|--------|-------------------|-------|
| **Harvia** (`harvia_sauna`) | Auto-detected; no entity IDs to type. | Needs the [`ha-harvia-sauna`](https://github.com/WiesiDeluxe/ha-harvia-sauna) integration installed and set up. Shows every value in the catalog (temperatures, humidity, remaining time, power/energy, door/heating/steam, the auxiliary switches and diagnostics). Resolves entities by translation key, so localized/renamed entity IDs don't matter. |
| **Manual mapping** (`manual`) | Chosen explicitly in the editor (**Source → Custom mapping**), then you map each entity. | Works with any sauna. The card shows only the types you map. For the controls, see below. |

## Source previews

| Harvia (`status-dashboard`) | Manual mapping (DIY sauna) |
|:---:|:---:|
| ![Harvia card](screenshots/hero-dashboard.png) | ![Manual-mapping card](screenshots/manual-dashboard.png) |

## Manual mapping

A homemade or non-Harvia sauna can't be detected, so you map its entities yourself. You can map the same **types** of entities that a Harvia sauna has, and the card then looks the same for those.

### In the visual editor

1. Add a **Sauna Card** to your dashboard and open its editor.
2. Set **Source** to **Custom mapping**.
3. The **Entity mapping** list appears directly under the source picker (foldable,
   open by default). It lists every type the card can show, all unticked.
4. Tick each type your sauna has, then **pick the entity** (or type its entity ID)
   in the field that appears. Untick a type to drop it.

The card shows the values and controls you mapped, and hides the rest.

### What to map

Start with the `climate` entity. It provides the current and target temperature and the on/heating status (from its `current_temperature` / `temperature` attributes and `hvac_action`). Everything else is optional.

| Type | Domain | Gives you |
|------|--------|-----------|
| **Thermostat** | `climate` | Current + target temperature, status, the temperature stepper |
| **Power** | `switch` / `light` / `fan` / `input_boolean` | The power button (start/stop) and power chip |
| **Temperature**, **Target temperature** | `sensor` | Override the climate attributes if you have dedicated sensors |
| **Light**, **Fan**, **Steamer** | `switch` / `light` / `fan` / `input_boolean` | Toggle chips |
| **Humidity** | `sensor` | Humidity tile |
| **Door**, **Heating** | `binary_sensor` | Door state / heating indicator |
| **Power (W)**, **Energy (kWh)**, … | `sensor` | The matching tiles |

The remaining catalog types (session counters, lifetime totals, extra probes,
Harvia diagnostics) are offered too, but most DIY saunas won't have them.

### Controls

The controls call Home Assistant's own services, so they work with any integration:

- **Temperature stepper** → `climate.set_temperature` on the mapped thermostat.
- **Power button** → switches the mapped power entity on/off (`homeassistant.turn_on` / `turn_off`). If you didn't map a separate power switch, it switches the **thermostat** instead (`climate.turn_on` / `turn_off`).
- **Toggle chips** (light/fan/steamer/…) → `homeassistant.toggle`, which is why a
  toggle can be a `switch`, `light`, `fan` or `input_boolean` entity.

The **simplest setup is one `climate` entity**, mapped as *Thermostat*. It gives you the current and target temperature, the status, the temperature stepper and the on/off button. Map a separate power switch only if you have (or prefer) one.

### YAML

The editor writes a plain `entity_map` (logical key → entity ID). You can also
write it by hand:

```yaml
type: custom:sauna-card
integration: manual
entity_map:
  thermostat: climate.my_sauna
  power: switch.my_sauna_power
  light: switch.my_sauna_light
  fan: switch.my_sauna_fan
  humidity: sensor.my_sauna_humidity
  door: binary_sensor.my_sauna_door
```

Only the keys you include are mapped; the card hides the rest. The companion
`sauna-badge` takes the same `integration: manual` + `entity_map`.

> **Example fixture.** A self-contained Home Assistant package that simulates a
> DIY sauna (helper entities, template switches/sensors and a `generic_thermostat`)
> lives at
> [`docs/screenshots/fixtures/diy_sauna.yaml`](screenshots/fixtures/diy_sauna.yaml).
> Drop it into `config/packages/` to try manual mapping without real hardware.

## Adding more integrations

Support for another integration, or for more heater models under an existing one, can be added without touching the card, editor or badge. If you'd like to contribute one, see [Adding a sauna model or integration](dev/adding-an-integration.md).
