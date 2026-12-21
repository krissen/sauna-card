# Sauna costs

The card (and badge) can show costs for the sauna, both what a session would cost if it started now and what it has cost over a week, a month, a year, a rolling window or in total. The card must be provided with sensors that have the relevant data. This page gives an example of a complete set of cost sensors in Home Assistant. The example values (electricity price 0.85 kr/kWh, energy tax 0.40 kr/kWh, 25 % VAT, power fee 60 kr/kW, a sauna that raises the month's peak by 4.5 kW and an average session of 14 kWh) would obviously be replaced by your own.

The sensors could well be constructed in other ways. If you have suggestions for improvements, I'd love to hear them. File an issue and show how you've set it up.

In the examples, the helpers that hold settings keep an `initial` value, and Home Assistant applies it at every restart. Change those values in the YAML, not in the UI, since a UI change is lost when Home Assistant restarts. The running total has no `initial`, so it restores its last value instead.

| Sensor | What it is |
| --- | --- |
| `sensor.electricity_price_per_kwh` | Your price per kWh, as the sum of its parts. |
| `sensor.sauna_cost_total` | The running total cost, built from the energy meter and the price. |
| `sensor.sauna_cost_if_started_now` | What a session would cost if it started now. |
| `sensor.sauna_cost_month` | This month's cost, as your own sensor for the period. |

## 1. The price per kWh

A price is rarely one single number. The example defines the parts as helpers, a spot price, an energy tax and a VAT percentage, and one template sensor that adds them up: (0.85 + 0.40) × 1.25 = 1.5625 kr/kWh. If your contract has transfer fees or other parts, add another helper and include it in the same sum.

## 2. What a session would cost if started now

The estimate is the average session's energy times the price. With 14 kWh per session it is 14 × 1.5625 = 21.88 kr. A power fee is charged on the month's measured peak, and the sauna only raises that peak on the month's first session: adding 4.5 kW at 60 kr/kW makes that first session 270 kr more expensive, 291.88 kr in all. Later sessions in the same month show only 21.88 kr, because `sensor.sauna_cost_month` is no longer zero. The `sensor.sauna_cost_if_started_now` sensor has no `state_class`: it is a momentary estimate, not a meter, so it gets no statistics.

## 3. A total cost

The total is an accumulator. Every time the sauna's energy meter moves, the difference is priced and added to a helper, and a template sensor over that helper carries `state_class: total`. That state class is what makes Home Assistant keep long-term statistics for it, so the card can ask for a week, a month or a year of it.

The accumulator has two guards against a misbehaving energy meter:

- A decrease counts as zero. Nothing is ever subtracted.
- An increase far larger than the sauna could physically have drawn between the two readings is dropped. The cap is twice the maximum power times the hours between them, plus one meter step read from the meter's decimals, with a floor of a few seconds. The margin exists so a rounded meter, a coarse resolution or a draw slightly above the rated power is not mistaken for a meter jump: the guard is there to catch a meter that was replaced, reset or jumped, not to measure the power precisely.

The automation is triggered by the meter's own state change, which carries the old and the new reading with their timestamps, so no separate "last reading" helper is needed; it only runs when both readings are numbers. The consequence: consumption while Home Assistant is down, or while the meter is unavailable or unknown, is not counted. A queued mode makes sure an increase that arrives while the automation is still running is not lost.

The accumulator keeps four decimals and the visible sensor rounds to two, so small increments are not lost to rounding. The power fee from section 2 is added to the total once, together with the month's first priced consumption: `sensor.sauna_cost_month` is still zero at that moment and no longer zero afterwards, so a restart in the middle of the month cannot add it a second time (the utility meter restores its value). The month sensor is `unknown` until the utility meter has seen its first change: an unknown counts as a month without cost, while an unavailable one does not. Set the power fee to 0 to leave the surcharge out entirely.

The trigger points at `sensor.YOUR_SAUNA_ENERGY`, a placeholder for your sauna's own energy sensor. It must be a cumulative energy sensor that counts up in kWh: a Wh or MWh sensor is converted from its `unit_of_measurement`, and nothing else in the example reads it.

## 4. Your own sensor for a period

The card can aggregate any period from the total's statistics, so a month sensor is optional. Give one anyway when costs are corrected afterwards: a correction to the total shows up as a negative change in the period where it was made, and the card leaves a negative amount out. Your own sensor for the period can be corrected directly (or recalibrated), so it keeps showing a sensible number. The example makes `sensor.sauna_cost_month` with a `utility_meter` over the total; add one meter per period you want to own (weekly, monthly, yearly) and point the card at them in `cost_entities`.

## 5. In the card and the badge

Pick the sensors in the editor, or in YAML:

```yaml
type: custom:sauna-card
cost_entities:
  start: sensor.sauna_cost_if_started_now
  total: sensor.sauna_cost_total
  month: sensor.sauna_cost_month
dashboard_tiles:
  - cost_start
  - cost_week
  - cost_month
  - cost_year
  - cost_total
```

```yaml
type: custom:sauna-badge
content: row
items: [cost_start, cost_month]
cost_entities:
  start: sensor.sauna_cost_if_started_now
  total: sensor.sauna_cost_total
  month: sensor.sauna_cost_month
```

Nothing is shown for a figure until its sensor is chosen. `cost_week`, `cost_year`, `cost_7d` and the others need only `total`: the card reads them from the total's statistics and refreshes them as the total moves and when a new period begins. `cost_month` is one of the default dashboard tiles, but stays hidden until a cost sensor exists. The options (`cost_entities`, `show_start_cost`, `cost_currency`, `show_cost_currency`, `cost_decimals`) are documented in the [configuration reference](configuration.md#costs).

## 6. The complete package

The example is also a file you can download: [sauna_costs.yaml](examples/sauna_costs.yaml).

A package gathers configuration for several integrations in one file, and Home Assistant's [package documentation](https://www.home-assistant.io/docs/configuration/packages/) explains how to include it. To install the example:

1. Enable packages in `configuration.yaml`. The line belongs under `homeassistant:`; if you already have that section, add only the second line to it:

   ```yaml
   homeassistant:
     packages: !include_dir_named packages
   ```

2. Save the example as `packages/sauna_costs.yaml`.
3. Replace `sensor.YOUR_SAUNA_ENERGY` with your sauna's energy sensor, and the example values with your own.
4. Restart Home Assistant.
5. Choose the sensors in the card (section 5).

It needs nothing else: every helper it uses is defined here.

```yaml
# packages/sauna_costs.yaml
# Example values only: replace them with your own, and replace
# sensor.YOUR_SAUNA_ENERGY with your sauna's energy sensor.

input_number:
  electricity_spot_price:
    name: Electricity spot price
    min: 0
    max: 10
    step: 0.01
    initial: 0.85
    unit_of_measurement: "kr/kWh"
  electricity_energy_tax:
    name: Energy tax
    min: 0
    max: 10
    step: 0.01
    initial: 0.4
    unit_of_measurement: "kr/kWh"
  electricity_vat:
    name: VAT
    min: 0
    max: 100
    step: 1
    initial: 25
    unit_of_measurement: "%"
  sauna_average_session_energy:
    name: Average session energy
    min: 0
    max: 100
    step: 0.1
    initial: 14
    unit_of_measurement: "kWh"
  sauna_power_fee:
    name: Power fee
    min: 0
    max: 1000
    step: 1
    initial: 60
    unit_of_measurement: "kr/kW"
  sauna_power_increase:
    name: Sauna peak power
    min: 0
    max: 30
    step: 0.1
    initial: 4.5
    unit_of_measurement: "kW"
  # The heater's rated maximum, used only to recognise impossible meter
  # jumps: the cap is deliberately generous (see section 3).
  sauna_max_power:
    name: Sauna maximum power
    min: 0
    max: 30
    step: 0.1
    initial: 9
    unit_of_measurement: "kW"
  sauna_cost_accumulator:
    name: Sauna cost accumulator
    min: 0
    max: 10000000
    step: 0.0001
    mode: box
    unit_of_measurement: "SEK"

template:
  - sensor:
      - name: "Electricity price per kWh"
        unique_id: electricity_price_per_kwh
        unit_of_measurement: "SEK/kWh"
        state: >-
          {% set spot = states('input_number.electricity_spot_price') | float(0) %}
          {% set tax = states('input_number.electricity_energy_tax') | float(0) %}
          {% set vat = states('input_number.electricity_vat') | float(0) %}
          {{ ((spot + tax) * (1 + vat / 100)) | round(4) }}
      - name: "Sauna cost total"
        unique_id: sauna_cost_total
        unit_of_measurement: "SEK"
        device_class: monetary
        state_class: total
        state: "{{ states('input_number.sauna_cost_accumulator') | float(0) | round(2) }}"
      - name: "Sauna cost if started now"
        unique_id: sauna_cost_if_started_now
        unit_of_measurement: "SEK"
        device_class: monetary
        state: >-
          {% set price = states('sensor.electricity_price_per_kwh') | float(0) %}
          {% set energy = states('input_number.sauna_average_session_energy') | float(0) %}
          {% set power_fee = states('input_number.sauna_power_fee') | float(0) %}
          {% set power = states('input_number.sauna_power_increase') | float(0) %}
          {% set first_session = states('sensor.sauna_cost_month') | float(0) <= 0 %}
          {{ (energy * price + (power * power_fee if first_session else 0)) | round(2) }}

utility_meter:
  sauna_cost_month:
    source: sensor.sauna_cost_total
    cycle: monthly

automation:
  - id: sauna_cost_accumulate
    alias: "Sauna: accumulate cost from the energy meter"
    mode: queued
    triggers:
      - trigger: state
        entity_id: sensor.YOUR_SAUNA_ENERGY # replace with your sauna's energy sensor
        not_from: ["unavailable", "unknown"]
        not_to: ["unavailable", "unknown"]
    conditions:
      - condition: template
        value_template: >-
          {{ trigger.from_state.state | is_number
             and trigger.to_state.state | is_number }}
    actions:
      - action: input_number.set_value
        target:
          entity_id: input_number.sauna_cost_accumulator
        data:
          value: >-
            {% set raw = trigger.to_state.state %}
            {% set unit = trigger.to_state.attributes.unit_of_measurement %}
            {% set factor = 0.001 if unit == 'Wh' else 1000 if unit == 'MWh' else 1 %}
            {% set decimals = (raw.split('.')[1] if '.' in raw else '') | length %}
            {% set step = (10 ** (0 - decimals)) * factor %}
            {% set old = trigger.from_state.state | float(0) * factor %}
            {% set new = raw | float(0) * factor %}
            {% set elapsed = [ (trigger.to_state.last_changed - trigger.from_state.last_changed).total_seconds() / 3600, 5 / 3600 ] | max %}
            {% set plausible = 2 * (states('input_number.sauna_max_power') | float(9)) * elapsed + step %}
            {% set d = new - old %}
            {% set delta = d if d > 0 and d <= plausible else 0 %}
            {% set price = states('sensor.electricity_price_per_kwh') | float(0) %}
            {% set month = states('sensor.sauna_cost_month') %}
            {% set first_session = month != 'unavailable' and month | float(0) <= 0 and delta > 0 %}
            {% set surcharge = states('input_number.sauna_power_increase') | float(0) * states('input_number.sauna_power_fee') | float(0) if first_session else 0 %}
            {{ (states('input_number.sauna_cost_accumulator') | float(0) + delta * price + surcharge) | round(4) }}
```

## Starting values

A cost total created with a starting value, say 900 kr on 10 November, is recorded by Home Assistant as 0 in its first hour and 900 in the next. The whole amount is booked on the hour the sensor was created, so any period that includes that hour, such as November in the statistics table, counts it as that period's cost.

The card does not guess a corrected number. In the statistics table the cell keeps its value and says when the statistics began, for example `since Nov 10`. To correct the figure itself, open Developer tools > Statistics, find the total, choose Adjust sum, pick the hour where the sum jumps (the one after the first, which holds 0) and set that hour's change to what was really used.

## Good to know

- **Entity ids.** The template sensors' entity ids come from their names (`Sauna cost total` becomes `sensor.sauna_cost_total`), which is what the card examples refer to.

- **Statistics lag.** Home Assistant writes statistics every few minutes, so a period can trail the total right after a session. The card keeps asking in the background and catches up by itself.
- **Corrections.** When an invoice correction lowers the total, the period where it lands can turn negative. A negative amount is never shown as a cost: the figure has no value (see [When a tile has no value](configuration.md#when-a-tile-has-no-value)). Your own sensor for the period (section 4) is the way to keep a corrected number visible.
- **Restarts.** Cost sensors created by a script may be missing right after a restart. Their figures have no value until they exist again (see [When a tile has no value](configuration.md#when-a-tile-has-no-value)), and come back without reloading the card.
- **Missing is not zero.** An unavailable, unknown or unreadable sensor has no value, so the row follows your `empty` choice (see [When a tile has no value](configuration.md#when-a-tile-has-no-value)). A real zero, a month without any sauna, is shown as 0.
- **Currency.** The amount uses the card's language and the sensor's unit when it is an ISO code (`SEK` becomes `25 kr` in Swedish). Free text is shown after the number. Hide the currency or set the number of decimals if you like.

## References

- [Packages](https://www.home-assistant.io/docs/configuration/packages/)
- [Template integration](https://www.home-assistant.io/integrations/template/)
- [Utility meter](https://www.home-assistant.io/integrations/utility_meter/)
- [Input number](https://www.home-assistant.io/integrations/input_number/)
- [Automation YAML](https://www.home-assistant.io/docs/automation/yaml/)
- [Card configuration](configuration.md#costs)
