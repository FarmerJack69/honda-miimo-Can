# honda-miimo-can 🌱🤖

**Make a "dumb" Honda Miimo HRM310 / HRM520 robot mower talk to Home Assistant, via its internal CAN bus and an ESP32 (ESPHome).**

> ⚠️ **Status: work in progress.** Reading the bus works and most of the status is decoded (battery, mowing / homing / docked / charging, bumps, lift, cover, mode). **Transmitting onto the bus now works** (Dec 2026) — but only with a proper transceiver, see [Solved: our frames got rejected](#solved-our-frames-got-rejected). Commanding the mower is the next step.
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
| Red | Unknown — probably an **input** to the mower (tool-connected / wake / enable?) | No supply on it; a few hundred mV to ground with the mower on. **Don't connect or load it.** |
| Blue | **CAN-H** | |
| Green | **CAN-L** | |

- Mower **off**: Blue↔Green ≈ **62 Ω** (two 120 Ω terminators in parallel → don't add a third).
- Mower **on**: both lines idle ≈ 2.1 V (CAN recessive), constant traffic.
- **500 kbit/s**, 11-bit IDs, 8-byte frames, ~270 frames/s.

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
- [ ] Find out whether the main board acts on an injected mode command (0x080) — first try, off the boundary with an "outside loop" warning, had no visible effect; to retest on the dock
- [ ] Diagnostic (dealer-tool) request/response IDs — no answer on 11-bit UDS/OBD IDs so far
- [ ] Home Assistant `lawn_mower` entity + rain-aware automation
- [ ] Fallback plan: a man-in-the-middle gateway between display and main board
- [ ] Check other models (HRM300/500/3000)

## Safety
- Sniff in **listen-only** mode first.
- Never interfere with STOP, the cover switch, or the lift/tilt safety systems.
- Supervise any test that could start the blades.

## Contributing
Own a Miimo 310/520 (or 300/500/3000)? Captures, photos and confirmations are very welcome — please open an issue. Please **don't post captures that include you typing your PIN** (keypad codes appear in 0x080 byte 7).

## Disclaimer
Honda and Miimo are trademarks of Honda Motor Co., Ltd. This project contains only independently gathered measurements and original code. No Honda software, firmware or service documentation is included.
