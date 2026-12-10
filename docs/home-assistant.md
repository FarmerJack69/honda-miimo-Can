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
