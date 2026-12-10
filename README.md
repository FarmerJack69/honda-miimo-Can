# honda-miimo-can 🌱🤖

**Make a "dumb" Honda Miimo HRM310 / HRM520 robot mower talk to Home Assistant, via its internal CAN bus and an ESP32 (ESPHome).**

> ⚠️ **Status: work in progress — control works.** Reading the bus works and most of the status is decoded (battery, mowing / homing / docked / charging, bumps, lift, cover, mode). Nothing sent from the service port changes what the mower does (see [Why the service port can't control it](#why-the-service-port-cant-control-it)), so control is done by a **CAN gateway between the display and the main board** — now **built, fitted and tested over a full cycle (Dec 2026): Home Assistant keeps the mower on the dock, sends it home mid-mow, and releasing the hold sends it back out.** No comms errors since firmware 4, and Home Assistant takes back control automatically after the mower is restarted. Build and test notes: [`docs/gateway.md`](docs/gateway.md); Home Assistant automations: [`docs/home-assistant.md`](docs/home-assistant.md).
>
> This is an independent community project. It is not affiliated with, endorsed by, or supported by Honda. You modify your own mower at your own risk.

Discussion: [Home Assistant Community thread](https://community.home-assistant.io/t/honda-miimo-hrm310-520-robot-mower-home-assistant-via-its-hidden-can-bus-esphome/1037576)

## Why
The HRM310/520 has no app, Bluetooth or Wi-Fi. Newer "Live" Miimos are rebadged Bosch Indego units and work with the Indego integration, but the 310/520 has had **nothing**. The goal:
- Read battery, mowing state, docked/charging and errors in Home Assistant
- Keep it docked when it's wet; let it mow when it's dry

## The find: a hidden CAN service port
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

## Hardware
| Part | Notes |
|---|---|
| ESP32 DevKit (WROOM-32) | Any ESP32 with a TWAI/CAN controller (not C2/C61). |
| CAN transceiver | **For transmitting, use a genuine 5 V transceiver** (TJA1050/TJA1051/TCAN1042 etc.). The cheap blue **GY-230 "VP230" SN65HVD230 modules receive fine but their frames are rejected by the mower** — see [Solved](#solved-our-frames-got-rejected). For read-only sniffing a GY-230 works. **Remove any 120 Ω terminator** (R2 on the GY-230, jumper J1 on MCP2515 boards). |
| Jumper wires / mating plug | A Dr.H DLC harness may be the proper mating plug. |

### Option A — read-only sniffer (ESP32 TWAI + GY-230)
| SN65HVD230 | Connect to |
|---|---|
| 3V3 | ESP32 3V3 |
| GND | ESP32 GND **and** Miimo black |
| CTX | ESP32 GPIO5 |
| CRX | ESP32 GPIO4 |
| CANH | Miimo blue |
| CANL | Miimo green |

Miimo red stays **disconnected**.

### Option B — transmit-capable (ESP32 + MCP2515/TJA1050 board, proven Dec 2026)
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

## Firmware (ESPHome)
[`esphome/miimo-can-sniffer.yaml`](esphome/miimo-can-sniffer.yaml) — a **listen-only** sniffer (never transmits or ACKs). It exposes decoded Home Assistant sensors (battery %, voltage, current, dock voltage, mode, state, charging, cover open, lifted, bump, blades, driving, homing, on dock), plus an event log and a "new ID" log for reverse-engineering.

> **Important:** set `rx_queue_len: 256`. Also note: on this bus a **listen-only** node sees a steady trickle of bus errors and loses some frames, while a node in **normal mode** (which ACKs) receives all ~272 frames/s cleanly. One of the mower's modules ACKs about half a bit late, which seems to upset listen-only receivers. If you need every frame, a normal-mode node with a good transceiver is better (it will ACK and can send error frames, so only do that once you're comfortable with it).

## Decoded frames
Full notes: [`docs/can-decode.md`](docs/can-decode.md). Highlights:

| ID | What |
|---|---|
| 0x080 | Display → main board. **b1 = command/mode** (bit-field: 0x20 Auto, 0x10 Manual, 0x01 mow, 0x02 go home, 0x04 wait for timer). **b7 = keypad**. b0 = UI flags (cover, PIN unlocked). |
| 0x081 / 0x090 / 0x3A0 | Cover open (b1 0x20), lifted (b1 0x02), warning active (b3 0x80). |
| 0x300 | Multiplexed status (byte 0 = page). Page 06 b6 = display screen / state ID. |
| 0x301 | Main-board activity: ready / blades / drive / homing / charging, bump and lift sensors, collision events. |
| 0x321 | **Battery**: voltage ×100, current, %, dock voltage, (temperature?). |
| 0x091 | Boundary-wire signal levels. |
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

## Why the service port can't control it
Everything below was sent from the service port and **verified on the bus by an independent logger** — none of it changed the mower's behaviour, and none of it got a reply:
- Diagnostic requests (UDS/KWP/OBD) on 0x7DF, 0x7E0–0x7E7 and 16 IDs in total, including 29-bit
- A remote-frame (RTR) sweep of every unused 11-bit ID (2,036 frames)
- A CANopen SDO probe of node IDs 1–127 → it isn't CANopen
- Injected 0x080 "Stay at home" frames — single, bursts and latched, both **on the dock and while mowing**
- Injected 0x090 "cover open" frames

The reason: **the display owns the mode and settings** (PIN, timers, history). It broadcasts its decision in 0x080 every 20 ms and never reads 0x080 back; the main board simply follows it. The keypad is wired straight into the display's chip, not onto CAN. A frame sent "as the display" just collides with the real one every 20 ms, and the display never changes its mind.

A genuine Stay from mowing (STOP → menu → close cover) produces 0x080 `01 02 03 3A …` and the main board turns for home ~250 ms later — so the main board *does* act on 0x080. It just has to come from the display's side of the wire.

## The gateway (Dec 2026)
So instead of shouting into the bus, the plan is to **sit in the middle of it**: cut the CAN pair at the display's connector and put a two-port CAN gateway between the display and the main board.

```
Display ── CAN A ── [ transceiver A ]── ESP32-C6 ──[ transceiver B ] ── CAN B ── main board (+ service port)
   └───────────── relays de-energised = wired straight through, gateway absent ─────────────┘
```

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

### Results so far
- **Forwarding:** display side 120 frames/s ↔ main board 152 frames/s, all forwarded, 0 TX errors; menus, PIN, fault history and the Help screen all normal through the gateway. Switching the relays in and out is clean.
- **Hold at home works.** The main board obeys a rewritten 0x080 with no cover-close needed. Started off the dock in Auto → homing within 3 s. **Mid-mow → homing 3 s after switching hold on in Home Assistant → docked and charging.**
- **Hold on the dock works** (it stays put after charging even inside a timer slot), and **releasing hold sends it back out**.
- **Comms errors fixed in firmware 4** (Wi-Fi power saving off, no reboot on Wi-Fi drop-outs): about an hour in circuit with nothing new in the fault log. The occasional late display frame turned out to be the display itself pausing.
- **Fault codes** (3A0xx) aren't sent as numbers: the main board sends raw sensor states plus one "warning active" flag, and the display works out the code. See [`docs/can-decode.md`](docs/can-decode.md).

Full details: [`docs/gateway.md`](docs/gateway.md).

## Solved: our frames got rejected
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
- [x] Weather phase 2 (optional): camera check of the patio via an image LLM, early starts when it's already dry, calibration buttons — [docs/camera-check.md](docs/camera-check.md)
- [ ] Weather phase 3: rain sensor (already supported, just name the entity)
- [ ] Rebuild fault codes in HA; `lawn_mower` entity
- [ ] Diagnostic (dealer-tool) protocol — still unknown
- [ ] Later: odometry from the wheel-speed frames (+ a gyro) for a coverage map
- [ ] Check other models (HRM300/500/3000)

## Safety
- Sniff in **listen-only** mode first.
- Never interfere with STOP, the cover switch, or the lift/tilt safety systems.
- Never drive the red re-programming line.
- Don't do lift tests on the dock with the cover closed — the mower will reverse to re-seat itself on the contacts even while lifted.
- Wire things up with the mower switched off.
- Supervise any test that could start the blades.

## Contributing
Own a Miimo 310/520 (or 300/500/3000)? Captures, photos and confirmations are very welcome — please open an issue. Please **don't post captures that include you typing your PIN** (keypad codes appear in 0x080 byte 7).

## Disclaimer
Honda and Miimo are trademarks of Honda Motor Co., Ltd. This project contains only independently gathered measurements and original code. No Honda software, firmware or service documentation is included.
