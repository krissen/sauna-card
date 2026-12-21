# Sauna visits and sauna time

The card and the badge can show how many times the sauna was used and how long it ran, for a week, a month, a year, a rolling window or in total, when you give them sensors that count. The card reads them from your own sensors the same way it reads costs, and a total sensor is enough: the periods are read from its statistics.

This page shows one way to build a set of sensors that counts visits and sauna time from an on/off entity you already have, such as a power switch or a heating binary sensor. The example values are placeholders, replace them with your own.

The sensors could well be built in other ways. If you have suggestions for improvements, I'd love to hear them: file an issue and show how you've set it up.

In the examples, the helpers that hold settings keep an `initial` value, and Home Assistant applies it at every restart. Change those values in the YAML, not in the UI, since a UI change is lost when Home Assistant restarts. The accumulators and the visit helpers have no `initial`, so they restore their last values instead.

| Sensor | What it is |
| --- | --- |
| `binary_sensor.sauna_running` | Your sauna's on/off state, copied from the one entity you name. |
| `sensor.sauna_visits` | The number of counted visits, as a statistic. |
| `sensor.sauna_time` | The sauna time in minutes, as a statistic. |

## 1. One entity, one place

The example names your running entity exactly once, in the template that makes `binary_sensor.sauna_running`. Everything else reads that copy, so a new source is one line to change. The copy becomes unavailable, not off, when the source is unavailable, so a dropout is never mistaken for the sauna turning off.

## 2. The helpers

The helpers hold the state: the visit flag, the start and the last moment the sauna was seen on, the three limits (10 minutes for the shortest visit, 5 for the gap, 60 for the longest outage inside one visit), and the two accumulators. The limits are ordinary numbers you can change, but change them in the YAML: the initial value is applied at every restart. Everything else is restored at every restart.

## 3. When a visit ends

A visit is open from the moment the sauna starts until it has been off for longer than the gap, timed by `timer.sauna_visit_gap`; the open flag is `input_boolean.sauna_visit_open` and the last sighting is stored in `input_datetime.sauna_last_on`.

Every time the running copy becomes on or off, from any state, the automation reconciles: an on copy keeps a visit open, an off copy starts the gap timer for an open visit. Doing it twice changes nothing, so duplicate events are harmless.

Every time the copy leaves on, and at shutdown while it is on, the moment is saved as the last time the sauna was seen on. That is always the end of a visit, so the counted time is the time the sauna is known to have run, never the downtime. A visit that ended during a downtime is counted up to the last sighting instead of being dropped.

After a restart the state is reconciled only once the copy is on or off again, which a cloud integration may take a while to report. A visit survives an interruption shorter than the outage limit, such as a source that blinks or a slow restart, and an interruption longer than it becomes a new visit. After a crash there is no shutdown event, so the last sighting can be missing: an open visit may then be dropped or shortened, but it is never guessed longer than known, and a length that would come out negative is never counted.

## 4. The sensors the card reads

The two template sensors carry `state_class: total_increasing`, which is what makes Home Assistant keep long-term statistics for them. Point the card at `sensor.sauna_visits` and `sensor.sauna_time` as totals and it can show any period: the statistics of a total_increasing sensor survive Home Assistant restarts and a counter that starts over.

They also carry an availability template, so a missing helper makes them unavailable instead of 0. That matters: with a 0 in between, Home Assistant reads 61, 0, 61 as a meter that started over and adds the 61 again. Unavailable states are skipped when statistics are compiled (`homeassistant/components/sensor/recorder.py`, `_entity_history_to_float_and_state`).

## 5. In the card and the badge

```yaml
type: custom:sauna-card
session_entities:
  total: sensor.sauna_visits
time_entities:
  total: sensor.sauna_time
dashboard_tiles:
  - sessions_month
  - sessions_year
  - time_month
  - time_total
```

```yaml
type: custom:sauna-badge
content: row
items: [sessions_month, time_month]
session_entities:
  total: sensor.sauna_visits
time_entities:
  total: sensor.sauna_time
```

For energy, pick any energy sensor with statistics in `energy_entities`, for example the sauna's own energy meter: `energy_entities: { total: sensor.your_sauna_energy }`.

## 6. The complete set

The example is also a file you can download: [sauna_counters.yaml](examples/sauna_counters.yaml).

A package gathers configuration for several integrations in one file, and Home Assistant's [package documentation](https://www.home-assistant.io/docs/configuration/packages/) explains how to include it. To install the example:

1. Enable packages in `configuration.yaml`. The line belongs under `homeassistant:`; if you already have that section, add only the second line to it:

   ```yaml
   homeassistant:
     packages: !include_dir_named packages
   ```

2. Save the example as `packages/sauna_counters.yaml`.
3. Replace `binary_sensor.YOUR_SAUNA_RUNNING` with your running entity, and the example values with your own.
4. Restart Home Assistant.
5. Choose the sensors in the card (section 5).

```yaml
# packages/sauna_counters.yaml
# Example values only: replace them with your own, and replace
# binary_sensor.YOUR_SAUNA_RUNNING with an entity that is on while your sauna
# runs.

template:
  # The only place the sauna's running entity is named: everything else reads
  # this copy. It becomes unavailable, not off, when the source is.
  - binary_sensor:
      - name: "Sauna running"
        unique_id: sauna_running
        device_class: running
        availability: >-
          {{ states('binary_sensor.YOUR_SAUNA_RUNNING')
             not in ['unknown', 'unavailable'] }}
        state: "{{ is_state('binary_sensor.YOUR_SAUNA_RUNNING', 'on') }}"
  # The counters the card reads. state_class is what makes Home Assistant keep
  # long-term statistics; availability keeps a missing helper from reading as a
  # meter that reset to zero.
  - sensor:
      - name: "Sauna visits"
        unique_id: sauna_visits
        icon: mdi:counter
        state_class: total_increasing
        availability: >-
          {{ states('input_number.sauna_visit_count')
             not in ['unknown', 'unavailable'] }}
        state: "{{ states('input_number.sauna_visit_count') }}"
      - name: "Sauna time"
        unique_id: sauna_time
        icon: mdi:clock-outline
        unit_of_measurement: "min"
        device_class: duration
        state_class: total_increasing
        availability: >-
          {{ states('input_number.sauna_time_minutes')
             not in ['unknown', 'unavailable'] }}
        state: "{{ states('input_number.sauna_time_minutes') }}"

timer:
  # Runs while the sauna is off. If it still runs when the sauna starts again,
  # the same visit continues.
  sauna_visit_gap:
    name: Sauna visit gap
    restore: true

input_boolean:
  # No initial value: it restores its last state at every restart.
  sauna_visit_open:
    name: Sauna visit open

input_datetime:
  sauna_visit_started:
    name: Sauna visit started
    has_date: true
    has_time: true
  sauna_last_on:
    name: Sauna last seen on
    has_date: true
    has_time: true

input_number:
  # The three limits. Change them here in the YAML, not in the UI: the initial
  # value is applied at every restart, so a UI change would be lost.
  sauna_gap_minutes:
    name: Sauna gap before a visit ends
    min: 1
    max: 59
    step: 1
    initial: 5
    unit_of_measurement: "min"
  # A source that is away (cloud down, slow restart) is unknown time, not off
  # time: only a longer outage starts a new visit.
  sauna_outage_minutes:
    name: Longest outage inside one visit
    min: 1
    max: 720
    step: 1
    initial: 60
    unit_of_measurement: "min"
  sauna_min_visit_minutes:
    name: Shortest counted visit
    min: 0
    max: 240
    step: 1
    initial: 10
    unit_of_measurement: "min"
  # The accumulators, restored at every restart.
  sauna_visit_count:
    name: Sauna visit counter
    min: 0
    max: 1000000
    step: 1
    mode: box
  sauna_time_minutes:
    name: Sauna time counter
    min: 0
    max: 10000000
    step: 1
    mode: box
    unit_of_measurement: "min"

script:
  # The one place a visit is counted and closed. Called by the timer
  # automation and by the window automation before it opens a new visit.
  sauna_settle_visit:
    alias: "Sauna: count the open visit"
    mode: queued
    sequence:
      - if:
          - condition: state
            entity_id: input_boolean.sauna_visit_open
            state: "on"
        then:
          - variables:
              # How long the sauna ran: from the visit's start to the last
              # time it was seen on. After a crash the last sighting can lie
              # before the start: that time is unknown, so it is never
              # counted as a negative length.
              minutes: >-
                {{ ((state_attr('input_datetime.sauna_last_on', 'timestamp') | float(0)
                     - state_attr('input_datetime.sauna_visit_started', 'timestamp') | float(0))
                    / 60) | round(0) }}
          - if:
              - condition: template
                value_template: >-
                  {{ minutes >= 0
                     and minutes
                       >= states('input_number.sauna_min_visit_minutes') | int(10) }}
            then:
              - action: input_number.set_value
                target:
                  entity_id: input_number.sauna_visit_count
                data:
                  value: >-
                    {{ states('input_number.sauna_visit_count') | int(0) + 1 }}
              - action: input_number.set_value
                target:
                  entity_id: input_number.sauna_time_minutes
                data:
                  value: >-
                    {{ states('input_number.sauna_time_minutes') | int(0)
                       + minutes | int(0) }}
          - action: input_boolean.turn_off
            target:
              entity_id: input_boolean.sauna_visit_open

automation:
  - id: sauna_visit_window
    alias: "Sauna: keep a visit open through short gaps"
    mode: queued
    triggers:
      - trigger: state
        entity_id: binary_sensor.sauna_running
      - trigger: homeassistant
        event: start
        id: start
      - trigger: homeassistant
        event: shutdown
        id: shutdown
    actions:
      # Save the last moment the sauna was seen on: when it leaves on, and at
      # shutdown while it is on.
      - if:
          - condition: template
            value_template: >-
              {{ is_state('binary_sensor.sauna_running', 'on')
                 if trigger.id == 'shutdown' else
                 trigger.platform == 'state'
                 and trigger.from_state is not none
                 and trigger.from_state.state == 'on'
                 and (trigger.to_state is none or trigger.to_state.state != 'on') }}
        then:
          - action: input_datetime.set_datetime
            target:
              entity_id: input_datetime.sauna_last_on
            data:
              datetime: "{{ now().strftime('%Y-%m-%d %H:%M:%S') }}"
      # Reconcile whenever the copy becomes on or off, from anywhere. Doing it
      # twice is harmless.
      - if:
          - condition: template
            value_template: >-
              {{ trigger.id != 'shutdown'
                 and states('binary_sensor.sauna_running') in ['on', 'off'] }}
        then:
          - choose:
              - conditions:
                  - condition: state
                    entity_id: binary_sensor.sauna_running
                    state: "on"
                sequence:
                  # A visit restored from before a long break, a crash or an
                  # outage is not this one: settle it first (its own length is
                  # kept, or nothing after a crash) and then start afresh.
                  - if:
                      - condition: state
                        entity_id: input_boolean.sauna_visit_open
                        state: "on"
                      - condition: template
                        # shortcut: sauna off, HA restarted and the sauna on
                        # again after the gap but within the outage counts as
                        # one visit.
                        value_template: >-
                          {{ state_attr('input_datetime.sauna_last_on', 'timestamp') | float(0)
                             < state_attr('input_datetime.sauna_visit_started', 'timestamp') | float(0)
                             or state_attr('input_datetime.sauna_last_on', 'timestamp') | float(0)
                                < now().timestamp()
                                  - states('input_number.sauna_outage_minutes') | int(60) * 60 }}
                    then:
                      - action: script.sauna_settle_visit
                  - if:
                      - condition: state
                        entity_id: input_boolean.sauna_visit_open
                        state: "off"
                    then:
                      - action: input_datetime.set_datetime
                        target:
                          entity_id: input_datetime.sauna_visit_started
                        data:
                          datetime: "{{ now().strftime('%Y-%m-%d %H:%M:%S') }}"
                      - action: input_boolean.turn_on
                        target:
                          entity_id: input_boolean.sauna_visit_open
                  - action: timer.cancel
                    target:
                      entity_id: timer.sauna_visit_gap
            default:
              - if:
                  - condition: state
                    entity_id: input_boolean.sauna_visit_open
                    state: "on"
                then:
                  - action: timer.start
                    target:
                      entity_id: timer.sauna_visit_gap
                    data:
                      duration: >-
                        {{ '00:%02d:00' | format(
                             states('input_number.sauna_gap_minutes') | int(5)) }}

  - id: sauna_visit_settle
    alias: "Sauna: count a finished visit"
    mode: queued
    triggers:
      - trigger: event
        event_type: timer.finished
        event_data:
          entity_id: timer.sauna_visit_gap
    actions:
      # Only while it is not on again: a timer event can arrive (or sit in the
      # queue) after the sauna started, and must leave the new visit alone.
      - if:
          - condition: template
            value_template: >-
              {{ not is_state('binary_sensor.sauna_running', 'on') }}
        then:
          - action: script.sauna_settle_visit
```

## Starting values

A counter created with a starting value, say 40 visits when you set it up on 10 November, is recorded by Home Assistant as 0 in its first hour and 40 in the next. Everything is booked on the hour the counter was created, so any period that includes that hour, such as November in the statistics table or this year's visits, counts the 40 as if they happened then.

The card does not guess a corrected number. In the statistics table the cell keeps its value and says when the statistics began, for example `since Nov 10`, so you can see the month is not a whole one. To correct the figure itself, open Developer tools > Statistics, find the counter, choose Adjust sum, pick the hour where the sum jumps (the one after the first, which holds 0) and set that hour's change to what was really used.

## Good to know

- **Statistics lag.** Home Assistant writes statistics every few minutes, so a period can trail the counters right after a visit. The card keeps asking in the background and catches up by itself.
- **Restarts.** The helpers and an active gap timer are restored, so the counters survive a restart and a visit that spans one stays open. The state is reconciled once the running copy reports on or off again. A visit that ended while Home Assistant was down is counted up to the last sighting.
- **Crashes.** Without a clean shutdown the last sighting is not saved. An open visit can then be dropped or shortened, never lengthened by a guess.
- **Missing is not zero.** An unavailable or unreadable sensor has no value, so the row follows your `empty` choice (see [When a tile has no value](configuration.md#when-a-tile-has-no-value)). A real zero, a week without a sauna, is shown as 0.
- **The limits.** A visit shorter than the shortest visit is dropped, and an interruption shorter than the gap does not split a visit. Raise the gap if your heater pulses for longer, lower the shortest visit if you count quick warm-ups too.
- **The energy figures** need no counter of their own: any energy sensor with statistics works.

## References

- [Packages](https://www.home-assistant.io/docs/configuration/packages/)
- [Template integration](https://www.home-assistant.io/integrations/template/)
- [Timer](https://www.home-assistant.io/integrations/timer/)
- [Input number](https://www.home-assistant.io/integrations/input_number/)
- [Input datetime](https://www.home-assistant.io/integrations/input_datetime/)
- [Automation YAML](https://www.home-assistant.io/docs/automation/yaml/)
- [Card configuration](configuration.md)
