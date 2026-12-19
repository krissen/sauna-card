# Sauna costs

The card and the badge can show what the sauna costs: what a session would cost if it started now, and what it has cost over a week, a month, a year, a rolling window or in total. They never compute a cost from energy and a price themselves. Every amount comes from a sensor you choose, so the numbers follow your own electricity contract, corrections and invoicing.

This page builds one complete set of cost sensors in Home Assistant, as a single package. The example values (electricity price 0.85 kr/kWh, energy tax 0.40 kr/kWh, 25 % VAT, power fee 60 kr/kW, a sauna that raises the month's peak by 4.5 kW and an average session of 14 kWh) only make the package run. Replace them with your own.

The helpers that hold settings keep an `initial` value, and Home Assistant applies it at every restart. Change those values in the YAML, not in the UI: a UI change is lost when Home Assistant restarts. The meter and the running total have no `initial`, so they restore their last value instead.

| Sensor | What it is |
| --- | --- |
| `sensor.electricity_price_per_kwh` | Your price per kWh, as the sum of its parts. |
| `sensor.sauna_energy_total` | The sauna's energy meter (here a helper, so the package runs anywhere). |
| `sensor.sauna_cost_total` | The running total cost, built from the energy meter and the price. |
| `sensor.sauna_cost_if_started_now` | What a session would cost if it started now. |
| `sensor.sauna_cost_month` | This month's cost, as your own sensor for the period. |

## 1. The price per kWh

A price is rarely one number. The package defines the parts as helpers, a spot price, an energy tax and a VAT percentage, and one template sensor that adds them up: (0.85 + 0.40) × 1.25 = 1.5625 kr/kWh. If your contract has transfer fees or other parts, add another helper and include it in the same sum.

## 2. What a session would cost if started now

The estimate is the average session's energy times the price. With 14 kWh per session it is 14 × 1.5625 = 21.88 kr. A power fee is charged on the month's measured peak, and the sauna only raises that peak on the month's first session: adding 4.5 kW at 60 kr/kW makes that first session 270 kr more expensive, 291.88 kr in all. Later sessions in the same month show only 21.88 kr, because `sensor.sauna_cost_month` is no longer zero. The `sensor.sauna_cost_if_started_now` sensor has no `state_class`: it is a momentary estimate, not a meter, so it gets no statistics.

## 3. A total cost that only grows

The total is an accumulator. Every time the sauna's energy meter moves, the difference is priced and added to a helper, and a template sensor over that helper carries `state_class: total`. That state class is what makes Home Assistant keep long-term statistics for it, so the card can ask for a week, a month or a year of it.

Two guards keep the accumulator honest when the energy meter misbehaves, for example after a restart:

- A decrease counts as zero. Nothing is ever subtracted.
- An increase larger than the sauna could physically have drawn since the last reading is dropped. The cap is the sauna's maximum power times the hours elapsed, with a floor of a few seconds.
- On Home Assistant start, the last reading is re-seeded from the meter, so a jump across the restart is never priced. The automation only runs while the meter reads a number, both as it was and as it became, so an unavailable meter is never stored as a last reading of 0.

The accumulator keeps four decimals and the visible sensor rounds to two, so small increments are not lost to rounding. The power fee from section 2 is added to the total once, together with the month's first priced consumption: `sensor.sauna_cost_month` is still zero at that moment and no longer zero afterwards, so a restart in the middle of the month cannot add it a second time (the utility meter restores its value). Set the power fee to 0 to leave the surcharge out entirely.

In a real installation `sensor.sauna_energy_total` is your sauna's own energy sensor. The package defines it over a helper so it runs on any test system: move `input_number.sauna_energy_meter` to simulate consumption.

## 4. Your own sensor for a period

The card can aggregate any period from the total's statistics, so a month sensor is optional. Give one anyway when costs are corrected afterwards: a correction to the total shows up as a negative change in the period where it was made, and the card leaves a negative amount out. Your own sensor for the period can be corrected directly (or recalibrated), so it keeps showing a sensible number. The package makes `sensor.sauna_cost_month` with a `utility_meter` over the total; add one meter per period you want to own (weekly, monthly, yearly) and point the card at them in `cost_entities`.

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

Copy this into `packages/sauna_costs.yaml` (with `packages: !include_dir_named packages` in `configuration.yaml`) and restart. It needs nothing else: every helper it uses is defined here.

```yaml
# packages/sauna_costs.yaml
# Example values only: replace them with your own.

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
  sauna_max_power:
    name: Sauna maximum power
    min: 0
    max: 30
    step: 0.1
    initial: 9
    unit_of_measurement: "kW"
  sauna_energy_meter:
    name: Sauna energy meter
    min: 0
    max: 1000000
    step: 0.001
    unit_of_measurement: "kWh"
  sauna_energy_last:
    name: Sauna energy, last reading
    min: 0
    max: 1000000
    step: 0.001
    unit_of_measurement: "kWh"
  sauna_cost_accumulator:
    name: Sauna cost accumulator
    min: 0
    max: 10000000
    step: 0.0001
    mode: box
    unit_of_measurement: "SEK"

input_datetime:
  sauna_energy_last_seen:
    name: Sauna energy, last seen
    has_date: true
    has_time: true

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
      - name: "Sauna energy total"
        unique_id: sauna_energy_total
        unit_of_measurement: "kWh"
        device_class: energy
        state_class: total_increasing
        state: "{{ states('input_number.sauna_energy_meter') | float(0) }}"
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
    mode: single
    triggers:
      - trigger: state
        entity_id: sensor.sauna_energy_total
        not_from: ["unavailable", "unknown"]
        not_to: ["unavailable", "unknown"]
    conditions:
      - condition: template
        value_template: "{{ states('sensor.sauna_energy_total') | is_number }}"
      - condition: template
        value_template: "{{ states('input_datetime.sauna_energy_last_seen') not in ['unknown', 'unavailable', 'none', ''] }}"
    actions:
      - action: input_number.set_value
        target:
          entity_id: input_number.sauna_cost_accumulator
        data:
          value: >-
            {% set energy = states('sensor.sauna_energy_total') | float(0) %}
            {% set last = states('input_number.sauna_energy_last') | float(0) %}
            {% set seen_ts = as_timestamp(states('input_datetime.sauna_energy_last_seen')) %}
            {% set elapsed = [ (now().timestamp() - seen_ts) / 3600, 5 / 3600 ] | max %}
            {% set plausible = states('input_number.sauna_max_power') | float(9) * elapsed %}
            {% set d = energy - last %}
            {% set delta = d if d > 0 and d <= plausible else 0 %}
            {% set price = states('sensor.electricity_price_per_kwh') | float(0) %}
            {% set month_known = states('sensor.sauna_cost_month') | is_number %}
            {% set first_session = month_known and states('sensor.sauna_cost_month') | float(0) <= 0 and delta > 0 %}
            {% set surcharge = states('input_number.sauna_power_increase') | float(0) * states('input_number.sauna_power_fee') | float(0) if first_session else 0 %}
            {{ (states('input_number.sauna_cost_accumulator') | float(0) + delta * price + surcharge) | round(4) }}
      - action: input_number.set_value
        target:
          entity_id: input_number.sauna_energy_last
        data:
          value: "{{ states('sensor.sauna_energy_total') | float(0) }}"
      - action: input_datetime.set_datetime
        target:
          entity_id: input_datetime.sauna_energy_last_seen
        data:
          date: "{{ now().strftime('%Y-%m-%d') }}"
          time: "{{ now().strftime('%H:%M:%S') }}"

  - id: sauna_cost_reset_after_restart
    alias: "Sauna: forget the energy jump across a restart"
    triggers:
      - trigger: homeassistant
        event: start
    actions:
      - if:
          - condition: template
            value_template: "{{ states('sensor.sauna_energy_total') | is_number }}"
        then:
          - action: input_number.set_value
            target:
              entity_id: input_number.sauna_energy_last
            data:
              value: "{{ states('sensor.sauna_energy_total') | float(0) }}"
          - action: input_datetime.set_datetime
            target:
              entity_id: input_datetime.sauna_energy_last_seen
            data:
              date: "{{ now().strftime('%Y-%m-%d') }}"
              time: "{{ now().strftime('%H:%M:%S') }}"
```

## Good to know

- **Statistics lag.** Home Assistant writes statistics every few minutes, so a period can trail the total right after a session. The card keeps asking in the background and catches up by itself.
- **Corrections.** When an invoice correction lowers the total, the period where it lands can turn negative. A negative amount is never shown as a cost: the figure is left out. Your own sensor for the period (section 4) is the way to keep a corrected number visible.
- **Restarts.** Cost sensors created by a script may be missing right after a restart. Their figures are left out until they exist again, and come back without reloading the card.
- **Missing is not zero.** An unavailable, unknown or unreadable sensor is left out. A real zero, a month without any sauna, is shown as 0.
- **Currency.** The amount uses the card's language and the sensor's unit when it is an ISO code (`SEK` becomes `25 kr` in Swedish). Free text is shown after the number. Hide the currency or set the number of decimals if you like.

## References

- [Packages](https://www.home-assistant.io/docs/configuration/packages/)
- [Template integration](https://www.home-assistant.io/integrations/template/)
- [Utility meter](https://www.home-assistant.io/integrations/utility_meter/)
- [Input number](https://www.home-assistant.io/integrations/input_number/) and [input datetime](https://www.home-assistant.io/integrations/input_datetime/)
- [Automation YAML](https://www.home-assistant.io/docs/automation/yaml/)
- [Card configuration](configuration.md#costs)
