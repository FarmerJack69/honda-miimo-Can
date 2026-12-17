# honda-miimo-can 🌱🤖

**Make a "dumb" Honda Miimo HRM310 / HRM520 robot mower work with Home Assistant: a small ESP32 CAN gateway inside the mower, plus weather-smart mowing.**

> ✅ **Status (Dec 2026): working end to end on our HRM310.** A two-port CAN gateway between the display and the main board lets Home Assistant keep the mower on its dock, send it home mid-mow and let it back out, and reads battery, state and charging. No comms faults since gateway firmware 4 — on 11 Dec 2026 it ran a full day in circuit (mowing, a spiral cut, pauses, dozens of STOP/Enter presses, an OTA flash, a 1½-hour docked hold and many send-homes) with **zero faults in the mower's own log and zero TX errors**. Home Assistant takes back control automatically after the mower restarts. On top of that, a **weather brain** keeps it in when it's raining, still drying or dewy and explains why, with an **optional** camera check of a wet patio via an image AI.
>
> This is an independent community project. It is not affiliated with, endorsed by, or supported by Honda. You modify your own mower at your own risk.

Discussion: [Home Assistant Community thread](https://community.home-assistant.io/t/honda-miimo-hrm310-520-robot-mower-home-assistant-via-its-hidden-can-bus-esphome/1037576)

## Why
The HRM310/520 has no app, Bluetooth or Wi-Fi. Newer "Live" Miimos are rebadged Bosch Indego units and work with the Indego integration, but the 310/520 has had **nothing**. What this project gives you:
- **Hold at home / go** from Home Assistant — works on the dock and mid-mow; the mower's own timer still decides *when* it mows.
- **Status in Home Assistant:** battery %, voltage, current, on dock, charging, mowing / homing / waiting, cover, lift and warning flags.
- **Weather-smart mowing:** stays in when it's raining or rain is due, waits for the grass to dry (humidity, temperature, wind and solar adjusted), waits for morning dew, cuts before a long wet spell — [`docs/weather-brain.md`](docs/weather-brain.md).
- **Optional camera check** (LLM Vision): looks at a patio before letting the mower out and can let it go early if it's already dry — [`docs/camera-check.md`](docs/camera-check.md).
- **Fail-safe:** unpowered or faulty, the gateway's relays put the mower back to 100 % stock.

## How it works
**The display owns the mode.** It broadcasts its decision (Auto, Home, Manual, PIN screen…) in frame 0x080 every 20 ms and the main board simply follows. Nothing sent from the outside can change that — the display never listens (see [Lessons learned](#lessons-learned-the-service-port)). So the gateway **sits in the middle**: it cuts the CAN pair at the display's connector, forwards everything, and when Home Assistant asks for "hold at home" it rewrites the display's 0x080 to the Stay pattern on its way to the main board.

```
Display ── CAN A ── [ transceiver A ]── ESP32-C6 ──[ transceiver B ] ── CAN B ── main board (+ service port)
   └───────────── relays de-energised = wired straight through, gateway absent ─────────────┘
```

## The gateway
- **Default: transparent forwarding** in both directions.
- **"Hold at home"** = on frames from display → main board, rewrite 0x080 to the Stay pattern. **"Go"** = stop rewriting, and the mower follows its own timers again. The gateway can only ever keep the mower home; it never synthesises Auto/Manual or touches STOP, cover, lift/tilt or test bits.
- **Fail-safe:** two non-latching DPDT relays (Panasonic TQ2) wire the display straight to the harness whenever the gateway is unpowered, crashed or watchdogged — the mower is then 100 % stock.
- **Hardware:** Seeed XIAO ESP32-C6 (it has **two** on-chip CAN controllers), 2 × NXP TJA1051T/3 transceivers (5 V bus side, 3.3 V logic via VIO — no level shifting), 120 Ω on each new segment, stripboard. Parts list, relay wiring and pin map in [`docs/gateway.md`](docs/gateway.md); firmware in [`esphome/miimo-gateway.yaml`](esphome/miimo-gateway.yaml). Wi-Fi to Home Assistant; it also publishes every decoded status value.
- **Power:** from the display's own **+8 V supply**, which is switched (0 V when the mower is off), through a TRACO TSR 1-2450 to 5 V. Measured: the display rail comes from a switching regulator on the main board; it held **8.23 V with a 47 Ω (~175 mA) test load** plus the buzzer, regulator cold. So no battery tap, and zero drain when the mower is off.
- **Installation:** inside the mower's own sealed electronics compartment under the keypad, so nothing has to leave the IPX4 seal. Only four wires are involved (see below).
- Firmware rule: the mower powers itself off after an error, so the gateway treats every boot as a cold start — pass-through until Home Assistant says otherwise; no state kept in flash.

<img src="docs/images/gateway-board.jpg" alt="The finished gateway on stripboard" width="420">

_The finished gateway: relays (left), transceivers (centre), XIAO ESP32-C6 (right); display pair, harness pair, +8 V/ground leads._

### Display connector (8-way, 2.0 mm pitch)
| Pin | Colour | Signal | Gateway |
|---|---|---|---|
| 1 | Red | Re-programming line (same net as the service-port red) | untouched — never drive |
| 2 | Red | **+8 V display supply** (switched) | tapped for power |
| 3 | Blue | **CAN-H** | cut → through the gateway |
| 4 | Green | **CAN-L** | cut → through the gateway |
| 5 | Black | **Ground** | tapped |
| 6 | Yellow | Power-on/hold line (On key → main board) | untouched |
| 7 | — | not fitted | — |
| 8 | Brown | Stop signal (main board → display) | untouched |

Termination measured: ~120 Ω inside the display, ~123 Ω looking into the harness. Meter both reds before cutting anything (pin 2 ≈ 8.2 V with the mower on, pin 1 ≈ 0.2 V).

### Results
- **Forwarding:** display side 120 frames/s ↔ main board 152 frames/s, all forwarded, 0 TX errors; menus, PIN, fault history and the Help screen all normal through the gateway. Switching the relays in and out is clean.
- **Hold at home works.** The main board obeys a rewritten 0x080 with no cover-close needed. Started off the dock in Auto → homing within 3 s. **Mid-mow → homing 3 s after switching hold on in Home Assistant → docked and charging.**
- **Hold on the dock works** (it stays put after charging even inside a timer slot), and **releasing hold sends it back out**.
- **Comms errors fixed in firmware 4** (Wi-Fi power saving off, no reboot on Wi-Fi drop-outs): about an hour in circuit with nothing new in the fault log. The occasional late display frame turned out to be the display itself pausing.
- **Wi-Fi fixed in firmware 6:** the XIAO ESP32-C6's RF switch (GPIO3) must be driven low; that alone gave ~20 dB. An optional external antenna (U.FL, switchable from Home Assistant, auto-fallback) adds ~6 dB. Now −53 dBm at the dock and −67…−69 dBm at the far end of the garden, with the gateway sealed inside the mower.
- **A full day in circuit** (menus, timer edits, docked hold, release, mowing, hold mid-mow, homing, docking, lift alarm, switch-off): no comms faults in the mower's fault log.
- **Firmware 7 (11 Dec 2026): the hold now matches a real keypad "Stay" exactly.** Besides the command frame (0x080), the display also tells the main board which screen it is showing (0x300 page 06). A genuine keypad Stay shows screen 0x14; our hold used to leave the display's own screen ID (e.g. 0x07) in place. The gateway now rewrites that one byte to 0x14 as well, but only while it is actively holding, so on the bus the hold is indistinguishable from someone pressing Home → Stay on the keypad. It **didn't change how the mower behaves** (it already obeyed 0x080), but it removes the last difference from the OEM sequence, so we leave it on. It's a hidden config switch in Home Assistant ("Hold: mimic keypad Stay screen") that you'd only turn off for A/B debugging. Firmware 7 also adds paused / spiral-cut / wheel / blade / boundary-signal sensors — see [`docs/gateway.md`](docs/gateway.md).
- **Firmware 8 (14 Dec 2026):** housekeeping only, no change to forwarding or the hold. The board LED no longer lights while in circuit (it's sealed inside the mower), the Stay-screen mimic switch defaults to on, the API key and fallback hotspot password come from `secrets.yaml` (`miimo_gateway_api_key`, `miimo_gateway_ap_password`), and two screen labels are clearer: 0x05 is **Heading to start point** (following the wire out to a remote start point) and 0x0A reads **Charging** or **Charged** from the charging flag.
- **Firmware 9 (17 Dec 2026, ESPHome 2026.12.1):** correct lid / lift / warning status. The lid is read from its own bit (the old "cover" bit also sets after a lift alarm), plus new lid-open, lift-alarm, warning-active and switching-off sensors, off-dock screen labels and an optional raw boundary-signal logger. Same forwarding figures as firmware 8 on the new ESP-IDF 6.1.1 build, no faults. Details in [`docs/gateway.md`](docs/gateway.md).
- **Missed dockings were the boundary wire, not the gateway.** Watching homings closely for the first time, the mower sometimes drove past the dock and did another lap (about one homing in three that evening, with and without the extra rewrite). The cause turned out to be an old "temporary" repair: a standard lever connector in the boundary wire, two years in the ground, corroded and packed with soil — leaking to earth when wet and weakening the loop signal. Replaced with a gel-filled boundary-wire connector: **5 out of 5 first-time dockings straight after.** If your Miimo misses the dock in wet weather, check the wire joints.
- **Fault codes** (3A0xx) aren't sent as numbers: the main board sends raw sensor states plus one "warning active" flag, and the display works out the code. See [`docs/can-decode.md`](docs/can-decode.md).

Full details: [`docs/gateway.md`](docs/gateway.md).

## Home Assistant
- **Control and restart handling:** helpers and three automations so Home Assistant re-applies hold after the mower restarts, remembers manual changes, and stands down if the gateway faults — [`docs/home-assistant.md`](docs/home-assistant.md).
- **Weather brain** (forecast only, no extra hardware): modes (Weather-smart, Stay home today, Go out today, Stay home, Follow his timer, Hibernating), drying model, sliding morning-dew start, Predbat-style written plan and a 12-hour timeline published as an MQTT sensor — [`docs/weather-brain.md`](docs/weather-brain.md).
- **Camera check (optional)** and "grass was wet / was fine" calibration buttons — [`docs/camera-check.md`](docs/camera-check.md).
- **Phone alerts (optional):** lifted, stuck or paused, lost contact, gateway stepped aside, left the dock, back on the dock and plan changes, each with its own icon and colour. Chosen per person in a settings window (Off / On / Critical, critical for problems only), with quiet hours — [`docs/home-assistant.md`](docs/home-assistant.md#4-phone-alerts-optional).

<img src="docs/images/dashboard-kiosk.jpg" alt="Fred's page on a kitchen wall kiosk" width="420"> <img src="docs/images/dashboard-settings.jpg" alt="Fred settings page" width="420">

_Our kitchen kiosk (21.5" portrait): the plan in plain English, a 12-hour wet/drying/dry strip, the next few days, modes, stats and the camera check — and the settings page behind it. Photographed off the screen, the night it was built._

## Decoded frames
Full notes: [`docs/can-decode.md`](docs/can-decode.md). Highlights:

| ID | What |
|---|---|
| 0x080 | Display → main board. **b1 = command/mode** (bit-field: 0x20 Auto, 0x10 Manual, 0x01 mow, 0x02 go home, 0x04 wait for timer). **b7 = keypad**. b0 = UI flags (cover, PIN unlocked). |
| 0x081 / 0x090 / 0x3A0 | Cover open (b1 0x20), lifted (b1 0x02; latched in 0x3A0 until Enter), warning active (b3 0x80). |
| 0x300 | Multiplexed status (byte 0 = page). Page 06 b6 = display screen / state ID. |
| 0x301 | Main-board activity: ready / blades / drive / homing / charging, bump and lift sensors, collision events. |
| 0x321 | **Battery**: voltage ×100, current, %, dock voltage, (temperature?). |
| 0x091 | Boundary-wire signal levels (12 = **no signal**, e.g. on the dock, where the station switches the wire off). |
| 0x501 | ASCII software version. |

Notable: **the display unit owns the mowing schedule.** Timer edits never appear on the bus; at slot boundaries the display changes 0x080 b1 by itself and the main board follows, with no cover-close needed.

## Bus schedule
Measured with an edge log on a C6 logger: everything runs off a fixed **20 ms cycle**.
- Every 20 ms: `0x090 → 0x080 → 0x081 → 0x091` — 0x090 is the main board's tick, 0x080 is the display's reply.
- Every 100 ms (every 5th cycle) the 0x300/0x301/0x311/0x321/0x331/0x341 group follows.
- 0x501 every 500 ms; 0x3A0 only on events (warnings/faults).
- Opening the cover: 0x081 changes first, then 0x090 one tick later, then 0x301, and the display's 0x080 last (~50–80 ms).

## Hidden service/test menu
From the main menu: press **Home** (just beeps), type **2 4 7**, press **Enter** → a spanner menu with motor, sensor, alarm, display and keypad tests, signal check, tilt calibration and activation counters. While a test screen is open 0x080 b1 = 0x48. ⚠️ Don't calibrate tilt with the mower tilted.

The same menu also has history and statistics pages: return and cutting history (last 10 runs), activation counts (lift, bump, tilt, rollover, manual stop, charge cycles), operating time (cutting by mode and pattern, moving, homing, charging, powered up) and a signal check (level, left/right/rear area sensors in/out/lost, station on/off). Entering it sets the service flag in 0x301 b7 (0x80). Pressing Enter on a fault-log entry shows its name: **3A011 = Mower Lifted, 3A037 = Outside Boundary**, the comms codes = Communication Fault. Useful baseline from ours: 63 h homing over 1,635 charge cycles ≈ 2.3 min per return.

## Lessons learned: the service port
We started here. It's the easy way to **read** the bus, but it **can't control** the mower — kept for anyone who wants a read-only sniffer, and as a record of what didn't work.

### A hidden CAN service port
Under the top shell there's a loose, unused **blue 4-pin connector**: Honda's power-equipment diagnostic link connector (DLC). It's a tap on the mower's internal **CAN bus** between the display unit and the main controller.

| Wire | Function | Notes |
|---|---|---|
| Black | Ground | |
| Red | The **display's re-programming (bootloader) line** — spliced straight through to the display connector (pin 1, see below) | High-impedance input, ~0.17 V with the mower on. **Never drive it** — it's a firmware door to the display, not a settings door. |
| Blue | **CAN-H** | |
| Green | **CAN-L** | |

- Mower **off**: Blue↔Green ≈ **62 Ω** (two 120 Ω terminators in parallel → don't add a third).
- Mower **on**: both lines idle ≈ 2.1 V (CAN recessive), constant traffic.
- **500 kbit/s**, 11-bit IDs, 8-byte frames, ~270 frames/s.
- The service port is spliced into the harness run between the main board and the display; it has no terminator of its own (one 120 Ω at the display, one at the main board).

_Photos of the connector location: TODO_

### Sniffer hardware
| Part | Notes |
|---|---|
| ESP32 DevKit (WROOM-32) | Any ESP32 with a TWAI/CAN controller (not C2/C61). |
| CAN transceiver | **For transmitting, use a genuine 5 V transceiver** (TJA1050/TJA1051/TCAN1042 etc.). The cheap blue **GY-230 "VP230" SN65HVD230 modules receive fine but their frames are rejected by the mower** — see [Solved](#solved-our-frames-got-rejected). For read-only sniffing a GY-230 works. **Remove any 120 Ω terminator** (R2 on the GY-230, jumper J1 on MCP2515 boards). |
| Jumper wires / mating plug | A Dr.H DLC harness may be the proper mating plug. |

#### Option A — read-only sniffer (ESP32 TWAI + GY-230)
| SN65HVD230 | Connect to |
|---|---|
| 3V3 | ESP32 3V3 |
| GND | ESP32 GND **and** Miimo black |
| CTX | ESP32 GPIO5 |
| CRX | ESP32 GPIO4 |
| CANH | Miimo blue |
| CANL | Miimo green |

Miimo red stays **disconnected**.

#### Option B — transmit-capable (ESP32 + MCP2515/TJA1050 board, proven Dec 2026)
A common blue "MCP2515 + TJA1050" SPI board (8 MHz crystal), run **stock at 5 V** from the ESP32 DevKit's VIN pin (USB-powered, ~5.0 V). Remove the J1 120 Ω jumper.

| MCP2515 board | Connect to |
|---|---|
| VCC | ESP32 VIN (5 V) |
| GND | ESP32 GND **and** Miimo black |
| SCK | GPIO18 |
| SI | GPIO23 |
| CS | GPIO5 |
| SO | GPIO19 **through a divider**: 2.2 kΩ from SO to GPIO19, 3.9 kΩ from GPIO19 to GND (5 V → ~3.2 V; the ESP32 is not 5 V tolerant) |
| INT | not used |
| CANH / CANL | Miimo blue / green |

Config: [`esphome/miimo-mcp2515-tx-test.yaml`](esphome/miimo-mcp2515-tx-test.yaml). Note the MCP2515 only has two receive buffers, so with ESPHome polling it receives roughly half of the ~270 frames/s — fine for sending, not ideal as the main sniffer.

### Sniffer firmware (ESPHome)
[`esphome/miimo-can-sniffer.yaml`](esphome/miimo-can-sniffer.yaml) — a **listen-only** sniffer (never transmits or ACKs). It exposes decoded Home Assistant sensors (battery %, voltage, current, dock voltage, mode, state, charging, cover open, lifted, bump, blades, driving, homing, on dock), plus an event log and a "new ID" log for reverse-engineering.

> **Important:** set `rx_queue_len: 256`. Also note: on this bus a **listen-only** node sees a steady trickle of bus errors and loses some frames, while a node in **normal mode** (which ACKs) receives all ~272 frames/s cleanly. One of the mower's modules ACKs about half a bit late, which seems to upset listen-only receivers. If you need every frame, a normal-mode node with a good transceiver is better (it will ACK and can send error frames, so only do that once you're comfortable with it).

### Why the service port can't control it
Everything below was sent from the service port and **verified on the bus by an independent logger** — none of it changed the mower's behaviour, and none of it got a reply:
- Diagnostic requests (UDS/KWP/OBD) on 0x7DF, 0x7E0–0x7E7 and 16 IDs in total, including 29-bit
- A remote-frame (RTR) sweep of every unused 11-bit ID (2,036 frames)
- A CANopen SDO probe of node IDs 1–127 → it isn't CANopen
- Injected 0x080 "Stay at home" frames — single, bursts and latched, both **on the dock and while mowing**
- Injected 0x090 "cover open" frames

The reason: **the display owns the mode and settings** (PIN, timers, history). It broadcasts its decision in 0x080 every 20 ms and never reads 0x080 back; the main board simply follows it. The keypad is wired straight into the display's chip, not onto CAN. A frame sent "as the display" just collides with the real one every 20 ms, and the display never changes its mind.

A genuine Stay from mowing (STOP → menu → close cover) produces 0x080 `01 02 03 3A …` and the main board turns for home ~250 ms later — so the main board *does* act on 0x080. It just has to come from the display's side of the wire.

### Solved: our frames got rejected
For two evenings **every frame we transmitted from the service port was destroyed near its end** — any ID (0x050, 0x080, 0x7DF), any payload, any timing. The ESP32 logged bit errors, ~245 µs into an 8-byte frame, then retried until bus-off.

What we ruled out along the way: wiring/contacts (63 Ω through the whole lead), bitrate (493.8–519.5 kbit/s), sample point (75 %, 81 %, 87.5 %, 94 %), timing, ID clashes, RX-queue overflow, and the CAN controller itself — an **ESP32-C6** (newer TWAI) failed the same way (40–90 bus errors per attempt; an independent observer never saw the frame).

**The cause: the GY-230 "VP230" SN65HVD230 transceiver modules.** Both of ours failed; every failed attempt went through one. The moment we swapped to an **MCP2515 + TJA1050** board at 5 V, test frames went straight through: **3 out of 3 seen by an independent observer, zero bus errors.** These modules are widely sold with clone chips — fine for listening, not for transmitting on this bus.

Side finding (logic analyser): one of the mower's modules ACKs about **half a bit late** on every frame (the ACK lasts ~2.75–3 µs on the bus instead of 2 µs). Probably harmless with a good transceiver, but it's the likely reason listen-only nodes see errors.

Read-only diagnostic probe (UDS/KWP/OBD on 0x7DF and 0x7E0–0x7E7): **no reply on any 11-bit ID.** 29-bit IDs weren't observed yet.

## Roadmap
- [x] Find and identify the service port
- [x] Listen-only ESPHome sniffer, bit rate (500k)
- [x] Decode status: battery, state, docked/charging, bump, lift, cover
- [x] Decode the command byte for every mode
- [x] Get our own frames accepted on the bus (needs a real 5 V transceiver)
- [x] Test control from the service port (diagnostics, RTR sweep, SDO probe, 0x080/0x090 injection, docked and mowing) — **no effect**: the display owns the mode
- [x] Map the display connector, termination and power
- [x] **Build the display ↔ main board gateway** — stripboard, fitted, transparent forwarding proven
- [x] **"Hold at home" from Home Assistant** — sends the mower home, even mid-mow; docks and charges
- [x] Gateway firmware 4/5: comms errors fixed, hold on the dock, decoded status sensors, raw-frame logging
- [x] Home Assistant takes back control automatically after the mower restarts
- [x] Wi-Fi: drive the XIAO C6's RF switch (GPIO3 low), optional external antenna
- [x] **Weather-smart mowing, phase 1** (forecast only): stays home in rain, waits for the grass to dry, cuts before long wet spells, explains why — [docs/weather-brain.md](docs/weather-brain.md)
- [x] Gateway firmware 7: hold mimics the keypad Stay screen exactly; paused, spiral-cut, wheel, blade and boundary-signal sensors
- [x] Gateway firmware 8: tidy-ups (LED off in circuit, mimic switch on by default, secrets moved out, clearer screen labels)
- [x] Gateway firmware 9: correct lid / lift / warning sensors (ESPHome 2026.12)
- [x] Phone alerts with per-person settings (optional)
- [x] Weather phase 2 (optional): camera check of the patio via an image LLM, early starts when it's already dry, calibration buttons — [docs/camera-check.md](docs/camera-check.md)
- [ ] Weather phase 3: rain sensor (already supported, just name the entity)
- [ ] Rebuild fault codes in HA; `lawn_mower` entity
- [ ] Diagnostic (dealer-tool) protocol — still unknown
- [ ] Later: odometry from the wheel-speed frames (+ a gyro) for a coverage map
- [ ] Check other models (HRM300/500/3000)

## Safety
- Sniff in **listen-only** mode first.
- The gateway only ever patches toward **Stay** (keep home); it never starts the mower or touches STOP, cover, lift/tilt or test bits, and its relays fall back to stock when unpowered.
- Never interfere with STOP, the cover switch, or the lift/tilt safety systems.
- Never drive the red re-programming line.
- Don't do lift tests on the dock with the cover closed — the mower will reverse to re-seat itself on the contacts even while lifted.
- Wire things up with the mower switched off.
- Supervise any test that could start the blades.

## Contributing
Own a Miimo 310/520 (or 300/500/3000)? Captures, photos and confirmations are very welcome — please open an issue. Please **don't post captures that include you typing your PIN** (keypad codes appear in 0x080 byte 7).

## Disclaimer
Honda and Miimo are trademarks of Honda Motor Co., Ltd. This project contains only independently gathered measurements and original code. No Honda software, firmware or service documentation is included.
