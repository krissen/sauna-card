# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [0.5.1] - 2026-12-27

### Fixed
- **The heater is chosen before a sauna sensor.** From version 2.11.0b18 the Harvia integration adds a MyHarvia Smart Sauna Sensor as a device of its own. A card without a chosen device could then show the sensor instead of the heater. The sensor can still be chosen in the editor.

## [0.5.0] - 2026-12-27

### Added
- **15 more languages.** The card and the badge now speak the same 19 languages as the Harvia integration: Czech, Danish, Dutch, Estonian, French, Hungarian, Italian, Japanese, Korean, Norwegian Bokmål, Polish, Portuguese (Brazil), Russian, Simplified Chinese and Spanish join English, Finnish, German and Swedish. The new translations use the integration's own wording as their base and have not been read by native speakers yet. Refs #66.
- **Cooling down after the sauna is turned off.** The status badge, the `status` tile and the badge now show Cooling down (Svalnar, Jäähtyy, Kühlt ab) while an off sauna is still above the cooldown limit, and Off once it has cooled. The limit is the cooldown graph's: `cooldown_target_temp`, else the one the card works out for the graph, else 25 °C. It works without the graph and after a page reload, ends 24 hours after the pass ended, and the badge takes `cooldown_target_temp` too (in its editor as well). The sauna still counts as off, so controls and the remaining time tile (session length) behave as before. Refs #83.
- **Tiles that keep their place.** A tile entry can now choose what happens when it has no value: show another value that makes sense (`alternative`), a dash, or hide. Write it as an object in YAML (`{ item: cost_month, empty: dash }`, or `empty: dash|hide` on a custom sensor) or pick it per row in the editor. In your own lists a row without a value shows its alternative when it has one and a dash otherwise; the default list shows an alternative when it has one and hides the rest. The remaining time tile shows the session length while the sauna is off. Refs #77, #76.
- **Choose which control buttons to show.** The new `buttons` option lists the control chips to show (`power`, `light`, `fan`, `steamer`), per card, in the editor and in YAML. Leaving it out shows every button the sauna has, an empty list shows none, and the start button, temperature controls, presets and preheat stay. Refs #73.
- **Month-by-month table.** A new `table` option shows one row per month with sessions, consumption and cost by default (cost per session and sauna time can be added), newest first and the current month marked as partial. It reads the same sources as the tiles for each figure, in one recorder call, and leaves out a column with no data. `table_length` (5 months by default) and `table_columns` choose the window and the columns. Refs #58.
- **Week-by-week view of the statistics table.** `table_period: week` turns the table into weeks (four by default, this week included; `table_length` changes it) with the same columns and sources as the month view, newest first, the current week marked as partial, and the week boundary from Home Assistant's calendar. The month view stays the default. Refs #72.
- **Average session and the last session.** `average_length`, `average_energy` and `average_cost` show the average per session over one period per card (`average_period`, the whole history by default), computed only over the time where both the session count and the summed figure have statistics, with that window's start given when it is shorter than the period. `last_session_start`, `last_session_end` and `last_session_cost` describe the most recent session, from the history when it is kept and otherwise from the hour the session counter last increased, marked `~`, with the cost shown only once the statistics can cover the session's end. Refs #56.
- **Own counters for sessions, energy and sauna time.** `session_entities`, `energy_entities` and `time_entities` point any period at your own sensor, like `cost_entities`: an own sensor wins over the integration, an own total feeds the periods from its statistics, and once an own total is chosen nothing from the integration is mixed in. New sauna time items (`time_today`, `time_week`, `time_month`, `time_year`, `time_7d`, `time_30d`, `time_365d`, `time_total`) show the time as `45 min` or `4 h 30 min`. [Sauna visits and sauna time](docs/own-counters.md) has a ready-made set of counter sensors. Refs #56.
- **Heat-up forecast.** While heating, the graph now predicts when the sauna will be ready: the axis runs from the session start to the estimated ready time, with a now marker, clock times and a dashed straight forecast line. Early in a session the heater's own warm-up time is used, later the live ETA, and the card's text, the graph and the badge share the same rule. When the integration's learned `estimated_heat_up_time` sensor has a value, the forecast uses it from the first minute. Turn it off with `show_heatup_forecast: false`. Refs #50.
- **Any sensor as a tile or badge value.** Tile lists (and the badge's single item) take `{entity, name?, icon?}` next to the catalog keys, so a card can show values it does not know about, such as an electricity price, under its own name and icon. The value uses Home Assistant's own formatting, and only a missing, unavailable or unknown entity is hidden. A new `show_tile_icons` option puts an icon on every tile, ordinary and custom alike. Refs #57.
- **Session length without heat-up.** Set the new `include_heat_up` option to `false`, per card and badge, to leave the heat-up out of the last-session and longest-session lengths: `heat_up_time` is subtracted, never below zero, and the value is marked `~` (approximate). The default is unchanged. Refs #52.
- **Statistics-only cards.** A new `show_main` option (on by default) hides the main area: the big temperature, target, progress bar or dial, graphs and every control. Only the header and the selected tiles remain, so one card can run the sauna while another shows statistics. It has no effect in the compact layout. `show_status: false` also hides the status badge in the header. Refs #54.
- **Session counts per period.** The card and badge can show sauna visits for today, this week, this month, this year, the last 7, 30 and 365 days, and in total (`sessions`, `sessions_week`, `sessions_month`, `sessions_year`, `sessions_7d`, `sessions_30d`, `sessions_365d`, `sessions_total`). Everything but today and this week is read from the records sensor's recorder statistics, so it covers visits since statistics began for that sensor (also before this release) and survives it starting over from zero, and the total prefers the integration's lifetime counter. `sessions_week` replaces `sessions` in the default dashboard tiles, and the old `records` item keeps working as `sessions_total`. Refs #51.
- **Energy per period.** The card and badge can show the heater's energy use this week, this month, this year, the last 7, 30 and 365 days, and in total (`energy_week`, `energy_month`, `energy_year`, `energy_7d`, `energy_30d`, `energy_365d`, `energy_total`). The figures come from the energy sensor's recorder statistics, requested in kWh so a sensor in Wh or MWh reads correctly, and `energy` keeps its behaviour. Refs #56.
- **Sauna costs.** The card and badge can show what the sauna costs: the cost if a session started now (on the start button by default), the total, and this week/month/year or the last 7/30/365 days. Every amount comes from sensors you choose in `cost_entities`; periods without their own sensor are aggregated from the total sensor's recorder statistics. Cost values are ordinary items in the shared catalog (`cost_start`, `cost_month`, …), so they work in every layout and in the badge. Missing or unreadable values are left out, never shown as 0, and a negative correction is left out too. `cost_month` joins the default dashboard tiles, hidden until a cost sensor is chosen. Currency, decimals and currency visibility are configurable, and [docs/sauna-costs.md](docs/sauna-costs.md) has a complete example for building the sensors. Refs #55.
- **Hide the title.** The new `show_title: false` hides the name in the header. With `show_status: false` too, the whole header row is left out.
- **Date and number format per card.** The new `locale` option, in the card and the badge, chooses how dates, times and numbers are written (`en-GB`, `sv-FI`), when it should differ from your Home Assistant profile. In the editor it sits next to the language, in a new panel, *Language and region*, above Advanced.
- **Target temperature of a planned preheat.** The smart preheat now shows the temperature it will heat to. It is fixed when the preheat is scheduled, so it can differ from the target on the card. This needs version 2.11.0b18 or later of the Harvia integration.
- **Fahrenheit support.** The card and badge now show temperatures in the unit set in Home Assistant, and the target steps by about 5 °F. Starting a session with Home Assistant set to °F could previously request a higher temperature than the one shown. Refs #41, thanks to @jcotney for the report.

### Changed
- **Dashes instead of disappearing tiles.** A card with its own tile list (`dashboard_tiles`, `hero_items`, or a compact slot you set) now shows a dash for a tile that has no value, where the tile used to be left out; the default list and the default compact slots show a row's alternative when it has one and hide it otherwise. Set `empty: hide` on a row (or choose *Hide* in the editor) to get the old behaviour back.
- **Renamed table options (beta1).** In YAML, `month_table` is now `table`, `month_table_months` is `table_length` and `month_table_columns` is `table_columns` (`table_period` chooses months or weeks). The old names are not read.
- **A tidier editor.** The card editor keeps the name, source, device and layout at the top and groups the rest in panels like Home Assistant's own editors: Content (unfolded), Controls, Graphs, Statistics, Costs, Own sensors and Advanced. The sensor mapping sections are folded until you open them, and a panel stays open while you edit in it. The badge editor follows the same layout. No options were removed and saved configurations are unchanged. Refs #75.
- **Language corrections.** The Finnish and German texts are more idiomatic: the idle state is Toimeton, the last session is Viimeisin saunominen, the ETA reads Lämpenee, and German says Kostenposten, Ein/Aus, Stunden gesamt and hyphenated relay labels. Three unused translation keys were removed. Refs #56.
- **Label wording.** The session labels now use one word per language: pass in Swedish, Saunagang in German and saunominen in Finnish, the last session's peak label says what it measures, and the door text no longer promises that every heater refuses a start with the door open. Refs #56.
- **Heads-up for Fahrenheit users:** `cooldown_target_temp` is now read in Home Assistant's unit. If you use °F and have set it in °C, convert it: 25 becomes 77. Nothing changes if you use °C.

### Fixed
- **Cost of the last session.** The cost could leave out up to the first hour of a session that started just after the hour, for example at 16:00:01. It now covers the whole session, also when the cost sensor is only recalculated once an hour.
- **Turning off.** When the sauna is turned off, the card and the badge now say Turning off… until the heater confirms it, and then Off. Before, they kept showing Heating or Ready, sometimes for minutes, because the integration's heating signal only follows with the heater's next report. Once the power switch is off and the heater draws no power, a heating signal left from before the stop no longer counts. With version 2.10.0 or older of the Harvia integration, or without a power reading, the card waits for the heating signal, and if that still reports heating after six minutes, the card shows the sauna as on again. A stop near the target temperature could also leave the card on Ready for up to ten more minutes, which no longer happens.
- **Power sensors in kW.** A manually mapped power sensor in kW now counts as a sign that the sauna is on. Before, its value was compared as if it were in W.
- **Preheat times that are not planned.** From version 2.11.0b13 the Harvia integration can keep a date in *Next session* without planning a preheat. The card no longer shows such a time as a scheduled preheat.
- **Date of a planned preheat.** The ready time and the start time of a smart preheat, and the `planned_start` item, now show the date too when it is not today. Before, a preheat planned for tomorrow looked like one for today.
- **Editor fields show their defaults.** Layout, controls, language, average period and cost decimals (and the badge's content, appearance, label position and size) no longer show blank on a new card, and an edit no longer writes `remote_off_action` or any other default into the configuration. Choosing a default leaves the option out, as for the other options. The badge editor lists the values the badge shows while none are chosen. Refs #75.
- **Starting values in the statistics table.** When a column's statistics begin inside a month or week, such as a counter created with a starting value, the cell keeps its value and says when the statistics began (`since Nov 10`) instead of passing for a whole, comparable period. Own period sensors are never marked. The documentation for own counters and costs explains starting values and how to correct them in Home Assistant. Refs #79.
- **Number format.** Numbers now follow the user's number format from Home Assistant (language, system, comma decimal, decimal comma, quote decimal, space comma or none) in the tiles, the badge, temperatures, the trend, the costs and the start button's cost, instead of always a dot decimal. Large numbers gain their thousands separator too. Refs #56.
- **Clock and date format.** Times and dates now follow the user's time format (12 or 24 hours) and time zone from Home Assistant, in the ready time, the graph axis and now marker, the last session's start and end, and the average's date, instead of the browser's or a mix of them. Refs #50, #56.
- **Energy, power and time units.** Every energy, power and duration unit Home Assistant allows is now read correctly (an energy sensor shows in kWh, a power sensor in W, a duration in minutes or hours), everywhere the card reads them. A sensor with a unit Home Assistant does not know, such as `minutes` instead of `min`, is left out instead of being shown as if it had the right one. Refs #56.
- **Section view sizing.** The card now reports an automatic grid height, so in Home Assistant's section view it is as tall as its content and no longer overlaps the card below. Refs #54.
- **Heat-up graph axis.** After a reload, or for a session started from the app or the device panel, the graph's axis could start up to two hours before the session because the session start was unknown. The start is now read from the running entity's history, and the axis never starts before the last continuous warm-up. Refs #50.
- **Smart preheat confirmation.** Choosing a date or time could start the preheat directly; now the Schedule button is required. Refs #42, thanks to @g33km4n for the report and the fix.
- **Smart preheat feedback.** Scheduling or cancelling a preheat now shows that the request is being processed (the button reads *Scheduling…* / *Cancelling…*) instead of the requested time as if the entity had confirmed it. The wait ends by itself, within 30 seconds: a late confirmation of the same request clears the warning that it was not confirmed, an unrelated state change leaves it, and a card that is detached and re-attached no longer stays in the waiting state. After a successful request the card asks Home Assistant to refresh the schedule entity at once instead of waiting for the integration's next poll. A missing or unavailable schedule entity is never taken for an empty one, and a time that has already passed counts as no schedule. Refs #74.

## [0.4.1] - 2026-11-05

### Fixed
- **Home Assistant 2026.11: editor toggle labels.** HA 2026.11 removed
  `ha-formfield`, so the labels of the *Log version to console* and *Debug
  logging* toggles in the card and badge editors no longer rendered. The toggles
  now render through `ha-form`, which shows their labels on every supported HA
  version.
- **Home Assistant 2026.11: card-picker suggestion for the Harvia update
  entity.** The built-in Marketplace, which replaces HACS in 2026.11, moves the
  repository update entity to the `marketplace` platform and serves its icon
  from the local brands API. The card is again suggested for that entity, on
  both the Marketplace and HACS.

### Changed
- **Installation docs** describe the Marketplace for HA 2026.11+ (with a My
  Home Assistant button), with the HACS steps kept for 2026.10 and older.

## [0.4.0] - 2026-06-16

### Fixed
- **App-started sessions no longer flicker to off while holding temperature.**
  Follow-up to the #33 heat-up fix. For a session started from the Harvia app the
  integration leaves the power switch, climate mode and the per-session `ready`
  latch off; during the steady-state hold the heater PID-cycles, so `heat_on` and
  the power-draw sensor also drop to off/0 in the gaps between pulses. In those
  gaps every signal the card derives on/off from is quiet, so the card (and badge)
  could blip to **off** mid-session: the power chip flipped off, the graph started
  a spurious cool-down, and the button offered to start a session already running.
  A hold-phase running latch now bridges these brief quiet gaps once a session is
  recognized as running near target, releasing on a sustained off (grace expiry),
  a real cool-down, or an explicit stop. Stopping from the card, the app, or the
  physical switch is reflected promptly, and a stop on one surface is mirrored to
  the card and badge together.

## [0.3.0] - 2026-06-15

### Changed
- **Whole-session graph and cool-down robustness.** The whole-session two-tone
  arc (`cooldown_include_heatup`) is now **on by default**, so a session shows the
  rising heat-up and falling cool-down as one curve. The cool-down now
  **reconstructs after a page reload out of the box**: the target temperature is
  taken from the session's start (ambient) temperature, falling back to 25 °C when
  that isn't known, instead of requiring `cooldown_target_temp`. The editor's
  graph and "tap for more info" toggles now correctly show their **on** defaults
  (they were rendered off when the keys were absent, even though the features were
  active).
- **Open door blocks start.** An open door now engages the same treatment as a
  remote-off block (lock pill, dimmed/locked/hidden controls per
  `remote_off_action`, reason on hover) instead of only warning after a failed
  start attempt — the heater refuses to start with the door open. Stopping a
  running sauna is never blocked.

### Fixed
- **Sessions started outside the card are now recognized.** Starting the sauna
  from the Harvia app (or any path that doesn't flip the power switch) left the
  card showing the sauna as **off** and drawing a **cool-down** curve while it
  was actually heating, with the start button still offering to start and the
  power chip reading off. On/off is now derived from every reliable signal —
  power switch, climate mode, the `heat_on` binary sensor and real power draw —
  as a single source of truth shared across the card and badge. So an
  app-started session shows **heating**, the button becomes **stop** (and stops
  the session), and the power chip reads **on**. The remaining-time tile, which
  the integration only counts down for sessions it starts itself, now falls back
  to the derived "ready in N min" while heating instead of a misleading **0 min**
  (and hides when no estimate is available). See
  [Troubleshooting](docs/troubleshooting.md#the-sauna-is-on-but-the-card-shows-it-as-off-or-cooling-down).

### Added
- **ha-harvia-sauna v2.8.0 support.** New value-catalog items for the statistics
  and connectivity sensors (`sessions_week`, `last_session_energy`, `records`
  with `record_max_temp`/`record_duration`, `cloud_connection`, `ready_at`,
  `planned_start`) and the `ambilight` switch. The ready-ETA now prefers the
  integration's live `time_to_ready` sensor and the latched `ready` binary sensor,
  falling back to the local temperature-trend estimate when those aren't available.
- **Climate presets** (`show_presets`, default on). When the integration exposes
  climate presets, the card shows a chip per preset; tapping one applies its
  temperature and duration without starting the heater. Hidden automatically when
  no presets are configured.
- **Smart preheat** (`show_preheat`, default off). A scheduling control that
  starts the heater so the sauna is ready by a chosen time
  (`harvia_sauna.ready_at` / `cancel_preheat`), showing the computed start time and
  the heating model's calibration state.
- **Remote-off action** (`remote_off_action`, default `disable_start`). Choose
  what the card does while the mapped "remote control allowed" entity is off (and
  the sauna is off, so a start is what's blocked): `disable_start` (disable just
  the start button), `lock` (disable all controls), `hide_controls` (display-only),
  `compact` (switch to the compact layout, start disabled) or `compact_locked`
  (compact, all controls disabled); `none` opts out. In every active mode the
  status pill swaps its icon for a lock — a visual cue that reads without hover
  (no tooltip or banner). The default only engages when a remote-allowed entity
  exists and reads off (Harvia exposes one; map a `remoteAllowed` binary sensor
  manually), so it's safe out of the box. A tidier alternative to hiding the whole
  card.
- **Advanced editor section: version banner and debug logging.** The card and
  badge editors now have a folded **Advanced** section at the bottom with two
  diagnostics. *Log version to console* (`show_version`, on by default) prints a
  styled version banner (`♨️ Sauna Card: version X.Y.Z`) to the browser console
  once on load; omitting the option keeps it on, so existing cards keep logging.
  *Debug logging* (`debug`, off by default) emits verbose `console.debug` lines
  (prefixed `[sauna-card]`) across integration detection, service calls and
  graph/session computation. For the manual adapter it also flags each entity
  you mapped that can't be used: a non-numeric value where a number is expected
  (e.g. a pollen sensor mapped as temperature), an unavailable entity, or an
  entity_id that no longer exists. The section also shows the running build
  version. See [Configuration → Advanced](docs/configuration.md#advanced).
- **Manual entity mapping — use the card with any sauna, not just Harvia.** A new
  source mode (`integration: "manual"`) lets you point the card at your own Home
  Assistant entities: a `climate` entity plus whatever switches and sensors you
  have. Built for DIY / KNX / non-Harvia saunas. In the visual editor, choose
  **Custom mapping** under *Source*, then tick each type your sauna has and pick
  (or type) the entity for it — the list is foldable and sits right under the
  source picker. The card shows what you map and hides the rest. Controls work
  generically: the temperature stepper uses `climate.set_temperature`, the power
  button switches the mapped power entity (or the `climate` entity itself when no
  separate power switch is mapped, so a single `climate` entity gives you on/off),
  and toggle chips use `homeassistant.toggle`, so a light/fan can be a `switch`,
  `light`, `fan` or `input_boolean` entity. The companion badge supports manual
  mapping too. See
  [Integrations and compatibility](docs/integrations.md#manual-mapping).

## [0.2.0] - 2026-06-08

### Added
- **Tap a value to open more-info.** Read-only displays on the card — the metric
  tiles, the compact slots, the big current-temperature number, the status badge,
  and the static target temperature — are now tappable (and keyboard-operable)
  and open Home Assistant's standard more-info dialog for the underlying entity.
  Interactive controls (power toggle, temperature stepper, switch chips) keep
  their behaviour. Turn it off with `tap_more_info` (on by default).
- **Heatup / cooldown temperature graph.** While the sauna is heating, the main
  temperature area becomes a live curve rising toward the target; after a session
  is switched off it becomes a falling curve cooling back toward room temperature
  (over as long as it takes — up to a day). The graph only appears during these
  transitions and steps aside the rest of the time, so the rest of the card never
  moves. The curve is backfilled from Home Assistant's recorder, so it covers the
  whole session. Two independent toggles (`show_heatup_graph`,
  `show_cooldown_graph`, both on by default) turn each curve on or off.
- **Cooldown target temperature** (`cooldown_target_temp`, °C). The temperature
  the cooldown tracks toward — roughly room temperature. When set it's the
  cooldown baseline, and it lets the cooldown be **reconstructed from the recorder
  after a page reload**: if the sauna is off but still warm and was last switched
  off within the past day, the falling curve is rebuilt and shown.
- **Whole-session arc** (`cooldown_include_heatup`, off by default). Extends the
  cooldown curve back over the heatup so a single two-tone curve shows the entire
  session — the rising part in the heat colour, the falling part in the cooldown
  colour.
- **Time axis** under the graph — start / middle / end clock times — so a
  multi-hour cooldown is easy to read.

### Changed
- **Faster rendering on large installs.** Device detection and entity-id
  resolution are now scanned once per entity-registry change instead of on every
  render, so dashboards with many entities update with noticeably less work each
  state tick. No behaviour change — device renames still show immediately.

### Fixed
- **Even spacing around the controls.** In the thermostat-dial and compact
  layouts the temperature stepper and the control chips sat flush against each
  other; they now get the same breathing room as the status dashboard.

## [0.1.1] - 2026-06-06

### Added
- **Start feedback when a session can't start.** If a start is refused — most
  often because the door is open — the card now says so instead of the controls
  silently blinking back to off: a notice appears the moment you press start with
  the door open, and a short grace later if the start otherwise didn't take.
- **The card is offered for every Harvia entity in the card picker**, not just
  the thermostat — sensors, binary sensors, numbers, and the integration's update
  entity. This includes the HACS update entity (the one that shows when you search
  "harvia"), which now pre-fills the right sauna device.

### Fixed
- **Heating "ready in" estimate now counts down.** It previously showed the
  integration's `heat_up_time` sensor, which is a static value (unchanged even
  while the sauna is off), so it never decreased. The estimate is now derived from
  the temperature trend — the `temp_trend` sensor when enabled, otherwise from the
  card's own observed temperature — and shrinks as the sauna heats.

## [0.1.0] - 2026-06-05

First release — the card and badge show and control Harvia sauna heaters,
theme-first, multilingual (sv/fi/en/de) and fully configurable.

### Added
- **Badge** (`sauna-badge` + editor, `window.customBadges`). A compact companion
  for dashboard badge rows: six appearances (icon+value chip, icon, value, and
  three gauge variants), three content modes (status+temperature, a single
  chosen value, or several), an optional label, a size scale, the door-open
  warning, and tap-to-more-info. Built on the card's adapter pipeline.
- **Full value catalog** — every value the `ha-harvia-sauna` integration exposes
  is normalized into `SaunaState` and offered as a selectable item (44 in total,
  including diagnostics such as relay counters, probe temperatures, totals,
  status codes and the safety/screen-lock binaries). Items hide when their
  entity is absent or disabled.
- **Configurable content per layout.** Choose what each layout shows, saved per
  layout:
  - `dashboard_tiles` / `hero_items` — ordered, reorderable tile lists (drag or
    ▲▼) edited in a custom editor section, with reset per section and a
    whole-content reset.
  - `compact_slots` — left / middle / right, each an item, the device name, or
    nothing.
- **`controls` option** (`none` / `power` / `power+temp`, default `power+temp`)
  governing the interactive elements across layouts; makes the compact layout
  controllable.
- **Visual editor** for the card and badge (`ha-form` plus the custom tile/slot
  sections); localized in sv/fi/en/de.
- **Card-picker suggestion** on Home Assistant 2026.6+ for Harvia climate entities.

### Changed
- The `harvia_sauna` ready-ETA now prefers the integration's native
  `heat_up_time` sensor (enabled by default), falling back to a
  temperature-trend estimate; a zero reading is treated as "not yet known".

### Fixed
- The status-dashboard reserves the progress-bar and ETA space, so starting or
  stopping a session no longer makes the card jump.

## [0.0.1] - 2026-06-04

Internal bootstrap milestone (tag only — the first GitHub release will be
`0.1.0-beta1`). No sauna functionality yet.

### Added
- Project scaffold: repository, MIT license, HACS manifest, and development roadmap.
- Build toolchain: TypeScript (strict) + Lit 3 + Vite, single-file bundle
  (`dist/sauna-card.js`) with git-tag version injection.
- Quality tooling: Vitest (jsdom), ESLint (typescript-eslint), Prettier.
- CI (`ci.yml`): typecheck, lint, test and build. Release workflow (`release.yml`)
  builds, attaches the bundle, and enforces HACS plugin validation at release time.
- Placeholder `<sauna-card>` element registered with Home Assistant's card picker.
