# The gateway: build and test notes

A two-port CAN gateway that sits between the Miimo's display and its main board. It forwards everything both ways, and on request rewrites one frame so the mower goes home and stays there. When it's unpowered, crashed or switched off, two relays wire the display straight back to the harness, so the mower is completely stock.

**Status (Dec 2026):** built on stripboard, fitted in an HRM310 and tested. Forwarding works and "hold at home" sends the mower home, both when starting from off the dock and from mid-mow all the way onto the dock. One known issue, forwarding latency, is being fixed in the next firmware (see [Known issue](#known-issue-short-comms-errors)).

![The finished gateway on stripboard: two relays (left), two TJA1051 transceivers on adapters (centre), XIAO ESP32-C6 (right). Leads: display CAN pair, harness CAN pair, +8 V / ground.](images/gateway-board.jpg)

## How it works

```
Display ── CAN A ── [ TJA1051 A ]── ESP32-C6 ──[ TJA1051 B ] ── CAN B ── main board (+ service port)
   └──────────── relays de-energised = wired straight through, gateway absent ────────────┘
```

- The display decides the mode and broadcasts it in **0x080** every 20 ms. The main board follows it.
- **Hold at home** = on display → main board frames, **ID 0x080 only**, replace bytes 1–6 with the genuine Stay pattern `02 03 3A 00 00 00`. Byte 0 (UI/cover flags) and byte 7 (key code) are left alone. Every other ID, and the whole main → display direction, pass through untouched.
- **Never patches** while the cover is open, the mower is stopped/paused (b1 = 0x00), a test screen is open (b1 = 0x48), the PIN screen is showing (b2 = 0x02), or the main board reports service mode.
- It only ever patches **towards Stay**. Turning hold off gives the mower its own mode back. It never creates Auto/Manual and never touches STOP, cover, lift or tilt.
- Hold state lives in Home Assistant. The gateway boots with hold off and the relays out.

## Hardware

| Part | Notes |
|---|---|
| Seeed XIAO ESP32-C6 | Has **two** on-chip CAN (TWAI) controllers, which is what a gateway needs. |
| 2 × NXP TJA1051T/3 | On SOIC-8 → DIP adapters. VCC 5 V, VIO 3.3 V from the XIAO (no level shifters), S → GND. 100 nF on VCC and VIO. |
| 2 × Panasonic TQ2-4.5V DPDT relays | Non-latching. The 4.5 V coil is Panasonic's recommendation for a 5 V transistor drive. Coils in parallel on one BC337. |
| BC337 + 1 kΩ base + 10 kΩ base pull-down + 1N4148 flyback | The pull-down keeps the relays out (bypass) while the ESP boots or resets. |
| 2 × 120 Ω 1 W | Terminator for each new bus segment, switched in with the relays. |
| TRACO TSR 1-2450 | 5 V switching regulator, fed from the display's +8 V. 10 µF on its input and output. |
| 20 kΩ / 6.8 kΩ divider | Supply sense into an ADC pin (8 V → ~2 V). |

### Relays
- **K1:** COM = display CAN pair; NC = harness CAN pair (the bypass path); NO = transceiver A + its 120 Ω.
- **K2:** COM = harness CAN pair; NO = transceiver B + its 120 Ω; NC unused.
- De-energised: display joined straight to the harness and both transceivers disconnected, so the bus is exactly as Honda built it (about 60 Ω).
- Energised: display ↔ A, harness ↔ B, each segment terminated at both ends.

### Pin map (XIAO ESP32-C6)
| Function | XIAO pin | GPIO |
|---|---|---|
| CAN A RX (display side) | D7 | 17 |
| CAN A TX | D10 | 18 |
| CAN B RX (main board side) | D5 | 23 |
| CAN B TX | D8 | 19 |
| Relay drive (via BC337) | D4 | 22 |
| +8 V sense | D0 | 0 |

D6 is avoided (UART0 TX, boot log).

### Power
From the display's own **+8 V** (display connector pin 2), which the main board switches off when the mower is off. So the gateway draws nothing when the mower is off, and loses power at exactly the same moment as the display. The relays drop out and the mower carries on stock. Measured: 8.2 V, held steady with a 175 mA test load. The gateway draws about 115 mA with the relays in.

⚠️ **Never connect USB while the 8 V (or a bench supply) is connected.** There's no back-feed diode.

### Fitting
The CAN pair is cut near the display connector and joined with lever connectors: display blue/green → K1 COM, harness blue/green → K2 COM and K1 NC. +8 V and ground are tapped the same way. The REPRO line, power-on line and stop signal are left alone. To go back to stock, join blue to blue and green to green. Everything stays inside the mower's sealed electronics area under the keypad. Wrap the board in Kapton or a plain plastic bag (not a metallised one, which kills Wi-Fi).

## Firmware
[`esphome/miimo-gateway.yaml`](../esphome/miimo-gateway.yaml) (ESPHome, ESP-IDF):
- Both buses in NORMAL mode (the gateway ACKs on both segments).
- Relays are refused below 7 V. It drops to bypass if the supply falls below 6 V, after 20 consecutive TX failures (then reboots to clear a stuck resend), or, if the optional silence watchdog is on, when either side goes quiet for more than 100 ms.
- Home Assistant entities: relays switch, hold at home switch, hold status, gateway state, frames/s each side, forwarded frames/s, TX errors, patched frames/s, display mode byte, homing / driving / service-mode flags, supply voltage, Wi-Fi.
- Bench-only test buttons (refused below 10 V, so they can never fire inside the mower).
- **Switch to bypass before any OTA update.** Flashing while in circuit drops the relays mid-traffic and logs a fault.

## Test results (HRM310, main board 2.5.0, display 1.2.1)
1. **Bench:** 5 V and 3.3 V rails correct, relays switch from HA, bypass 0.2 Ω per wire, terminators 117–120 Ω. Forwarding and TX proven both ways using an MCP2515 board as the other node.
2. **In the mower, forwarding only:** display side 120 frames/s ↔ main board side 152 frames/s, all forwarded, 0 TX errors. Menus, PIN, fault history and the Help screen (which fetches the main board's version through the gateway) all normal. Switching the relays in caused no errors. Power cycling is clean: the relays drop at power-off and it boots in bypass.
3. **Hold, cover open:** reports "Blocked: cover open" and patches nothing. ✅
4. **Hold, started off the dock in Auto:** within 3 s the main board went from driving to homing, and the display then showed "Homing". ✅
5. **Hold, mid-mow:** mowing in Auto, hold switched on from HA → homing 3 s later → docked and charging about a minute later. ✅ (The blades spun for about a second at the switch-over, and there were two beeps on docking. Still to check whether a normal Home press does the same.)

So **the main board obeys a rewritten 0x080**, with no cover-close needed. That was the big open question.

## Known issue: short comms errors
With the gateway in circuit, the display occasionally shows a short display ↔ main board comms error, sometimes logged as **3A071**. It happens with plain forwarding as well as with hold on, and never with the gateway in bypass. TX errors stay at 0, so the wiring is fine; it's timing.

The cause is very likely latency. Firmware 3 forwards frames from ESPHome's main loop on a single-core chip that also runs Wi-Fi and the HA API. Now and then a frame is held up for tens of milliseconds, or lost when the receive queue overflows, and the 20 ms display ↔ main board exchange notices. A bigger buffer alone wouldn't fix it: it stops frames being lost but delivers them late in a burst.

**Firmware 4 plan:**
- forward from a dedicated high-priority task straight off the CAN driver, ahead of Wi-Fi;
- small receive and send queues as a safety net;
- Wi-Fi power saving off;
- fewer HA updates;
- counters for dropped frames, maximum forwarding delay and queue high-water marks, to prove it.

## Still to do
- Firmware 4 (latency, above).
- Docked hold: on the dock the display uses a different waiting mode, so match the genuine on-dock Stay frames instead of 0x02.
- Decoded status sensors (battery, state, mode, cover, errors) on the gateway itself.
- Lid-closed Wi-Fi check, then a permanent fit.
