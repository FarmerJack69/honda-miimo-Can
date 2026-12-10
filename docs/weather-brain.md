# Weather brain (phase 1: forecast only)

Home Assistant decides whether the mower should stay on its dock because of the weather, and explains why in plain English (in the style of Predbat). It only ever turns the remembered hold on or off (`input_boolean.fred_hold_at_home_wanted`); the "apply HA control" automation in [home-assistant.md](home-assistant.md) does the rest, and only while HA control is on. The mower's own work timer stays in charge of *when* it may mow; HA only says "not now, it's wet".

<img src="images/dashboard-kiosk.jpg" alt="Fred's page on a kitchen wall kiosk" width="420">

## How it decides
Every 5 minutes, and whenever an input changes:

- **Wet now**: the weather entity's current condition is rainy/pouring/lightning-rainy/snowy/snowy-rainy/hail, or this hour's forecast rain is at or above the threshold (default 0.2 mm/h), or an optional rain sensor says wet.
- **Drying time** = a base time (default 2 h) × a factor from the current weather: +0.5 at ≥ 95 % humidity (+0.25 at ≥ 85 %), +0.3 below 8 °C (−0.2 above 18 °C), −0.15 with wind ≥ 10 mph, −0.25 with solar PV ≥ 1.5 kW (−0.1 at ≥ 0.5 kW). Clamped to 0.5–2.5×.
- **Morning dew**: it stays home until a dew-clear time that slides with the day's forecast high: 09:00 at 18 °C or warmer, 11:00 at 10 °C or colder, in between pro rata. A clear night (forecast 00:00–07:00) adds 30 min and a cloudy one takes 30 min off. Rounded to 15 min, so 09:00–11:30. All five numbers are helpers. This replaces moving the mower's own timer later as the season cools; if rain-drying ends before the dew time, the reason says so ("dry by about 01:00, then the morning dew (high 6 °C, mixed night) keeps him in until 11:00").
- In order: wet now → **stay home**; rain due within 75 min → **stay home**; morning dew → **stay home**; still drying but more than half dry with ≥ 3 wet hours in the next 6 h → **go** ("quick cut before the rain"); still drying → **stay home**; otherwise **free to mow**.
- Modes (`input_select.fred_mode`): Weather-smart, Stay home today, Go out today, Stay home, Follow his timer, Hibernating. The "today" modes go back to Weather-smart at midnight; Hibernating switches on and off on two dates (day and month only).
- A manual hold or release from the dashboard also sets the mode to Stay home today / Go out today, so the brain doesn't undo it.

The result is published as an MQTT sensor, `sensor.fred_brain`: the state is the headline ("Staying home: grass drying"), and the attributes hold the reason sentence, the next change, a colour tone, and a 12-hour wet/drying/dry timeline for the dashboard.

## What you need
- A weather entity with an hourly forecast (Met.no here). A separate automation already publishes `sensor.family_hub_hourly` with an `hours48` attribute: a list of `{t, c, temp, mm}` per hour, with rain converted to mm. Swap in your own source.
- Helpers: `input_select.fred_mode`, `input_number.fred_drying_time`, `input_number.fred_rain_threshold`, `input_datetime.fred_last_rain`, `input_datetime.fred_hibernate_from`, `input_datetime.fred_wake_up_on`, `input_text.fred_rain_sensor` (type a rain sensor's entity id here, or leave blank), `schedule.fred_work_timer` (a copy of the keypad timer, e.g. 09:00–23:00; only used for the wording), `input_datetime.fred_dew_clear_warm_days` / `_cool_days` (time only), `input_number.fred_dew_warm_at`, `input_number.fred_cool_day_below` (the cold end), `input_number.fred_dew_clear_night_adds`.
- MQTT (for the published sensor). A solar PV power sensor is optional (it just reads as 0).

## The automation

```yaml
alias: "Mower: weather brain"
mode: queued
max: 2
max_exceeded: silent
triggers:
  - trigger: homeassistant
    event: start
  - trigger: time_pattern
    minutes: /5
  - trigger: state
    entity_id:
      - input_select.fred_mode
      - input_number.fred_drying_time
      - input_number.fred_rain_threshold
      - input_boolean.fred_ha_control
      - schedule.fred_work_timer
      - weather.forecast_home
      - input_text.fred_rain_sensor
      - input_datetime.fred_dew_clear_warm_days
      - input_datetime.fred_dew_clear_cool_days
      - input_number.fred_cool_day_below
      - input_number.fred_dew_warm_at
      - input_number.fred_dew_clear_night_adds
      - input_boolean.fred_camera_check
      - input_boolean.fred_camera_early_starts
      - input_datetime.fred_camera_wait_until
      - input_datetime.fred_camera_saw_dry_at
  - trigger: state
    entity_id: sensor.family_hub_hourly
    attribute: updated
actions:
  - alias: Work out the plan
    variables:
      brain_json: |-
        {%- macro hm(t) -%}{%- if t is none -%}—{%- else -%}{%- set t = t | as_local -%}{%- if t.date() == now().date() -%}{{ t.strftime('%H:%M') }}{%- elif t.date() == (now() + timedelta(days=1)).date() -%}tomorrow {{ t.strftime('%H:%M') }}{%- else -%}{{ t.strftime('%a %H:%M') }}{%- endif -%}{%- endif -%}{%- endmacro -%}
        {%- set h = state_attr('sensor.family_hub_hourly','hours48') or [] -%}
        {%- set thr = states('input_number.fred_rain_threshold') | float(0.2) -%}
        {%- set wet_conds = ['rainy','pouring','lightning-rainy','snowy-rainy','hail','snowy'] -%}
        {%- set wcond = states('weather.forecast_home') -%}
        {%- set sens = states('input_text.fred_rain_sensor') | trim -%}
        {%- set sensor_wet = sens != '' and states(sens) in ['on','wet','raining','rain','true'] -%}
        {%- set first_mm = (h[0].mm if h else 0) | float(0) -%}
        {%- set rain_now = wcond in wet_conds or first_mm >= thr or sensor_wet -%}
        {%- set why_wet = 'the rain sensor says wet' if sensor_wet else ('it is wet out (weather: ' ~ wcond | replace('-', ' ') ~ ')') -%}
        {%- set hum = state_attr('weather.forecast_home','humidity') | float(85) -%}
        {%- set temp = state_attr('weather.forecast_home','temperature') | float(10) -%}
        {%- set wind = state_attr('weather.forecast_home','wind_speed') | float(5) -%}
        {%- set pv = states('sensor.deye_sunsynk_sol_ark_pv_power') | float(0) -%}
        {%- set f = 1.0 + (0.5 if hum >= 95 else 0.25 if hum >= 85 else 0) + (0.3 if temp < 8 else -0.2 if temp > 18 else 0) - (0.15 if wind >= 10 else 0) - (0.25 if pv >= 1500 else 0.1 if pv >= 500 else 0) -%}
        {%- set f = [[f, 0.5] | max, 2.5] | min -%}
        {%- set dry_h = (states('input_number.fred_drying_time') | float(2)) * f -%}
        {%- set wt = (states('input_datetime.fred_dew_clear_warm_days') ~ ':00').split(':') -%}
        {%- set ct = (states('input_datetime.fred_dew_clear_cool_days') ~ ':00').split(':') -%}
        {%- set wmin = wt[0] | int(9) * 60 + wt[1] | int(0) -%}
        {%- set cmin = ct[0] | int(11) * 60 + ct[1] | int(0) -%}
        {%- set warm_t = states('input_number.fred_dew_warm_at') | float(18) -%}
        {%- set cold_t = states('input_number.fred_cool_day_below') | float(10) -%}
        {%- set nadd = states('input_number.fred_dew_clear_night_adds') | float(30) -%}
        {%- set dlist = state_attr('sensor.family_hub_hourly','days') or [] -%}
        {%- set dw = namespace(at=[], why=[], hi=[]) -%}
        {%- for k in [0, 1] -%}
          {%- set day = (now() + timedelta(days=k)).date() -%}
          {%- set m = dlist | selectattr('d','search', day | string) | list -%}
          {%- set dhi = (m[0].hi if m else temp) | float(temp) -%}
          {%- set frac = [[(warm_t - dhi) / ([warm_t - cold_t, 1] | max), 0] | max, 1] | min -%}
          {%- set nn = namespace(clear=0, tot=0) -%}
          {%- for x in h -%}{%- set t = x.t | as_datetime | as_local -%}{%- if t.date() == day and t.hour < 7 -%}{%- set nn.tot = nn.tot + 1 -%}{%- if x.c in ['clear-night','sunny'] -%}{%- set nn.clear = nn.clear + 1 -%}{%- elif x.c == 'partlycloudy' -%}{%- set nn.clear = nn.clear + 0.5 -%}{%- endif -%}{%- endif -%}{%- endfor -%}
          {%- set cf = (nn.clear / nn.tot) if nn.tot else 0.5 -%}
          {%- set mins = wmin + frac * (cmin - wmin) + nadd * (cf * 2 - 1) -%}
          {%- set mins = ([[mins, wmin] | max, cmin + nadd] | min / 15) | round(0) * 15 -%}
          {%- set night = 'clear night' if cf >= 0.67 else ('cloudy night' if cf <= 0.33 else 'mixed night') -%}
          {%- set dw.at = dw.at + [today_at('00:00') + timedelta(days=k, minutes=mins)] -%}
          {%- set dw.why = dw.why + ['high ' ~ dhi | round(0) | int ~ '°C, ' ~ night] -%}
          {%- set dw.hi = dw.hi + [dhi] -%}
        {%- endfor -%}
        {%- set hi = dw.hi[0] -%}
        {%- set dew_until = dw.at[0] -%}
        {%- set dew_now = now() < dew_until -%}
        {%- set cam_on = is_state('input_boolean.fred_camera_check','on') -%}
        {%- set cam_early = is_state('input_boolean.fred_camera_early_starts','on') -%}
        {%- set cw = state_attr('input_datetime.fred_camera_wait_until','timestamp') | as_datetime(none) -%}
        {%- set cam_wait = (cw | as_local) if cw else none -%}
        {%- set cam_waiting = cam_on and cam_wait is not none and cam_wait > now() -%}
        {%- set cdr = state_attr('input_datetime.fred_camera_saw_dry_at','timestamp') | as_datetime(none) -%}
        {%- set cam_dry = (cdr | as_local) if cdr else none -%}
        {%- set cam_dry_recent = cam_on and cam_dry is not none and (now() - cam_dry).total_seconds() < 2400 -%}
        {%- set clc = state_attr('input_datetime.fred_camera_last_check','timestamp') | as_datetime(none) -%}
        {%- set cam_last = (clc | as_local) if clc else none -%}
        {%- set lr0 = state_attr('input_datetime.fred_last_rain','timestamp') | as_datetime(none) -%}
        {%- set lr = now() if rain_now else (lr0 | as_local if lr0 else none) -%}
        {%- set since = ((now() - lr).total_seconds() / 3600) if lr else 99 -%}
        {%- set ns = namespace(next_rain=none, next_dry=none, wet6=0, tl=[], last_wet=lr) -%}
        {%- for x in h -%}
          {%- set t = x.t | as_datetime | as_local -%}
          {%- set wet = (x.mm | float(0)) >= thr -%}
          {%- if t > now() and wet and ns.next_rain is none -%}{%- set ns.next_rain = t -%}{%- endif -%}
          {%- if t > now() and not wet and ns.next_dry is none -%}{%- set ns.next_dry = t -%}{%- endif -%}
          {%- if t > now() and t <= now() + timedelta(hours=6) and wet -%}{%- set ns.wet6 = ns.wet6 + 1 -%}{%- endif -%}
          {%- if wet -%}{%- set ns.last_wet = t + timedelta(hours=1) -%}{%- endif -%}
          {%- if loop.index0 < 12 -%}
            {%- set dry_ok = ns.last_wet is none or (t - ns.last_wet).total_seconds() / 3600 >= dry_h -%}
            {%- set ns.tl = ns.tl + [{'h': t.strftime('%H'), 'mm': x.mm, 'c': x.c, 's': 'wet' if wet else ('dry' if dry_ok and t.time() >= (dw.at[0] if t.date() == now().date() else dw.at[1]).time() else 'drying')}] -%}
          {%- endif -%}
        {%- endfor -%}
        {%- set rain_soon = ns.next_rain is not none and ns.next_rain <= now() + timedelta(minutes=75) -%}
        {%- set free_at = ((ns.next_dry or now()) + timedelta(hours=dry_h)) if rain_now else ((lr + timedelta(hours=dry_h)) if lr else now()) -%}
        {%- set dry_at = free_at -%}
        {%- set fk = 0 if free_at.date() == now().date() else 1 -%}
        {%- set fdew = dw.at[fk] -%}
        {%- set dew_push = free_at.time() < fdew.time() -%}
        {%- set free_at = free_at if not dew_push else free_at.replace(hour=fdew.hour, minute=fdew.minute, second=0, microsecond=0) -%}
        {%- set dew_txt = ' Then the morning dew (' ~ dw.why[fk] ~ ') keeps him in until ' ~ hm(free_at) ~ '.' -%}
        {%- set cond_txt = hum | int ~ '% humidity, ' ~ temp | round(0) | int ~ '°C' ~ (', breezy' if wind >= 10 else '') ~ (', sunny' if pv >= 1500 else '') -%}
        {%- set nr_txt = ('Next rain about ' ~ hm(ns.next_rain) ~ '.') if ns.next_rain else 'No rain in the next 48 h.' -%}
        {%- set mode = states('input_select.fred_mode') -%}
        {%- set ctrl = is_state('input_boolean.fred_ha_control','on') -%}
        {%- set in_slot = is_state('schedule.fred_work_timer','on') -%}
        {%- set slot_next = state_attr('schedule.fred_work_timer','next_event') -%}
        {%- set wake = states('input_datetime.fred_wake_up_on') | as_datetime(none) -%}
        {%- if mode == 'Hibernating' -%}
          {%- set d = {'hold': true, 'plan': 'Hibernating', 'icon': 'mdi:snowflake', 'tone': 'blue', 'reason': 'Winter break. Fred stays on the dock until ' ~ (wake.strftime('%-d %B') if wake else 'spring') ~ '. No weather or camera checks.', 'next': 'Wakes ' ~ (wake.strftime('%-d %b') if wake else 'in spring')} -%}
        {%- elif mode == 'Stay home' -%}
          {%- set d = {'hold': true, 'plan': 'Staying home', 'icon': 'mdi:home-lock', 'tone': 'amber', 'reason': 'You set Stay home. Fred stays on the dock until you change the mode.', 'next': 'Until you change it'} -%}
        {%- elif mode == 'Stay home today' -%}
          {%- set d = {'hold': true, 'plan': 'Staying home today', 'icon': 'mdi:home-clock', 'tone': 'amber', 'reason': 'You set Stay home today. At midnight Fred goes back to weather-smart.', 'next': 'Weather-smart at midnight'} -%}
        {%- elif mode == 'Go out today' -%}
          {%- set d = {'hold': false, 'plan': 'Out today, weather ignored', 'icon': 'mdi:robot-mower', 'tone': 'green', 'reason': 'You set Go out today, so Fred follows his own timer whatever the weather. At midnight he goes back to weather-smart.', 'next': 'Weather-smart at midnight'} -%}
        {%- elif mode == 'Follow his timer' -%}
          {%- set d = {'hold': false, 'plan': 'Following his own timer', 'icon': 'mdi:calendar-clock', 'tone': 'green', 'reason': 'Weather checks are off. Fred mows whenever his own timer says.', 'next': 'Until you change it'} -%}
        {%- elif rain_now -%}
          {%- set d = {'hold': true, 'plan': 'Staying home: raining', 'icon': 'mdi:weather-pouring', 'tone': 'blue', 'reason': 'Holding Fred on the dock because ' ~ why_wet ~ '. ' ~ ('It should stop about ' ~ hm(ns.next_dry) ~ '. ' if ns.next_dry else '') ~ 'With ' ~ cond_txt ~ ' the grass needs about ' ~ dry_h | round(1) ~ ' h to dry' ~ (', so it should be dry by about ' ~ hm(dry_at) ~ '.' ~ dew_txt if dew_push else ', so he is free from about ' ~ hm(free_at) ~ '.'), 'next': 'Free ~' ~ hm(free_at)} -%}
        {%- elif rain_soon -%}
          {%- set d = {'hold': true, 'plan': 'Staying home: rain due', 'icon': 'mdi:weather-cloudy-clock', 'tone': 'blue', 'reason': 'Rain is due about ' ~ hm(ns.next_rain) ~ ', so it is not worth sending Fred out for a soaking. He stays on the dock.', 'next': 'Rain ~' ~ hm(ns.next_rain)} -%}
        {%- elif cam_waiting -%}
          {%- set d = {'hold': true, 'plan': 'Staying home: camera says wet', 'icon': 'mdi:cctv', 'tone': 'amber', 'reason': 'The forecast says the grass should be dry, but the patio camera still saw it wet at ' ~ hm(cam_last) ~ '. Fred waits until ' ~ hm(cam_wait) ~ ', then the camera looks again.', 'next': 'Re-check ~' ~ hm(cam_wait)} -%}
        {%- elif cam_early and cam_dry_recent and (dew_now or since < dry_h) and now() >= ([dew_until, free_at] | max) - timedelta(minutes=35) -%}
          {%- set d = {'hold': false, 'plan': 'Free early: camera says dry', 'icon': 'mdi:cctv', 'tone': 'green', 'reason': 'The forecast said about ' ~ hm([dew_until, free_at] | max) ~ ', but the patio camera saw it dry at ' ~ hm(cam_dry) ~ ', so Fred can go now. ' ~ nr_txt, 'next': ('Rain ~' ~ hm(ns.next_rain)) if ns.next_rain else 'Dry for 48 h'} -%}
        {%- elif dew_now and not (since < dry_h and free_at > dew_until) -%}
          {%- set d = {'hold': true, 'plan': 'Staying home: morning dew', 'icon': 'mdi:weather-fog', 'tone': 'amber', 'reason': 'Waiting for the morning dew to clear (' ~ dw.why[0] ~ '), so Fred is free from ' ~ hm(dew_until) ~ '. ' ~ nr_txt, 'next': 'Free ~' ~ hm(dew_until)} -%}
        {%- elif since < dry_h and since >= dry_h * 0.5 and ns.wet6 >= 3 and not dew_now -%}
          {%- set d = {'hold': false, 'plan': 'Quick cut before the rain', 'icon': 'mdi:run-fast', 'tone': 'green', 'reason': 'The grass is over half dry and a long wet spell (' ~ ns.wet6 ~ ' wet hours) starts about ' ~ hm(ns.next_rain) ~ ', so Fred can get a cut in now rather than wait.', 'next': 'Rain ~' ~ hm(ns.next_rain)} -%}
        {%- elif since < dry_h -%}
          {%- set d = {'hold': true, 'plan': 'Staying home: grass drying', 'icon': 'mdi:weather-partly-cloudy', 'tone': 'amber', 'reason': 'Last rain was ' ~ hm(lr) ~ '. With ' ~ cond_txt ~ ' the grass needs about ' ~ dry_h | round(1) ~ ' h to dry' ~ (', so it should be dry by about ' ~ hm(dry_at) ~ '.' ~ dew_txt if dew_push else ', so Fred is free from about ' ~ hm(free_at) ~ '.') ~ ' ' ~ nr_txt, 'next': 'Free ~' ~ hm(free_at)} -%}
        {%- elif in_slot -%}
          {%- set d = {'hold': false, 'plan': 'Free to mow', 'icon': 'mdi:robot-mower', 'tone': 'green', 'reason': ('Dry since ' ~ hm(lr) ~ '. ' if lr else 'No recent rain. ') ~ 'Fred is in his timer slot, so he can mow. ' ~ nr_txt, 'next': ('Rain ~' ~ hm(ns.next_rain)) if ns.next_rain else 'Dry for 48 h'} -%}
        {%- else -%}
          {%- set d = {'hold': false, 'plan': 'Free: waiting for his timer', 'icon': 'mdi:timer-sand', 'tone': 'green', 'reason': ('Dry since ' ~ hm(lr) ~ '. ' if lr else 'No recent rain. ') ~ 'Nothing is stopping him; his next slot starts ' ~ hm(slot_next | as_datetime(none)) ~ '. ' ~ nr_txt, 'next': 'Slot ' ~ hm(slot_next | as_datetime(none))} -%}
        {%- endif -%}
        {%- if not ctrl -%}{%- set d = dict(d, reason='HA control is off, so this is advice only and Fred is on his own timer. ' ~ d.reason) -%}{%- endif -%}
        {{ dict(d, rain_now=rain_now, drying_hours=dry_h | round(1), drying_factor=f | round(2), hours_since_rain=since | round(1), next_rain=(ns.next_rain.isoformat() if ns.next_rain else none), free_at=free_at.isoformat(), wet_hours_6h=ns.wet6, timeline=ns.tl, mode=mode, ha_control=ctrl, dew_until=dew_until.isoformat(), dew_why=dw.why[0], dew_tomorrow=dw.at[1].isoformat(), dew_why_tomorrow=dw.why[1], day_high=hi, camera_on=cam_on, release_at=(cam_wait if d.plan == 'Staying home: camera says wet' else (dew_until if d.plan == 'Staying home: morning dew' else free_at)).isoformat(), updated=now().isoformat(timespec='seconds')) | to_json }}
  # HA won't turn to_json output (JSON true/false) into a dict by itself.
  - variables:
      brain: "{{ brain_json | from_json }}"
  - if:
      - condition: template
        value_template: "{{ brain.rain_now }}"
    then:
      - action: input_datetime.set_datetime
        target: { entity_id: input_datetime.fred_last_rain }
        data:
          datetime: "{{ now().strftime('%Y-%m-%d %H:%M:%S') }}"
  - if:
      - condition: template
        value_template: "{{ brain.hold }}"
    then:
      - action: input_boolean.turn_on
        target: { entity_id: input_boolean.fred_hold_at_home_wanted }
    else:
      - action: input_boolean.turn_off
        target: { entity_id: input_boolean.fred_hold_at_home_wanted }
  - action: mqtt.publish
    data:
      topic: homeassistant/sensor/fred_brain/config
      retain: true
      payload: >-
        {"name": "Fred brain", "unique_id": "fred_brain", "default_entity_id": "sensor.fred_brain",
         "state_topic": "fred/brain/state", "json_attributes_topic": "fred/brain/attributes", "icon": "mdi:robot-mower"}
  - action: mqtt.publish
    data: { topic: fred/brain/attributes, retain: true, payload: "{{ brain | to_json }}" }
  - action: mqtt.publish
    data: { topic: fred/brain/state, retain: true, payload: "{{ brain.plan }}" }
```

## Midnight housekeeping

```yaml
alias: "Mower: daily mode housekeeping"
mode: single
triggers:
  - trigger: time
    at: "00:00:30"
actions:
  - choose:
      - conditions:
          - condition: template
            value_template: >-
              {{ now().strftime('%m-%d') == (states('input_datetime.fred_hibernate_from') | as_datetime(none) or now() - timedelta(days=400)).strftime('%m-%d') }}
        sequence:
          - action: input_select.select_option
            target: { entity_id: input_select.fred_mode }
            data: { option: Hibernating }
      - conditions:
          - condition: template
            value_template: >-
              {{ now().strftime('%m-%d') == (states('input_datetime.fred_wake_up_on') | as_datetime(none) or now() - timedelta(days=400)).strftime('%m-%d') }}
        sequence:
          - action: input_select.select_option
            target: { entity_id: input_select.fred_mode }
            data: { option: Weather-smart }
      - conditions:
          - condition: state
            entity_id: input_select.fred_mode
            state: ["Stay home today", "Go out today"]
        sequence:
          - action: input_select.select_option
            target: { entity_id: input_select.fred_mode }
            data: { option: Weather-smart }
```

## Optional: camera check

See [camera-check.md](camera-check.md). If you don't use it, create the two booleans (`input_boolean.fred_camera_check`, `input_boolean.fred_camera_early_starts`) and leave them off, and the brain behaves exactly as above. The three `input_datetime.fred_camera_*` helpers can also be created and left empty.

## Limits and what's next
- The dew model is a rule of thumb; the optional camera check and the calibration buttons (see camera-check.md) correct it on your own lawn.
- Phase 3: a real rain sensor (just type its entity id into `input_text.fred_rain_sensor`).
