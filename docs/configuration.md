# Configuration

Everything can be set in the **visual editor**; this page is the YAML reference.
The card and badge auto-detect the Harvia device, so most options are optional.

- [Card options](#card-options)
- [Layouts](#layouts)
- [Choosing what to show](#choosing-what-to-show): tiles, slots, the value catalog
- [Costs](#costs): what the sauna costs, from your own sensors
- [Controls](#controls)
- [Presets](#presets)
- [Smart preheat](#smart-preheat)
- [Badge options](#badge-options)
- [Advanced](#advanced): version banner, debug logging
- [Examples](#examples)

## Card options

| Name | Type | Default | Description |
|------|------|---------|-------------|
| `type` | `string` | **Required** | `custom:sauna-card`. |
| `name` | `string` | *(device name)* | Card title. |
| `integration` | `string` | *(auto)* | Source: auto-detected `harvia_sauna`, or `manual` for [manual mapping](#manual-mapping). |
| `device_id` | `string` | *(auto)* | Device within the integration; auto-selected when omitted. Not used by `manual`. |
| `entity_map` | `object` | *(none)* | `manual` source only: logical key → entity ID. See [Manual mapping](#manual-mapping). |
| `layout` | `string` | `status-dashboard` | `status-dashboard`, `compact`, or `thermostat-hero`. |
| `controls` | `string` | `power+temp` | Interactive controls: `none`, `power`, or `power+temp`. See [Controls](#controls). |
| `show_main` | `boolean` | `true` | Show the main area (temperature, target, progress bar or dial, graphs and every control). When `false` only the header and the selected tiles remain. No effect in `compact`. See [Statistics only](#statistics-only). |
| `show_status` | `boolean` | `true` | Show the status badge in the header. No effect in `compact` (its status comes from `compact_slots`). Only the header badge: the `status` tile and the remote-off behaviour are unaffected. |
| `show_title` | `boolean` | `true` | Show the title (the name) in the header. With `show_status: false` too, the whole header row is left out. No effect in `compact` (its name comes from `compact_slots`). |
| `buttons` | `array` | *(all)* | Control chips to show: any of `power`, `light`, `fan`, `steamer`. Omit it to show every button the sauna has, including ones added later; an empty list shows none. The order in the list does not change the order on the card. The start button, temperature controls, presets and preheat are not affected. See [Controls](#controls). |
| `show_presets` | `boolean` | `true` | Show preset chips when the thermostat exposes climate presets. No effect when the integration has no presets configured. See [Presets](#presets). |
| `show_preheat` | `boolean` | `false` | Show the smart-preheat scheduling control. Requires the integration's preheat opt-in. See [Smart preheat](#smart-preheat). |
| `remote_off_action` | `string` | `disable_start` | What the card does while the mapped "remote control allowed" entity is off (and the sauna is off, so a start is what's blocked). See [Remote-off action](#remote-off-action). |
| `language` | `string` | *(HA locale)* | Language of the texts, one of the codes in [Localization](localization.md#provided-locales). |
| `locale` | `string` | *(HA settings)* | How dates, times and numbers are written, as a locale tag such as `en-GB` or `sv-FI`. See [Date and number format](localization.md#date-and-number-format). |
| `tap_more_info` | `boolean` | `true` | Tap a read-only value (tile, slot, the big temperature, the status badge) to open Home Assistant's more-info dialog for its entity. Interactive controls are unaffected. |
| `show_heatup_graph` | `boolean` | `true` | Show the rising temperature curve in the main area while heating. |
| `show_heatup_forecast` | `boolean` | `true` | Show the estimated ready time as a forecast on the heat-up graph. See [Temperature graph](#temperature-graph). |
| `show_cooldown_graph` | `boolean` | `true` | Show the falling temperature curve after a session, while cooling down. |
| `cooldown_target_temp` | `number` | *(auto)* | Temperature, in Home Assistant's unit (°C or °F), the cooldown tracks toward, roughly room temperature. Auto-detected from the session's start temperature, falling back to **25 °C (77 °F)** when that isn't known (e.g. after a page reload). Set it explicitly for an exact baseline. |
| `cooldown_include_heatup` | `boolean` | `true` | Extend the cooldown curve back over the heatup so one two-tone curve shows the whole session. |
| `include_heat_up` | `boolean` | `true` | Count the heat-up in the shown session lengths (`last_session_duration`, `record_duration`). When off, `heat_up_time` is subtracted (never below zero) and the value is marked `~`, meaning "heat-up taken off, approximate". Without `heat_up_time` the whole length is shown, unmarked. |
| `dashboard_tiles` | `array` | *(see below)* | Ordered entries shown as tiles in `status-dashboard`: item keys or custom sensors. |
| `hero_items` | `array` | `[]` | Ordered entries shown as tiles in `thermostat-hero`. |
| `compact_slots` | `object` | `{left: status, mid: name, right: current_temp}` | The compact layout's three slots: an item key, a custom sensor, `name`, or `none`. |
| `cost_entities` | `object` | *(none)* | Cost sensors: `start`, `total`, `week`, `month`, `year`, `7d`, `30d`, `365d` → entity ID. See [Costs](#costs). |
| `session_entities` · `energy_entities` · `time_entities` | `object` | *(none)* | Own sensors by period, like `cost_entities`. See [Session counts](#session-counts), [Energy per period](#energy-per-period) and [Sauna time](#sauna-time). |
| `average_period` | `string` | `total` | The period the average-session items cover: `total`, `week`, `month`, `year`, `7d`, `30d` or `365d`. See [Averages and the last session](#averages-and-the-last-session). |
| `show_start_cost` | `boolean` | `true` | Show the cost of a session on the start button. |
| `show_tile_icons` | `boolean` | `false` | Show an icon on every tile in `dashboard_tiles` and `hero_items`. Compact and the badge always show icons. |
| `cost_currency` | `string` | *(auto)* | Currency code or free text. Auto uses the sensor's unit, then Home Assistant's currency. |
| `show_cost_currency` | `boolean` | `true` | Show the currency on cost values. |
| `cost_decimals` | `number` | `0` | Decimals on cost values (0-10). |
| `table` | `boolean` | `false` | Show the statistics table under the tiles. Works with `show_main: false`; not in `compact`. |
| `table_period` | `string` | `month` | The table's period: `month` or `week`. |
| `table_length` | `number` | `5` / `4` | Periods covered in the chosen period: months (1-36) or weeks (1-52, this week included). |
| `table_columns` | `array` | `[sessions, energy, cost]` | Columns, in order: `sessions`, `energy`, `cost`, `cost_per_session`, `sauna_time`. An empty list means the default, and a column without data is left out. |
| `show_version` | `boolean` | `true` | Log a version banner to the browser console once on load. See [Advanced](#advanced). |
| `debug` | `boolean` | `false` | Emit verbose `console.debug` logging for diagnostics. See [Advanced](#advanced). |

Each content option is **saved per layout**, so switching layouts never clears another layout's selection. Leaving an option unset uses its default; setting an empty list (`[]`) shows nothing.

## Manual mapping

For a non-Harvia sauna, set `integration: manual` and map your own entities with
`entity_map` (logical key → entity ID). The editor builds this for you: set
**Source → Custom mapping**, then tick each type and pick its entity. The card
renders only what you map.

```yaml
type: custom:sauna-card
integration: manual
entity_map:
  thermostat: climate.my_sauna
  power: switch.my_sauna_power
  light: switch.my_sauna_light
  humidity: sensor.my_sauna_humidity
  door: binary_sensor.my_sauna_door
```

The full list of mappable types, the controls, and a ready-made example fixture
are in [Integrations and compatibility → Manual mapping](integrations.md#manual-mapping).

## Temperature graph

While the sauna runs, the card's main area shows a live temperature graph in place
of the static current/target display. It has three phases, each controlled by the
options above:

- **Heat-up** (`show_heatup_graph`): a rising curve toward the target while the heater is on. With `show_heatup_forecast` (default on) the axis runs from the session start to the estimated ready time, with a now marker, start/now/ready clock times and a dashed straight forecast line. Early in a session (the first quarter of the heater's `heat_up_time`) the heater's own warm-up time is used, afterwards the live ETA; without `heat_up_time` there is no forecast for the first 20 minutes. When the integration's learned `estimated_heat_up_time` sensor has a value while the sauna heats, it wins outright: the forecast is now plus its minutes, from the first minute. The card text and the graph use the same rule. `heat_up_time` is a static device value, not a countdown.
- **Cool-down** (`show_cooldown_graph`, `cooldown_target_temp`): a falling curve toward room temperature after the session ends.
- **Whole session** (`cooldown_include_heatup`): one two-tone arc, with the orange heat-up rising to the peak, then the blue cool-down falling.

| Heat-up | Cool-down | Whole session |
|:---:|:---:|:---:|
| ![Heat-up temperature graph](screenshots/graph-heatup-dashboard.png) | ![Cool-down temperature graph](screenshots/graph-cooldown-dashboard.png) | ![Two-tone whole-session graph](screenshots/graph-session-dashboard.png) |

The cool-down is reconstructed from the recorder after a page reload out of the
box (falling toward ~25 °C / 77 °F when the room temperature isn't known). Set
`cooldown_target_temp` to your actual room temperature, in Home Assistant's
unit, for an exact baseline.

The status follows the same limit. When the sauna has been turned off but is still above it, the status badge, the `status` tile and the badge show **Cooling down** in the cool-down graph's colour, then **Off** once it has cooled. The sauna counts as off meanwhile: controls, the start button and the remaining-time fallback behave as before. This works without the graph (`show_cooldown_graph: false`) and after a page reload. Without an open cool-down window (the badge, a reloaded card) the limit is `cooldown_target_temp`, else 25 °C (77 °F). Cooling down also ends 24 hours after the pass ended, the same cap as the cool-down graph, so a room warmer than the limit does not show it forever. The end is the latest of the heating, ready and power switch signals that went off, so a pass started from the Harvia app counts too. When the card or badge itself saw the pass end, for example one that only shows in the power meter, that moment counts as well. When neither is known, the status is Off. A Home Assistant restart resets those signals' change time to the restart, which at worst keeps Cooling down for up to a day longer.

## Layouts

- **`status-dashboard`** (default): big current temperature, a target stepper, a heating progress bar, a grid of tiles, control chips and a start/stop button.
- **`compact`**: a single row of three slots, with an optional controls row.
- **`thermostat-hero`**: a 270° temperature dial, with the same controls and an optional tile row below.

## Choosing what to show

`status-dashboard` and `thermostat-hero` render an **ordered list** of tiles
(`dashboard_tiles` / `hero_items`); `compact` renders three **slots**
(`compact_slots`). The list/slot values are **item keys** from the catalog below,
a **custom sensor**, or an object with an `item` (or `entity`) and an `empty`
choice (see below). A `compact_slots` value may also be `name` (the device name)
or `none`/empty.

An item whose entity is absent or disabled in the integration has no value, so the row's `empty` choice decides what happens (see [When a tile has no value](#when-a-tile-has-no-value)); many diagnostics are disabled by default and only appear once you enable them.

Default `dashboard_tiles`: `humidity`, `power`, `energy`, `remaining`, `door`, `sessions_week`, `cost_month` (the last one stays hidden until a cost sensor is chosen). `thermostat-hero` has no default tiles: `hero_items` is empty, so the tile row appears only once you pick items.

### Custom sensors

Any entry can be a custom sensor instead of a catalog key: an object with an `entity`, and optionally a `name` and an `icon`.

```yaml
type: custom:sauna-card
dashboard_tiles:
  - humidity
  - entity: sensor.electricity_price
    name: Electricity price
    icon: mdi:flash
  - power
```

The value is formatted by Home Assistant itself (its unit, number format and localized state words). The name falls back to the entity's friendly name, the icon to the one Home Assistant shows for the entity. A missing, `unavailable` or `unknown` entity has no value: the row's `empty` choice decides what happens then (see below); text values and a real 0 are shown. The same entity can appear several times under different names, and entries can be mixed and reordered freely. With `show_tile_icons: true` every tile shows its icon, the ordinary items and the custom sensors alike; without it a custom sensor keeps only an icon you give it. This works in `dashboard_tiles`, `hero_items`, `compact_slots`, and the badge's `items` and `single_item`.

### When a tile has no value

A tile can only show a value when its source has one: remaining time while the sauna is on, a cost period before its statistics answer, a sensor that is unavailable. What happens then is chosen per row, so a tile you added never disappears without a word:

- **Show another value that makes sense** (`alternative`): the remaining time tile shows the session length while the sauna is off. Where the item has no alternative, or the alternative has no value either, a dash is shown.
- **Show a dash** (`dash`): the tile stays, with its usual name and a dash.
- **Hide** (`hide`): the tile is left out, as before.

```yaml
dashboard_tiles:
  - remaining                 # the list's default
  - item: cost_month
    empty: dash
  - item: sessions_year
    empty: hide
  - entity: sensor.electricity_price
    empty: dash               # custom sensors can dash or hide, not alternative
```

The default depends on who wrote the list. In a list you wrote yourself (`dashboard_tiles`, `hero_items`, each slot you set in `compact_slots`), a row without a value shows its alternative if it has one, else a dash. The default list and the default compact slots show a row's alternative when it has one and hide it otherwise, so a card without a cost sensor still gets no empty cost tile. Set `empty: hide` on a row to get the old behaviour back in your own list.

A dash keeps the row's usual name and opens the same more-info dialog, and a screen reader hears that the value is unavailable rather than just the character. A real `0` is a value, not an empty row. In the badge, `empty` is accepted and validated but ignored: the badge always shows the item it names.

### Value catalog

| Key | Shows |
|-----|-------|
| `status` | Overall status (off / heating / ready / idle) |
| `current_temp` · `target_temp` | Current / target temperature |
| `eta` | Estimated time until ready (the integration's live `time_to_ready`, falling back to a local trend estimate) |
| `ready_at` | Clock time the sauna is expected to be ready |
| `humidity` · `target_humidity` | Humidity / target humidity |
| `temp_trend` | Temperature change per minute |
| `remaining` · `session_length` | Remaining time / configured session length (the remaining tile shows the session length while the sauna is off) |
| `power` · `energy` | Power draw (W) / energy (kWh) |
| `energy_week` · `energy_month` · `energy_year` | Energy used this week / month / year |
| `energy_7d` · `energy_30d` · `energy_365d` · `energy_total` | Energy over the last 7 / 30 / 365 days / in total (see Energy per period) |
| `cost_start` · `cost_total` | Cost if a session started now / total cost |
| `cost_week` · `cost_month` · `cost_year` | Cost this calendar week / month / year |
| `cost_7d` · `cost_30d` · `cost_365d` | Cost over the last 7 / 30 / 365 days |
| `sessions` · `sessions_week` | Sessions today / this week |
| `sessions_month` · `sessions_year` · `sessions_7d` · `sessions_30d` · `sessions_365d` · `sessions_total` | Sessions this month / year, the last 7 / 30 / 365 days, and in total (see Session counts) |
| `time_today` · `time_week` · `time_month` · `time_year` | Sauna time today / this week / month / year |
| `time_7d` · `time_30d` · `time_365d` · `time_total` | Sauna time over the last 7 / 30 / 365 days / in total (see Sauna time) |
| `last_session_duration` · `last_session_max_temp` · `last_session_energy` | Previous session duration / peak temp / energy (kWh) |
| `records` · `record_max_temp` · `record_duration` | Old name for `sessions_total` / hottest session / longest session |
| `average_length` · `average_energy` · `average_cost` | Average per session over `average_period` (see Averages) |
| `last_session_start` · `last_session_end` · `last_session_cost` | When the last session started / ended, and its cost (see Averages) |
| `aroma_level` | Aroma intensity (%) |
| `wifi` · `cloud_connection` | Wi-Fi signal (dBm) / cloud connection state |
| `door` · `heating` · `steam` | Door, heating element, steam state |
| `power_switch` · `light` · `fan` · `steamer` · `aroma` · `dehumidifier` · `auto_light` · `auto_fan` · `ambilight` | On/off of each switch |
| `heater_power_actual` | Actual heater output (W) |
| `main_sensor_temp` · `ext_sensor_temp` · `panel_temp` | Probe temperatures |
| `status_codes` · `active_profile` | Raw status codes / active profile |
| `planned_start` | Computed heater start time for an active smart-preheat schedule |
| `heat_on_counter` · `steam_on_counter` · `ph1_relay_counter` · `ph2_relay_counter` · `ph3_relay_counter` | Lifetime cycle/relay counters |
| `total_hours` · `total_bathing_hours` · `total_sessions` | Lifetime totals |
| `remote_allowed` · `safety_relay` · `screen_lock` | Diagnostic binaries |

## Session counts

Today and this week come from the integration's own counters. This month, this year, the rolling windows (7, 30 and 365 days) and the lifetime total are read from the records sensor's recorder statistics: they cover the visits since Home Assistant began storing statistics for that sensor (also before this version of the card) and survive the sensor starting over from zero. The total prefers the integration's lifetime counter (Fenix), then the statistics, then the records sensor's value. A figure that cannot be read is never shown as 0 (see [When a tile has no value](#when-a-tile-has-no-value)); a real zero (a month without a sauna) is shown as 0. `records` is the old name for `sessions_total` and keeps working in existing configurations. None of the statistics-backed counts are in a default tile list; pick them in the editor.

`session_entities` points any figure at your own sensor, like `cost_entities`: pick a sensor per period, or only a total and let the card read the periods from its statistics. An own sensor wins over the integration, and once an own total is chosen nothing from the integration is mixed in: a period whose statistics are missing has no value (see [When a tile has no value](#when-a-tile-has-no-value)). [Sauna visits and sauna time](own-counters.md) builds such a set of sensors.

## Energy per period

The energy periods read the recorder statistics of the same energy sensor as `energy`, so nothing extra needs to be set up. Every figure is requested in kWh, so a sensor that reports Wh or MWh still reads correctly; a sensor with a unit the card does not know is not shown as if it were kWh (see [When a tile has no value](#when-a-tile-has-no-value)). A figure without a value is never shown as 0, and `energy_total` falls back to the sensor's own value while statistics are unavailable. None of them are in a default tile list; pick them in the editor. `energy_entities` points a figure at your own sensor instead, with the same rules as `cost_entities`.

## Sauna time

The sauna time items add up how long the sauna ran. The source is `total_bathing_hours` (Fenix) or your own sensor in `time_entities`, and the periods are read from its statistics in hours, so a sensor in minutes or seconds also reads correctly. A value under an hour shows as `45 min`, longer ones as `4 h 30 min`. A figure without a value is never shown as 0 (see [When a tile has no value](#when-a-tile-has-no-value)). `total_hours` is a different measure and keeps its behaviour.

## Averages and the last session

`average_length`, `average_energy` and `average_cost` show the average per session. One period is chosen per card with `average_period`: `total` (the default, the whole history), `week`, `month`, `year`, `7d`, `30d` or `365d`. The value is the sum over the period divided by the number of sessions in it, and both are read over exactly the same window. The window never starts before both the session count and the summed figure have statistics, so a counter added later cannot skew the average; when that common start is later than the period's own start, the date is given: visibly when a period is chosen, and for the whole history as a tooltip, always available to screen readers. A window without sessions, or one missing a part, has no value (see [When a tile has no value](#when-a-tile-has-no-value)).

`last_session_start`, `last_session_end` and `last_session_cost` describe the most recent session. The times come from the recorder history of the power switch while it is still kept, otherwise from the hour in which the session counter last increased, marked with `~`. The cost is the change of the cost total over the session window, shown only once the statistics can cover the session's end (the short-term statistics are written every 5 minutes).

A running session already adds to the energy and cost statistics but not to the session counter, which the integration increases when a session ends. Until it ends, the average energy or cost per session can therefore look high.

## Costs

The card never computes a cost from energy and price: every amount comes from a sensor you choose. Map them with `cost_entities` and show them like any other value (`cost_start`, `cost_month`, …). The `start` cost also appears on the start button unless `show_start_cost` is false.

- `total` is enough for the periods: `cost_week`, `cost_month`, `cost_year`, `cost_7d`, `cost_30d` and `cost_365d` are read from its recorder statistics unless you map an own sensor for that period (useful when costs are corrected afterwards).
- A figure with no readable value is never shown as 0 (see [When a tile has no value](#when-a-tile-has-no-value)), and a negative amount (an invoice correction) has no value either.
- The amount is formatted in the card's language: an ISO currency code uses that locale's notation, free text is appended after the number.
- Statistics lag a few minutes behind the sensor; the card refreshes them by itself.

A ready-made example that builds the sensors in Home Assistant is in [Sauna costs](sauna-costs.md).

The **statistics table** (`table: true`) compares months: one row per month with sessions, consumption and cost by default (cost per session and sauna time can be added), newest first, the current month marked as partial. It reads the same sources as the tiles for each figure, in one recorder call, and leaves out a column with no data. The current month can trail the tile by up to an hour, because the series is built from hourly statistics. It is off by default, and `table_length` and `table_columns` choose the window and the columns. Set `table_period: week` for the same table by week: four weeks including the current one by default (`table_length` changes it), newest first, the current week marked as partial, with week boundaries from Home Assistant's calendar (Monday, in its time zone, across DST and year ends). When a column's statistics begin inside a month or week, that cell keeps its value and says when they began (`since Nov 10`), because a counter that was given a starting value books all of it on that day and the period is not a whole one. A statistic that began before the period, or exactly at its start, is not marked, and neither is an own sensor for the current period. Cost per session is marked when either figure is. Finding where a statistic begins takes a few recorder calls per statistic, once per page load; if a lookup fails the table shows without marks and tries again with the next update. See [Sauna visits and sauna time](own-counters.md) and [Sauna costs](sauna-costs.md) for how to correct a starting value.

## Controls

`controls` governs the interactive elements on every layout:

| Value | Shows |
|-------|-------|
| `power+temp` *(default)* | Temperature stepper + start/stop + chips. |
| `none` | Display only: no stepper, start/stop or chips. |
| `power` | Start/stop button + control chips. |

`buttons` picks which chips (power, light, fan, steamer) are shown, for example `buttons: [power, fan]`. Leave it out to show all of them, or give `[]` to show none. The start button, the stepper, presets and preheat stay, and no empty row is left when no chip remains.

On `compact`, any value other than `none` adds a controls row (so the compact
layout becomes interactive).

The heater only accepts whole °C, so with Home Assistant in °F the target moves by 5 or 6 °F per press (one press is 3 °C).

### Statistics only

`show_main: false` keeps only the header (name and status badge) and the selected tiles. The big temperature, target, progress bar or dial, graphs, temperature stepper, presets, preheat control, chips, start button, door warning and start notices are all hidden, so `controls` does not also need to be `none`. It applies to `status-dashboard` and `thermostat-hero`; in `compact` it has no effect. A card without the main area keeps its layout when `remote_off_action` is `compact` or `compact_locked`, since it has no controls to lock. Set `show_status: false` as well to drop the status badge from the header, leaving only the name and the tiles, and `show_title: false` to drop the name too.

## Presets

When the Harvia integration has **climate presets** configured (v2.8.0+), the card shows a chip per preset. Tapping one applies that preset's temperature and duration. It does **not** start the heater (matching the integration's explicit-control design). The active preset is highlighted.

Presets are on by default; set `show_presets: false` to hide the chips. They never
appear when the integration has no presets configured, so the option is a no-op
in that case. Presets follow the same `controls` and remote-off gating as the
other interactive controls.

## Smart preheat

The integration's **smart preheat** (v2.8.0+) starts the heater so the sauna is
ready by a time you choose, using a learned heat-up model. Set
`show_preheat: true` to add the scheduling control:

- **Not scheduled**: a "ready by" time picker with a **Schedule** button. Editing the picker does not schedule the preheat; the chosen time is sent to the integration (`harvia_sauna.ready_at`) only when the Schedule button is used, and a past or incomplete selection is rejected.
- **Scheduled**: the target time and the computed heater start (with the date when it is not today), a note while the heating model is still learning, and a **Cancel** button (`harvia_sauna.cancel_preheat`).

It is off by default because it depends on the integration's preheat opt-in. When
the integration doesn't expose the schedule entity, the control stays hidden even
if enabled. The computed start time is also available as the `planned_start`
value in the [catalog](#value-catalog).

## Remote-off action

`remote_off_action` gates the card while a *start* is blocked and the sauna is
**off** (stopping a running sauna is never blocked). A start counts as blocked
when either:

- the mapped **"remote control allowed"** entity is **off** (Harvia's Fenix
  exposes one; for manual mapping, map your "remote start allowed" binary sensor), or
- the **door is open** - the card blocks the start, and a heater may refuse it
  too, depending on model and settings.

In every non-`none` mode the status pill swaps its icon for a **lock**, a visual cue that reads without hover (no tooltip or banner); the start button also shows the reason ("door open" / "remote start not allowed") on hover. With neither a `remoteAllowed` entity nor a `door` sensor present nothing changes, so the default is safe. Set `none` to opt out entirely.

| Value | While a start is blocked |
|-------|--------------------------|
| `disable_start` *(default)* | Disable just the start button (faded). |
| `compact` | Switch to the compact layout; start disabled. |
| `compact_locked` | Switch to compact; all controls disabled. |
| `hide_controls` | Remove the controls entirely, display-only. |
| `lock` | Disable all controls (stepper, chips and start). |
| `none` | Ignore, normal card. |

The `compact` modes use the card's `compact_slots` (falling back to the
defaults). A tidier alternative to hiding the whole card with a conditional card.

## Badge options

| Name | Type | Default | Description |
|------|------|---------|-------------|
| `type` | `string` | **Required** | `custom:sauna-badge`. |
| `name` | `string` | *(device name)* | Override label / aria text. |
| `integration` · `device_id` · `language` · `locale` | `string` | *(auto)* | As for the card. |
| `content` | `string` | `primary` | `primary` (status + temperature), `row` (several values), or `single` (one value). |
| `visual` | `string` | `chip` | `chip`, `icon`, `ring`, `ring_icon`, `ring_value`, or `value`. |
| `single_item` | entry | `current_temp` | The value shown when `content: single` (an item key or a custom sensor). |
| `items` | `array` | `[status, current_temp, humidity]` | The values shown when `content: row`. |
| `show_label` | `boolean` | `false` | Show each value's label. |
| `label_position` | `string` | `right` | `right` or `below` (when `show_label`). |
| `scale` | `number` | `1` | Overall size multiplier (any positive number; the editor slider offers 0.5-3). |
| `cooldown_target_temp` | `number` | *(25 °C)* | Temperature, in Home Assistant's unit, below which an off sauna shows Off instead of Cooling down, as for the card. |
| `cost_entities` | `object` | *(none)* | Cost sensors by figure, as for the card. See [Costs](#costs). |
| `session_entities` · `energy_entities` · `time_entities` · `average_period` | | | As for the card. |
| `cost_currency` · `show_cost_currency` · `cost_decimals` | | | As for the card. |
| `show_version` | `boolean` | `true` | Log a version banner to the browser console once on load. See [Advanced](#advanced). |
| `debug` | `boolean` | `false` | Emit verbose `console.debug` logging for diagnostics. See [Advanced](#advanced). |

## Advanced

Both the card and the badge expose two diagnostic options, grouped in a folded
**Advanced** section at the bottom of the visual editor. They are safe to leave
at their defaults.

| Name | Type | Default | Description |
|------|------|---------|-------------|
| `show_version` | `boolean` | `true` | On first load, print a styled version banner (`♨️ Sauna Card: version X.Y.Z`) to the browser console. Useful when reporting an issue. Set `false` to silence it. Omitting the option keeps it on, so existing cards keep logging. |
| `debug` | `boolean` | `false` | When on, the card/badge writes verbose `console.debug` lines (prefixed `[sauna-card]`) covering integration detection, service calls, and graph/session computation. Leave off for normal use. |

```yaml
type: custom:sauna-card
show_version: false   # don't log the version banner
debug: true           # verbose console.debug diagnostics
```

The editor also shows the running build version in the Advanced section, so you
can confirm which version is loaded without opening the console.

## Examples

Default card (auto-detected device):

```yaml
type: custom:sauna-card
```

A status dashboard with a custom tile list:

```yaml
type: custom:sauna-card
layout: status-dashboard
dashboard_tiles:
  - current_temp
  - target_temp
  - humidity
  - remaining
  - heating
  - steam
```

A read-only compact card showing status, temperature and the door:

```yaml
type: custom:sauna-card
layout: compact
controls: none
compact_slots:
  left: status
  mid: current_temp
  right: door
```

A statistics-only card: header and tiles only, no temperature, controls or graphs. Use one card like this for statistics and a normal one to run the sauna:

```yaml
type: custom:sauna-card
show_main: false
show_status: false
dashboard_tiles:
  - sessions_week
  - sessions_month
  - power
  - energy
  - total_hours
  - total_sessions
```

A gauge badge, and a labelled multi-value badge:

```yaml
# in a view's badges: list
- type: custom:sauna-badge
  visual: ring_value
- type: custom:sauna-badge
  content: row
  items: [current_temp, humidity, power]
  show_label: true
  label_position: below
```
