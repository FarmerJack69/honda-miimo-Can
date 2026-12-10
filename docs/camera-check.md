# Optional: camera check and calibration

An add-on to the [weather brain](weather-brain.md). It is **off by default and entirely optional**: without it the brain decides from the forecast alone. Delete or disable the automation and nothing else changes.

## What it does
Before the forecast says the mower is free (after morning dew or after rain), Home Assistant takes one still from a camera that looks at a hard surface by the lawn and asks an image AI: *is it wet or dry?*

- **Dry** (60 %+ confidence): the mower goes as planned. With **early starts** on, the check happens 30 min before the forecast time and a dry answer lets the mower go straight away.
- **Wet or damp**: the mower waits at least 30 min more, then the camera looks again.
- **Unsure / AI error / no answer**: nothing changes, the forecast decides.

It never sends the mower out against the forecast's rain rules, only earlier when the camera has seen it dry.

Our camera looks at a black limestone patio: dry it is dark grey and matt, wet it goes jet black and glossy, which is easy for the AI to see in daylight. Checks only run between sunrise and sunset; at night the answers are unreliable (glare, floodlights, infrared).

A **daily limit** (default 8) caps the number of AI calls; in practice it's one to three on a mowing day. With Google Gemini through LLM Vision that is pennies a year.

A **"Look now"** button runs a test check that only reports what the camera sees; it never changes the plan.

The camera section on our kiosk (live picture, last look, feedback buttons) is at the bottom of the screenshot in the [README](../README.md#home-assistant).

## Calibration buttons (work without the camera too)
- **Grass was actually wet** – the mower went out too soon. Pressed before 13:00 it moves both morning-dew start times 15 min later; after 13:00 it adds one step (0.5 h) to the base drying time.
- **Was fine to mow** – it was held for nothing. The same, the other way.

Every change is written to the logbook.

## What you need
- [LLM Vision](https://github.com/valentinfrlch/ha-llmvision) with a provider set up (we use Google Gemini). Put the provider's config-entry id into `input_text.fred_camera_ai_provider`.
- A camera entity, typed into `input_text.fred_camera_entity`. Change the prompt to describe your own surface.
- Helpers: `input_boolean.fred_camera_check`, `input_boolean.fred_camera_early_starts`, `input_text.fred_camera_entity`, `input_text.fred_camera_ai_provider`, `input_text.fred_camera_result` (max 255), `input_number.fred_camera_daily_limit` (1–24), `counter.fred_camera_checks_today`, `input_datetime.fred_camera_wait_until`, `input_datetime.fred_camera_saw_dry_at`, `input_datetime.fred_camera_last_check` (date and time), `input_button.fred_camera_check_now`, `input_button.fred_feedback_grass_was_wet`, `input_button.fred_feedback_was_fine_to_mow`.
- Reset the counter at midnight (we do it in the daily housekeeping automation: `counter.reset` on `counter.fred_camera_checks_today`).

## Camera check automation

```yaml
alias: "Mower: camera check"
mode: single
triggers:
  - { trigger: time_pattern, minutes: /5, id: auto }
  - { trigger: state, entity_id: input_button.fred_camera_check_now, id: manual }
conditions:
  - condition: or
    conditions:
      - { condition: trigger, id: manual }
      - condition: and
        conditions:
          - { condition: state, entity_id: input_boolean.fred_camera_check, state: "on" }
          - { condition: state, entity_id: input_select.fred_mode, state: Weather-smart }
          - condition: state
            entity_id: sensor.fred_brain
            state: ["Staying home: morning dew", "Staying home: grass drying", "Staying home: camera says wet"]
          - { condition: state, entity_id: sensor.fred_brain, attribute: rain_now, state: false }
          - { condition: sun, after: sunrise, before: sunset }
          - condition: numeric_state
            entity_id: counter.fred_camera_checks_today
            below: input_number.fred_camera_daily_limit
          - alias: Release time is close and no check in the last 20 min
            condition: template
            value_template: >-
              {% set rel = state_attr('sensor.fred_brain', 'release_at') | as_datetime(none) %}
              {% set lead = 30 if is_state('input_boolean.fred_camera_early_starts', 'on') else 5 %}
              {% set last = state_attr('input_datetime.fred_camera_last_check', 'timestamp') | as_datetime(none) %}
              {{ rel is not none and now() >= rel - timedelta(minutes=lead)
                 and (last is none or (now() - last).total_seconds() > 1200) }}
actions:
  - action: counter.increment
    target: { entity_id: counter.fred_camera_checks_today }
  - action: input_datetime.set_datetime
    target: { entity_id: input_datetime.fred_camera_last_check }
    data: { timestamp: "{{ now().timestamp() | int }}" }
  - variables: { r: {} }
  - action: llmvision.image_analyzer
    continue_on_error: true
    response_variable: r
    data:
      provider: "{{ states('input_text.fred_camera_ai_provider') }}"
      image_entity: ["{{ states('input_text.fred_camera_entity') }}"]
      target_width: 1280
      max_tokens: 600
      store_in_timeline: false
      use_memory: false
      include_filename: false
      generate_title: false
      expose_images: false
      response_format: json
      message: >-
        You are looking at a home CCTV image of a back patio paved with black limestone, next to a lawn.
        Dry black limestone looks dark grey and matt. Wet black limestone looks jet black, glossy or reflective,
        and may show puddles, ripples, raindrop splashes or mirror-like reflections of lights or sky.
        The image may be an infrared night image in black and white; at night judge wetness mainly from
        reflections, glossy sheen and puddles.
        Decide whether the patio surface (and the lawn, if visible) is wet or dry right now. Report 'damp' when it
        is drying but still darker or patchy. Report 'unsure' if darkness, glare or obstruction prevents a reliable
        judgement. Also say whether rain is visibly falling. Return only the JSON fields requested.
      structure: >-
        {"type": "object", "properties": {"surface": {"type": "string", "enum": ["dry", "damp", "wet", "unsure"]},
        "raining": {"type": "boolean"}, "confidence": {"type": "integer", "minimum": 0, "maximum": 100},
        "reason": {"type": "string"}}, "required": ["surface", "raining", "confidence", "reason"]}
  - variables:
      res: "{{ r.get('structured_response', {}) if r is mapping else {} }}"
  - variables:
      surface: "{{ (res.get('surface', 'unsure') if res is mapping else 'unsure') | lower }}"
      conf: "{{ (res.get('confidence', 0) if res is mapping else 0) | int(0) }}"
      why: "{{ (res.get('reason', '') if res is mapping else '') | string }}"
      rel: "{{ state_attr('sensor.fred_brain', 'release_at') | as_datetime(now()) }}"
  - action: input_text.set_value
    target: { entity_id: input_text.fred_camera_result }
    data:
      value: >-
        {{ (now().strftime('%H:%M') ~ ' · ' ~ ({'dry': 'Dry', 'damp': 'Damp', 'wet': 'Wet'}.get(surface, 'Unsure' if res else 'No answer from the AI'))
           ~ ((' (' ~ conf ~ '%)') if res else '') ~ (' · ' ~ why if why else '')
           ~ (' · test only' if trigger.id == 'manual' else ''))[:250] }}
  - if:
      - { condition: trigger, id: auto }
    then:
      - choose:
          - conditions: "{{ surface == 'dry' and conf >= 60 }}"
            sequence:
              - action: input_datetime.set_datetime
                target: { entity_id: input_datetime.fred_camera_saw_dry_at }
                data: { timestamp: "{{ now().timestamp() | int }}" }
              - action: input_datetime.set_datetime
                target: { entity_id: input_datetime.fred_camera_wait_until }
                data: { timestamp: "{{ now().timestamp() | int }}" }
          - conditions: "{{ surface in ['wet', 'damp'] }}"
            sequence:
              - action: input_datetime.set_datetime
                target: { entity_id: input_datetime.fred_camera_wait_until }
                data: { timestamp: "{{ ([rel, now() + timedelta(minutes=30)] | max).timestamp() | int }}" }
```

## Calibration automation

```yaml
alias: "Mower: calibration feedback"
mode: queued
triggers:
  - { trigger: state, entity_id: input_button.fred_feedback_grass_was_wet, id: wet }
  - { trigger: state, entity_id: input_button.fred_feedback_was_fine_to_mow, id: fine }
conditions:
  - alias: Ignore the button being restored after a restart
    condition: template
    value_template: "{{ trigger.from_state is not none and trigger.from_state.state not in ['unavailable', 'unknown'] }}"
actions:
  - variables:
      step: "{{ 15 if trigger.id == 'wet' else -15 }}"
  - choose:
      - conditions:
          - { condition: time, before: "13:00:00" }
        sequence:
          - variables:
              new_warm: >-
                {% set t = states('input_datetime.fred_dew_clear_warm_days')[:5].split(':') %}
                {% set m = [[t[0] | int(9) * 60 + t[1] | int(0) + step | int, 420] | max, 780] | min %}
                {{ '%02d:%02d:00' % (m // 60, m % 60) }}
              new_cool: >-
                {% set t = states('input_datetime.fred_dew_clear_cool_days')[:5].split(':') %}
                {% set m = [[t[0] | int(11) * 60 + t[1] | int(0) + step | int, 420] | max, 780] | min %}
                {{ '%02d:%02d:00' % (m // 60, m % 60) }}
          - action: input_datetime.set_datetime
            target: { entity_id: input_datetime.fred_dew_clear_warm_days }
            data: { time: "{{ new_warm }}" }
          - action: input_datetime.set_datetime
            target: { entity_id: input_datetime.fred_dew_clear_cool_days }
            data: { time: "{{ new_cool }}" }
          - action: logbook.log
            data:
              name: Mower calibration
              entity_id: input_datetime.fred_dew_clear_cool_days
              message: >-
                {{ 'Grass was wet' if trigger.id == 'wet' else 'Was fine to mow' }}: morning dew starts moved
                {{ 'later' if trigger.id == 'wet' else 'earlier' }} by 15 min (warm {{ new_warm[:5] }}, cold {{ new_cool[:5] }})
    default:
      - if:
          - { condition: trigger, id: wet }
        then:
          - action: input_number.increment
            target: { entity_id: input_number.fred_drying_time }
        else:
          - action: input_number.decrement
            target: { entity_id: input_number.fred_drying_time }
      - action: logbook.log
        data:
          name: Mower calibration
          entity_id: input_number.fred_drying_time
          message: >-
            {{ 'Grass was wet' if trigger.id == 'wet' else 'Was fine to mow' }}: base drying time now
            {{ states('input_number.fred_drying_time') }} h
```

## First results (Dec 2026)
- Night, raining: "wet, 85 % – distinct, bright reflections of the light source".
- Night, half an hour after rain stopped: "dry, 90 % – matte, no reflections". Plausible but hard to verify by eye in the dark, which is why automatic checks are daytime only.
