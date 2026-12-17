# The gateway: build and test notes

A two-port CAN gateway that sits between the Miimo's display and its main board. It forwards everything both ways, and on request rewrites one frame so the mower goes home and stays there. When it's unpowered, crashed or switched off, two relays wire the display straight back to the harness, so the mower is completely stock.

**Status (Dec 2026):** built on stripboard, fitted in an HRM310 and tested over a full cycle. Forwarding works, and "hold at home" from Home Assistant keeps the mower on the dock, sends it home from mid-mow, and releasing it sends the mower back out. The short comms errors seen with firmware 3 have not come back since firmware 4 (see [Comms errors](#comms-errors-fixed-in-firmware-4)). Home Assistant takes back control automatically after the mower is restarted (see [`home-assistant.md`](home-assistant.md)).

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

**Access:** the keypad/display unit can be lifted out on its own to reach the gateway underneath. It's fiddlier, but you don't have to take the top shell off or disconnect the STOP (cover) switch. Open the cover and undo the **six screws** around the keypad (two at the front, two at the rear, one on each side), then ease the keypad up. Refit all six afterwards so the seal is even.

<img src="images/keypad-access-1.jpg" alt="Cover open, keypad unit in its recess" width="380"> <img src="images/keypad-access-2.jpg" alt="Reaching a keypad screw with the cover open" width="380"> The external antenna, if fitted, is stuck inside the sealed enclosure, so nothing passes through the seal.

## Firmware
[`esphome/miimo-gateway.yaml`](../esphome/miimo-gateway.yaml) (ESPHome, ESP-IDF):
- Both buses in NORMAL mode (the gateway ACKs on both segments).
- Relays are refused below 7 V. It drops to bypass if the supply falls below 6 V, after 20 consecutive TX failures (then reboots to clear a stuck resend), or, if the optional silence watchdog is on, when either side goes quiet for more than 100 ms.
- Wi-Fi power saving off, and **no reboot on a long Wi-Fi or Home Assistant drop-out** (`reboot_timeout: 0s`), so a weak signal at the far end of the garden never drops the relays or the hold.
- Home Assistant entities: relays switch, hold at home switch, hold status, gateway state, frames/s each side, forwarded frames/s, TX errors, patched frames/s, display mode byte, screen (decoded), mode (decoded), homing / driving / on dock / charging / service-mode flags, battery %, voltage, current, dock voltage, supply voltage, Wi-Fi.
- Diagnostics: main-loop gap and display-frame gap (worst per 10 s), late display frames (> 30 ms), and raw 0x080 / 0x081 / 0x300 p06 / 0x301 / 0x3A0 frames published on change (0x080's key-code byte is never published, so a typed PIN can't leak).
- Bench-only test buttons (refused below 10 V, so they can never fire inside the mower).
- **Switch to bypass before any OTA update.** Flashing while in circuit drops the relays mid-traffic and logs a fault.

The YAML in this repo is **firmware 9**, exactly what runs in our mower.

### Firmware 9 (17 Dec 2026, ESPHome 2026.12.1)
Status texts and sensors only; forwarding and the hold are unchanged.
- **Lid from the right bit.** 0x080 b0 bit 0x08 (used as "cover" before) also sets after a lift alarm with the lid shut, so the mode said "Cover open / stopped" with the lid closed. The lid now comes from 0x081 b1 0x20. New texts: "Stopped, lid shut", and hold status "Blocked: stopped, needs Enter".
- **New binary sensors**, so Home Assistant needn't decode hex: Fred lid open, Fred lift alarm (0x3A0 b1 0x02, latched until Enter), Fred warning active (0x081 b3 0x80), Fred switching off (0x080 b2 0x80). Each stays unknown until its frame has been seen. "Switching off" turned out not to fire before a timeout switch-off (the power goes instantly), so it's diagnostic only.
- **Fred paused (needs Enter)** now uses the real lid bit, so it also works after a fault.
- **Screen 0x0A** reads Charging / Charged only on the dock; off the dock it shows what the mower is doing (Mowing / Homing) or "No boundary signal" / "Idle, off the dock".
- **Raw 0x3A0 is published when it is all zeros** too (before, it stuck at its last non-zero value).
- **"Log raw boundary frames"** switch (off at boot) publishes raw 0x091 for a planned boundary-wire health check.
- Built on **ESPHome 2026.12.1 (ESP-IDF 6.1.1)**. Our forwarding code needed no change for 2026.12's new CAN frame type. Before/after on the same mower: forwarding 110–120 / 152 frames/s each way, all forwarded; worst main-loop gap 20.2–21.5 ms (21.1 on firmware 8); 0 TX errors; Wi-Fi unchanged (−47 to −56 dBm); remembered switches kept across the update; no new fault-log entries after lid, lift, boundary-fault, keypad and menu tests.

### Firmware 7 (11 Dec 2026)

- **Hold mimics the keypad Stay screen.** The display sends two things the main board sees: the command (0x080) and its current screen ID (0x300 page 06, byte 6). A real keypad Home → Stay sends command `02 03 3A …` **and** screen 0x14. Our hold rewrote only the command, so the main board saw "Stay" with the display's own screen ID (0x07 homing, 0x06 mowing…). Firmware 7 also rewrites that byte to **0x14**, only in display → main frames and only while the hold is actually patching 0x080. Result: on the bus, the hold is now identical to a genuine keypad Stay. **The mower's behaviour didn't change** — it already obeyed 0x080 alone — but there's no longer any difference from the OEM sequence, so it's on by default. Switch: "Hold: mimic keypad Stay screen" (config, hidden in our HA); turn it off only for A/B debugging. 0 TX errors and no new faults with it running.
- New sensors: **Fred paused (needs Enter)** (lid shut after STOP, command 0x00 — only Enter on the keypad restarts it, HA can't), **Fred spiral cut** (0x301 b2 0x80), left/right wheel speed and blade speed (0x331), blade drive level (0x311), boundary signal 1/2 (0x091 b2/b3), patched 0x300 frames/s.
- Screen labels: 0x09 = **Paused (press Enter)**, 0x05 = boundary turn after a spiral.

## Test results (HRM310, main board 2.5.0, display 1.2.1)
1. **Bench:** 5 V and 3.3 V rails correct, relays switch from HA, bypass 0.2 Ω per wire, terminators 117–120 Ω. Forwarding and TX proven both ways using an MCP2515 board as the other node.
2. **In the mower, forwarding only:** display side 120 frames/s ↔ main board side 152 frames/s, all forwarded, 0 TX errors. Menus, PIN, fault history and the Help screen (which fetches the main board's version through the gateway) all normal. Switching the relays in caused no errors. Power cycling is clean: the relays drop at power-off and it boots in bypass.
3. **Hold, cover open:** reports "Blocked: cover open" and patches nothing. ✅
4. **Hold, started off the dock in Auto:** within 3 s the main board went from driving to homing, and the display then showed "Homing". ✅
5. **Hold, mid-mow:** mowing in Auto, hold switched on from HA → homing 3 s later → docked and charging about a minute later. ✅ The blades run for about a second at the switch-over (Auto had started them; homing stops them) and the quick double beep on docking is the mower's normal charge-start sound.
6. **Hold on the dock (firmware 4):** docked and charging in Auto inside a timer slot, hold on. It finished charging and **stayed on the dock** (normally it would leave). No special "docked" pattern needed. ✅
7. **Release:** hold off → driving 16 s later and mowing. Releasing the hold is how you send it back out. ✅
8. **Mowing through the gateway:** 3½ min plain forwarding, then hold → homed (it missed the dock once and found it on the second lap, which looks like a normal miss) → docked and charging. ✅
9. **About an hour in circuit** (menus, timer edits, PIN, docked hold, release, mowing, homing, docking, power-off): **no new entries in the fault log**, 0 TX errors, never dropped to bypass.
10. **A full day in circuit (11 Dec 2026, firmware 6 → 7 by OTA):** mowing, a spiral cut, paused/resumed, many STOP/Enter presses, a 1½-hour docked soak under hold, and about a dozen send-homes from HA and the keypad. **Zero faults in the mower's log, 0 TX errors all day.** Kiosk mode changes act in under a second. The few late display frames were the display redrawing on key presses, plus two gateway-side blips of ~0.2 s exactly at Home Assistant API reconnects (harmless; no fault).

So **the main board obeys a rewritten 0x080**, with no cover-close needed, on and off the dock.

## Comms errors (fixed in firmware 4)
With firmware 3 in circuit the display occasionally showed a short display ↔ main board comms error, twice logged as **3A071**, during plain forwarding as well as with hold on. TX errors stayed at 0, so it was timing, not wiring. Each time the mower beeped, recovered and carried on by itself. A third (3A031) was our own fault: an OTA flash while in circuit.

Most likely cause: Wi-Fi power saving, which lets the radio sleep between access-point beacons (~100 ms) and can stall a single-core C6's main loop. Not proven (the timing meters only came in firmware 4), but every comms error predates the fix and there have been none since. The mower tolerates display gaps of at least 40 ms without complaint (seen on screen redraws), so the comms-fault threshold is probably somewhere around 50–300 ms. The gateway's worst loop gap now stays around 21 ms.

Firmware 4 turned Wi-Fi power saving off, stopped Wi-Fi drop-outs from rebooting the gateway, deepened the receive queues and added latency meters. Since then: no comms errors in about an hour in circuit. The meters showed the gateway's own loop staying at ~21 ms throughout; the few late display frames (up to ~42 ms) came from **the display itself pausing**, e.g. while it saves a timer edit, not from the gateway. A dedicated forwarding task wasn't needed.

## Wi-Fi — set GPIO3 low on the XIAO ESP32-C6!
Firmwares 1–5 never drove **GPIO3**, which enables the XIAO C6's antenna RF switch. With the board bagged and fully enclosed under the keypad, the onboard antenna read −82 to −87 dBm in the garage (and −86 to −93 at the dock, with brief drop-outs at the far end of the lawn). Firmware 6 drives GPIO3 low at boot: **same spot, mower untouched, the onboard antenna went to −63 to −67 dBm, about 20 dB better.**

Firmware 6 also adds an "External antenna" switch (GPIO14 high = U.FL socket), remembered across boots, which falls back to the onboard antenna by itself if Wi-Fi has been down for 90 s on the external one. With GPIO3 fixed, an external antenna is optional extra margin. A/B test with a TE Connectivity 2118309 dual-band PCB antenna (3.7 dBi, U.FL) stuck inside the top shell, mower static in the same spot: onboard −57 to −61 dBm, **external −52 dBm**, back to onboard −57 to −60. About **+6 dB** on top of the GPIO3 fix (≈ +25–30 dB in total versus firmware 5).

**At the dock** (the weakest spot, mower fully enclosed, external antenna): **−53 to −56 dBm**, against −86 to −93 dBm before. About 35 dB better, and well clear of trouble; no extra access point needed.
**Furthest point of the garden** (signal through two external walls, internal stud walls and a fridge): **−67 to −69 dBm**. Fine everywhere.

## Missed dockings: it was the boundary wire
Watching every homing closely for the first time, the mower sometimes followed the wire home, drove past the dock and did another lap (once four laps / 18 minutes). It happened with the hold, with the mimic on and off, and its own return history showed 10- and 11-minute returns from before, so it wasn't the gateway. It follows the wire home at an offset (here about one and a half mower-widths inside) and has to sense the dock in time to step onto the wire; a weak or patchy loop signal makes it miss that cue.

The cause: an old "temporary" repair in the boundary wire — a standard lever connector, two years in the ground. One wire fell out at a touch, the other was corroded, and the connector was packed with soil (a leakage path to earth when wet). Replaced with a **gel-filled boundary-wire connector**, corroded wire cut back to clean copper: **5 out of 5 first-time dockings** straight afterwards.

Also learned: the station switches the wire signal **off** while the mower sits on it (its signal check shows level 1, all sensors "lost", station OFF on the dock; level 10 as soon as it's lifted off), and 0x091 reads 12 / 12 at that moment — so 12 means "no signal", not "strong".

## Still to do
- A supervised lawn run on firmware 9 (hold on the dock, release, hold mid-mow, docking).
- Fault codes: capture lifted / tilt / obstruction while mowing and rebuild the 3A0xx code in HA (see [`can-decode.md`](can-decode.md)).
- Conformal coat and a proper PCB after a season on the stripboard.
