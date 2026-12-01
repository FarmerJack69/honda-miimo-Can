# honda-miimo-can 🌱🤖

**Make a "dumb" Honda Miimo HRM310 / HRM520 robot mower talk to Home Assistant, via its internal CAN bus and an ESP32 (ESPHome).**

> ⚠️ **Status: work in progress.** Reading the bus works and most of the status is decoded (battery, mowing / homing / docked / charging, bumps, lift, cover, mode). **Sending commands does not work yet** — see [Help wanted](#help-wanted-our-frames-get-rejected) below.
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
| SN65HVD230 CAN transceiver module (e.g. GY-230) | 3.3 V. **Remove R2 (the 120 Ω terminator).** |
| Jumper wires / mating plug | A Dr.H DLC harness may be the proper mating plug. |

| SN65HVD230 | Connect to |
|---|---|
| 3V3 | ESP32 3V3 |
| GND | ESP32 GND **and** Miimo black |
| CTX | ESP32 GPIO5 |
| CRX | ESP32 GPIO4 |
| CANH | Miimo blue |
| CANL | Miimo green |

Miimo red stays **disconnected**.

## Firmware (ESPHome)
[`esphome/miimo-can-sniffer.yaml`](esphome/miimo-can-sniffer.yaml) — a **listen-only** sniffer (never transmits or ACKs). It exposes decoded Home Assistant sensors (battery %, voltage, current, dock voltage, mode, state, charging, cover open, lifted, bump, blades, driving, homing, on dock), plus an event log and a "new ID" log for reverse-engineering.

> **Important:** set `rx_queue_len: 256`. With the ESP32 driver's default receive queue we were silently dropping about half the frames.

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

## Help wanted: our frames get rejected
We can read everything, but **every frame we transmit from the service port is destroyed near its end** by the mower's modules:
- Any ID (0x050, 0x080, 0x7DF), any payload, sent right after the display's frame or at random.
- The ESP32 reports **bit errors while transmitting**; the first error comes ~245 µs after starting an 8-byte frame (i.e. near the CRC/ACK/EOF), then every ~262 µs while it retries, until bus-off.
- **Ruled out:** wiring/contacts (63 Ω through the whole lead), two different SN65HVD230 modules (slope and high-speed mode), RX-queue overflow, bitrate (tried 493.8 / 500 / 512.8 / 519.5 kbit/s — RX is clean from 493.8 to 512.8, TX fails at all), sample point.
- **On the bench** (no mower) the same ESP32 + transceiver behave correctly (textbook "no ACK" error-passive retries, no bus-off).
- ESP32 TWAI at 500k: brp 10, 16 tq, tseg1 11, tseg2 4, SJW 2 (75 % sample point).

Next steps here: logic-analyser capture of a rejected frame, an ESP32-C6 (newer TWAI) and an MCP2515 as alternative controllers. **If you've seen this before — CAN nodes rejecting a foreign node's frames at the end of the frame — please open an issue!**

## Roadmap
- [x] Find and identify the service port
- [x] Listen-only ESPHome sniffer, bit rate (500k)
- [x] Decode status: battery, state, docked/charging, bump, lift, cover
- [x] Decode the command byte for every mode
- [ ] Get our own frames accepted on the bus (see Help wanted)
- [ ] Diagnostic (dealer-tool) request/response IDs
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
