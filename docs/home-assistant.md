# Home Assistant side

The gateway boots in **bypass with hold off** every time (it keeps no state in flash). That's deliberate: if the mower shuts itself down after an error (stuck, tipped, a toy in the way) and is switched back on, it runs as a stock Honda until Home Assistant takes over again. These helpers and automations make that takeover automatic, but only if Home Assistant was in control before.

Entity IDs below assume the ESPHome device is called `miimo-gateway`.

## Helpers (the remembered intent)
Two toggle helpers (Settings → Devices & services → Helpers → Toggle):
- `input_boolean.fred_ha_control` — on = HA manages the gateway (relays in); off = bypass, mower is stock.
- `input_boolean.fred_hold_at_home_wanted` — the hold state you want.

Weather automations (rain → hold, dry → release) only ever need to flip `input_boolean.fred_hold_at_home_wanted`.

## 1. Apply HA control to the gateway
Runs when either helper changes, and when the gateway reconnects after a boot. Waits for the +8 V supply, puts the relays in, then sets hold to the wanted state.

```yaml
alias: "Mower: apply HA control to gateway"
mode: restart
triggers:
  - trigger: state
    entity_id: input_boolean.fred_ha_control
    to: ["on", "off"]
    id: helper
  - trigger: state
    entity_id: input_boolean.fred_hold_at_home_wanted
    to: ["on", "off"]
    id: helper
  - trigger: state
    entity_id: switch.miimo_gateway_relays_gateway_in_circuit
    from: unavailable
    to: ["on", "off"]
    id: boot
conditions:
  - condition: not
    conditions:
      - condition: state
        entity_id: switch.miimo_gateway_relays_gateway_in_circuit
        state: unavailable
actions:
  - if:
      - condition: state
        entity_id: input_boolean.fred_ha_control
        state: "on"
    then:
      - if:
          - condition: state
            entity_id: switch.miimo_gateway_relays_gateway_in_circuit
            state: "off"
        then:
          - if:
              - condition: trigger
                id: boot
            then:
              - delay: { seconds: 5 }
          - wait_template: "{{ states('sensor.miimo_gateway_supply_in_8v_sense') | float(0) > 7 }}"
            timeout: { seconds: 20 }
            continue_on_timeout: false
          - action: switch.turn_on
            target: { entity_id: switch.miimo_gateway_relays_gateway_in_circuit }
          - wait_template: "{{ is_state('sensor.miimo_gateway_gateway_state', 'In circuit') }}"
            timeout: { seconds: 10 }
            continue_on_timeout: false
      - if:
          - condition: state
            entity_id: input_boolean.fred_hold_at_home_wanted
            state: "on"
        then:
          - action: switch.turn_on
            target: { entity_id: switch.miimo_gateway_hold_at_home }
        else:
          - action: switch.turn_off
            target: { entity_id: switch.miimo_gateway_hold_at_home }
    else:
      - action: switch.turn_off
        target: { entity_id: switch.miimo_gateway_hold_at_home }
      - action: switch.turn_off
        target: { entity_id: switch.miimo_gateway_relays_gateway_in_circuit }
```

## 2. Remember manual changes
If a person flips the gateway's hold or relays switch directly, copy that into the helpers. Changes the gateway makes by itself (booting, dropping to bypass as the mower powers down) and changes made by automations carry no user, so they're ignored and never wipe the intent.

```yaml
alias: "Mower: remember manual gateway changes"
mode: queued
triggers:
  - { trigger: state, entity_id: switch.miimo_gateway_hold_at_home, from: "off", to: "on", id: hold_on }
  - { trigger: state, entity_id: switch.miimo_gateway_hold_at_home, from: "on", to: "off", id: hold_off }
  - { trigger: state, entity_id: switch.miimo_gateway_relays_gateway_in_circuit, from: "off", to: "on", id: relays_on }
  - { trigger: state, entity_id: switch.miimo_gateway_relays_gateway_in_circuit, from: "on", to: "off", id: relays_off }
conditions:
  - condition: template
    value_template: "{{ trigger.to_state.context.user_id is not none }}"
actions:
  - choose:
      - conditions: [{ condition: trigger, id: hold_on }]
        sequence:
          - action: input_boolean.turn_on
            target: { entity_id: [input_boolean.fred_hold_at_home_wanted, input_boolean.fred_ha_control] }
      - conditions: [{ condition: trigger, id: hold_off }]
        sequence:
          - action: input_boolean.turn_off
            target: { entity_id: input_boolean.fred_hold_at_home_wanted }
      - conditions: [{ condition: trigger, id: relays_on }]
        sequence:
          - action: input_boolean.turn_on
            target: { entity_id: input_boolean.fred_ha_control }
      - conditions: [{ condition: trigger, id: relays_off }]
        sequence:
          - action: input_boolean.turn_off
            target: { entity_id: input_boolean.fred_ha_control }
```

Since the [weather brain](weather-brain.md): two more triggers on `input_boolean.fred_hold_at_home_wanted` (off→on id `wanted_on`, on→off id `wanted_off`), and a manual hold (`hold_on`/`wanted_on`) also sets `input_select.fred_mode` to "Stay home today", a manual release (`hold_off`/`wanted_off`) to "Go out today". That stops the weather brain undoing a manual choice; both go back to Weather-smart at midnight.

## 3. Stand down after a gateway fault
If the gateway drops itself to bypass because of TX errors or a silent bus, don't keep switching it back in. Turn HA control off (the mower stays stock) and leave a notification. Low-supply drops (the mower powering off) are not treated as faults.

```yaml
alias: "Mower: stand down after a gateway fault"
mode: single
triggers:
  - trigger: state
    entity_id: sensor.miimo_gateway_gateway_state
    to: ["Bypass (TX errors)", "Bypass (silence)"]
actions:
  - action: input_boolean.turn_off
    target: { entity_id: input_boolean.fred_ha_control }
  - action: persistent_notification.create
    data:
      notification_id: mower_gateway_fault
      title: "Mower: gateway dropped to bypass"
      message: >
        The gateway dropped to bypass ({{ trigger.to_state.state }}) at {{ now().strftime('%H:%M:%S') }}.
        HA control is off, so the mower is running stock. Check its fault log, then turn HA control back on.
```

## Tested (Dec 2026)
Mower switched on in the garage: the gateway came online in bypass, and about 5 s later Home Assistant had the relays in and hold back on (shown as "Blocked: cover open" until the PIN was entered and the cover closed, as designed).

Note: the mower's own display keeps showing its own mode (e.g. Auto) while it's being held. Hold status is shown in Home Assistant, not on the mower.

## 4. Phone alerts (optional)
Added 17 Dec 2026. Everything is off until someone switches it on, and deleting the automation removes it completely.

**What it sends** (`automation.fred_phone_alerts` spots the event, `script.fred_notify` decides who gets it):

| Category | When | Badge |
|---|---|---|
| lifted | Lift alarm latched (0x3A0 b1 0x02) with the lid shut, for 15 s | mdi:alert, red |
| stuck | Lid shut, no lift alarm, and the warning bit (0x081 b3 0x80) or keypad mode Paused / stopped, for 45 s. The message says which: no boundary signal, waiting for Enter, or a fault code on screen | mdi:alert, red |
| lost | Gateway unavailable for 5 min after being off the dock, unless the lid was last seen open | mdi:wifi-off, orange |
| gateway | Gateway dropped to bypass (TX errors / silence) | mdi:chip, purple |
| left | Off the dock for 2 min (not while open or paused) | mdi:robot-mower, green |
| docked | Back on the dock for 2 min after being out for more than 2 min, with time mowed today | mdi:home-lightning-bolt, teal |
| plan | The weather brain switched between hold and free, for 2 min | the brain's own icon and colour |

- The lid comes from the lid bit, not the keypad mode: lid open = someone is with the mower = no alert.
- Each problem has its own notification tag, so a new one arrives as a new alert; leaving the dock or docking clears the problem alerts.
- Hibernating mutes everything except gateway faults.
- iPhone badges use the companion app's `notification_icon`, `notification_icon_color` and `color`, and need a title.

**Settings, per person** (all helpers, so nothing is hidden):
- `input_boolean.fred_notify`: master switch for everyone.
- `input_boolean.fred_notify_<who>`: send me Fred alerts. `input_boolean.fred_notify_<who>_iphone`: send to that phone.
- `input_select.fred_notify_<who>_<category>`: Off / On / Critical for lifted, stuck, lost, gateway; Off / On for left, docked, plan. **Critical** sends an iOS critical alert (`push: {interruption-level: critical, sound: {name: default, critical: 1, volume: 1.0}}`), which sounds even on silent; the companion app needs critical-alert permission.
- `input_datetime.fred_notify_quiet_from` / `_quiet_until`: left, docked and plan alerts are dropped (not queued) in quiet hours. Problems always come through.
- Don't give these helpers an `initial:` value, or a restart resets everyone's choices.

**Settings window:** [`homeassistant/fred-notify-dialog.js`](../homeassistant/fred-notify-dialog.js), added as a dashboard resource (JavaScript module). It shows a person dropdown, the "send me" switch, the problem and everyday tiles (tap cycles Off → On → Critical), the phone, and Cancel / Save; nothing changes until Save. Open it from any card that fires `ll-custom` with `fred_notify_settings`, e.g. a custom:button-card with:

```yaml
tap_action:
  action: fire-dom-event
  fred_notify_settings: {}
```

Edit `PEOPLE` at the top of the file to match your household (it opens on whoever's Home Assistant user name starts with that name).

**The script** (people and notify services are examples):

```yaml
alias: "Fred: send phone alert"
mode: queued
max: 10
fields:
  category: { required: true, selector: { select: { options: [lifted, stuck, lost, gateway, left, docked, plan, clear, test] } } }
  title: { selector: { text: {} } }
  message: { selector: { text: { multiline: true } } }
  tag: { selector: { text: {} } }
  only: { description: "Test only: send to just this person", selector: { text: {} } }
  icon: { selector: { icon: {} } }
  color: { selector: { text: {} } }
variables:
  people:
    - { who: alex, send: notify.mobile_app_alex_phone }
    - { who: sam, send: notify.mobile_app_sam_phone }
  problem_cats: [lifted, stuck, lost, gateway]
sequence:
  - if:
      - "{{ category != 'test' }}"
      - condition: state
        entity_id: input_boolean.fred_notify
        state: "off"
    then: [{ stop: Phone alerts are off }]
  - if:
      - "{{ category in ['left', 'docked', 'plan'] }}"
      - condition: time
        after: input_datetime.fred_notify_quiet_from
        before: input_datetime.fred_notify_quiet_until
    then: [{ stop: Quiet hours }]
  - repeat:
      for_each: "{{ people }}"
      sequence:
        - variables:
            who: "{{ repeat.item.who }}"
            lvl: >-
              {% if category in ['test', 'clear'] %}On{% else %}{{ states('input_select.fred_notify_' ~ repeat.item.who ~ '_' ~ category) }}{% endif %}
        - if:
            - >-
              {% set on = is_state('input_boolean.fred_notify_' ~ who, 'on') %}
              {% set phone = is_state('input_boolean.fred_notify_' ~ who ~ '_iphone', 'on') %}
              {% if category == 'test' %}{{ phone and (who == only if only | default('', true) else on) }}
              {% else %}{{ on and phone and lvl in ['On', 'Critical'] }}{% endif %}
          then:
            - action: "{{ repeat.item.send }}"
              continue_on_error: true
              data:
                title: "{{ '' if category == 'clear' else title | default('Fred', true) }}"
                message: "{{ 'clear_notification' if category == 'clear' else message | default('Test alert.', true) }}"
                data:
                  tag: "{{ tag | default('fred_' ~ category, true) }}"
                  group: fred
                  url: /fred-mower/app
                  notification_icon: "{{ icon | default('mdi:robot-mower', true) }}"
                  notification_icon_color: "#FFFFFF"
                  color: "{{ color | default('#D93025' if category in problem_cats else '#2E9E6B', true) }}"
                  push: >-
                    {% if lvl == 'Critical' and category in problem_cats %}{{ {'interruption-level': 'critical', 'sound': {'name': 'default', 'critical': 1, 'volume': 1.0}} }}
                    {% else %}{{ {'interruption-level': 'time-sensitive' if category in problem_cats else 'active'} }}{% endif %}
```

**Tested 17 Dec 2026:** stuck (boundary fault and paused), lifted, lost contact (after the mower's own ~30 min switch-off) and test all arrived. Left and docked are still to be seen live.
