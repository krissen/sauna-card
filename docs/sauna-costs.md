# Sauna costs

The card and the badge can show what the sauna costs: what a session would cost if it started now, and what it has cost over a week, a month, a year, a rolling window or in total. They never compute a cost from energy and a price themselves. Every amount comes from a sensor you choose, so the numbers follow your own electricity contract, corrections and invoicing.

This page builds one complete set of cost sensors in Home Assistant, as a single package. Replace the example values with your own: the electricity price, the energy tax, the VAT, the power fee and the session figures are only there to make the package run.

| Sensor | What it is |
| --- | --- |
| `sensor.electricity_price_per_kwh` | Your price per kWh, as the sum of its parts. |
| `sensor.sauna_energy_total` | The sauna's energy meter (here a helper, so the package runs anywhere). |
| `sensor.sauna_cost_total` | The running total cost, built from the energy meter and the price. |
| `sensor.sauna_cost_if_started_now` | What a session would cost if it started now. |
| `sensor.sauna_cost_month` | This month's cost, as an own period sensor. |

## 1. The price per kWh

A price is rarely one number. Build it from its parts as helpers, then let one template sensor add them up: a spot price of 0.85 kr/kWh, an energy tax of 0.40 kr/kWh and 25 % VAT give (0.85 + 0.40) × 1.25 = 1.5625 kr/kWh.

```yaml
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
```

If your contract has transfer fees or other parts, add another helper and include it in the same sum.

## 2. What a session would cost if started now

The estimate is the average session's energy times the price. With 14 kWh per session it is 14 × 1.5625 = 21.88 kr. A power fee is charged on the month's measured peak, and the sauna only raises that peak on the month's first session: adding 4.5 kW at 60 kr/kW makes that first session 270 kr more expensive, 291.88 kr in all. Later sessions in the same month show only 21.88 kr, because `sensor.sauna_cost_month` is no longer zero.

```yaml
input_number:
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

template:
  - sensor:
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
```

The sensor has no `state_class`: it is a momentary estimate, not a meter, so it gets no statistics.

## 3. A total cost that only grows

The total is an accumulator. Every time the sauna's energy meter moves, the difference is priced and added to a helper. The template sensor over that helper carries `state_class: total`, which is what makes Home Assistant keep long-term statistics for it, so the card can ask for a week, a month or a year of it.

Two guards keep the accumulator honest when the energy meter misbehaves, for example after a restart:

- A decrease counts as zero. Nothing is ever subtracted.
- An increase larger than the sauna could physically have drawn since the last reading is dropped. The cap is the sauna's maximum power times the hours elapsed, with a floor of a few seconds.
- On Home Assistant start, the last reading is re-seeded from the meter, so a jump across the restart is never priced.

```yaml
input_number:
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
    initial: 0
    unit_of_measurement: "kWh"
  sauna_energy_last:
    name: Sauna energy, last reading
    min: 0
    max: 1000000
    step: 0.001
    initial: 0
    unit_of_measurement: "kWh"
  sauna_cost_accumulator:
    name: Sauna cost accumulator
    min: 0
    max: 10000000
    step: 0.01
    mode: box
    initial: 0
    unit_of_measurement: "SEK"

input_datetime:
  sauna_energy_last_seen:
    name: Sauna energy, last seen
    has_date: true
    has_time: true

template:
  - sensor:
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

automation:
  - id: sauna_cost_accumulate
    alias: "Sauna: accumulate cost from the energy meter"
    mode: single
    triggers:
      - trigger: state
        entity_id: sensor.sauna_energy_total
    conditions:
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
            {{ (states('input_number.sauna_cost_accumulator') | float(0)
                + delta * (states('sensor.electricity_price_per_kwh') | float(0))) | round(2) }}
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

In a real installation `sensor.sauna_energy_total` is your sauna's own energy sensor. The package defines it over a helper so it runs on any test system: move `input_number.sauna_energy_meter` to simulate consumption.

`state_class: total` (rather than `total_increasing`) matches a meter whose value can be corrected downwards. The accumulator itself never decreases, but a correction to the price or a restored helper can still produce a smaller value, and `total` handles that without pretending the meter reset.

## 4. Own period sensors

The card can aggregate any period from the total's statistics, so a month sensor is optional. Give one anyway when costs are corrected afterwards: a correction to the total shows up as a negative change in the period where it was made, and the card leaves a negative amount out. An own sensor for the period can be corrected directly (or recalibrated), so it keeps showing a sensible number.

```yaml
utility_meter:
  sauna_cost_month:
    source: sensor.sauna_cost_total
    cycle: monthly
```

Make one `utility_meter` per period you want to own (weekly, monthly, yearly), and point the card at them in `cost_entities`.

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

| Option | Default | Meaning |
| --- | --- | --- |
| `cost_entities` | empty | `start`, `total`, `week`, `month`, `year`, `7d`, `30d`, `365d` mapped to entity ids. |
| `show_start_cost` | `true` | Card only: show the cost on the start button. |
| `cost_currency` | auto | A currency code or free text. Auto uses the sensor's unit, then Home Assistant's currency. |
| `show_cost_currency` | `true` | Show the currency at all. |
| `cost_decimals` | `0` | Number of decimals. |

Nothing is shown for a figure until its sensor is chosen. `cost_week`, `cost_year`, `cost_7d` and the others need only `total`: the card reads them from the total's statistics and refreshes them as the total moves and when a new period begins. `cost_month` is one of the default dashboard tiles, but stays hidden until a cost sensor exists.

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
    initial: 0
    unit_of_measurement: "kWh"
  sauna_energy_last:
    name: Sauna energy, last reading
    min: 0
    max: 1000000
    step: 0.001
    initial: 0
    unit_of_measurement: "kWh"
  sauna_cost_accumulator:
    name: Sauna cost accumulator
    min: 0
    max: 10000000
    step: 0.01
    mode: box
    initial: 0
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
    conditions:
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
            {{ (states('input_number.sauna_cost_accumulator') | float(0)
                + delta * (states('sensor.electricity_price_per_kwh') | float(0))) | round(2) }}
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
- **Corrections.** When an invoice correction lowers the total, the period where it lands can turn negative. A negative amount is never shown as a cost: the figure is left out. An own period sensor (section 4) is the way to keep a corrected number visible.
- **Restarts.** Cost sensors created by a script may be missing right after a restart. Their figures are left out until they exist again, and come back without reloading the card.
- **Missing is not zero.** An unavailable, unknown or unreadable sensor is left out. A real zero, a month without any sauna, is shown as 0.
- **Currency.** The amount uses the card's language and the sensor's unit when it is an ISO code (`SEK` becomes `25 kr` in Swedish). Free text is shown after the number. Hide the currency or set the number of decimals if you like.

## References

- [Packages](https://www.home-assistant.io/docs/configuration/packages/)
- [Template integration](https://www.home-assistant.io/integrations/template/)
- [Utility meter](https://www.home-assistant.io/integrations/utility_meter/)
- [Input number](https://www.home-assistant.io/integrations/input_number/) and [input datetime](https://www.home-assistant.io/integrations/input_datetime/)
- [Automation YAML](https://www.home-assistant.io/docs/automation/yaml/)
- [Card configuration](configuration.md)
