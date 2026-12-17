# Honda Miimo HRM310 — CAN bus decode notes

Independently measured on one HRM310 (software "M020500"). Bytes are numbered b0–b7.

## Bus basics
- **500 kbit/s**, 11-bit standard IDs, 8-byte frames, ~270 frames/s with the mower on. No extended IDs.
- 12 IDs in normal running: 080, 081, 090, 091, 300 (9 pages), 301, 311, 321, 331, 341, 3A0, 501. No other IDs appeared on mode changes, timer edits or menu use.
- Bus is silent when the mower is off (the On key is hardwired).
- ESP32 tip: use `rx_queue_len: 256` or the driver drops ~half the frames.

## 0x080 — display unit → main board
| Byte | Meaning |
|---|---|
| b0 | UI flags: 0x81/0x89 PIN screen, 0x8D unlocked (bit 0x04), bit 0x08 cover open, bit 0x80 cleared when the cover closes with a command |
| b1 | **Command / mode** (table below) |
| b2 | 02 PIN screen, 03 unlocked, 0x27 Auto, 0x07 Manual, bit 0x80 at shutdown |
| b3 | 0x3A (constant so far) |
| b4–b6 | Mode parameters |
| b7 | **Keypad**: 0x00–0x09 digits, 0x0A Auto/Man, 0x0B Enter, 0x0C Up, 0x0D Down, 0x0E Back, 0x0F none. Home has no code. |

### Command byte (b1)
| Situation | Frame | b1 |
|---|---|---|
| Auto (cover closed) | `01 21 27 3A 3A 0D 02 0F` | 0x21 |
| Auto, timer slot starts (display sends it by itself) | `01 21 27 3A 3A 06 01 0F` | 0x21 |
| Auto, outside the timer slot (display sends it by itself) | `01 24 03 3A 00 00 00 0F` | 0x24 |
| Home → Stay at home | `01 02 03 3A 00 00 00 0F` | 0x02 |
| Home → Restart on next timer, off the dock (goes home) | `01 02 03 3A 00 00 00 0F` | 0x02 |
| Home → Restart on next timer, on the dock (waiting) | `01 04 03 3A 00 00 00 0F` | 0x04 |
| Manual → Mow then resume auto timer | `01 11 07 3A 00 05 20 0F` | 0x11 |
| Cover open / stopped | `89 00 03 3A …` | 0x00 |

Looks like a bit-field: 0x20 Auto, 0x10 Manual, 0x01 mow now, 0x02 go home, 0x04 wait for timer.
Cover close: b0 goes 0x89/0x8D → 0x81 (b1 set) → 0x01.

**The display owns the schedule.** Editing the work timer puts nothing on the bus. At slot boundaries the display changes b1 by itself (cover stays closed) and the main board reacts. "Stay at home" and "Restart on next timer" send the same 0x02; only 0x300 page 06 differs.

## 0x300 page 06, b6 — display screen / state ID
| Value | Seen when |
|---|---|
| 0x00 | Stopped / error — **also shown on the PIN screen** |
| 0x02 | Waiting for next timer (seen in the garage too, so not "docked") |
| 0x05 | Heading to a start point (following the wire out; also seen for ~10 s after a spiral cut) |
| 0x06 | Mowing |
| 0x07 | **Homing** (incl. homing triggered by the gateway's hold) |
| 0x09 | **Paused — "press Enter to start"** (after STOP; the lid can be shut, only Enter restarts it). Also seen briefly as the charge contacts make. |
| 0x0A | On the dock: charging or charged (the same screen either way; split them with the charging flag, 0x301 b6 0x20). Off the dock it also shows while idle (e.g. switched on outside the wire) and flashes for a second at a time while moving, so check the dock voltage first. |
| 0x0D | Auto, outside timer slot |
| 0x10 | Menus / fault history being browsed |
| 0x13 | Menu / Home options |
| 0x14 | Stay at home selected / homing |
| 0x15 | Restart on next timer selected |

## 0x301 — main-board state
| Phase | Frame | b1 | b6 |
|---|---|---|---|
| Ready | `02 01 … 01 00` | 0x01 | 0x01 |
| Pre-start beeps | b1 01↔09 | 0x08 buzzer | 0x01 |
| Blades spin up | `02 03 … 02 00` | 0x02 blade | 0x02 |
| Mowing | `02 07 … 06 00` | 0x04 drive | 0x06 |
| Homing | `02 05 … 1x 00` | drive, no blade | 0x10 homing |
| Docked, charging | `82 11 … 21 00` | 0x10 | 0x20 charging |
| Cover open / STOP | `02 C1 … 01 00` | 0xC0 | 0x01 |
- b0 bit 0x80 = **charging** (it clears when charging finishes even though the mower is still on the contacts). For "on dock" use the dock voltage in 0x321 (> ~20 V).
- **b2** = bump sensor (0x01 / 0x03) or lift sensor (0x0C); **0x80 = spiral cut** (long-grass mode: on ~8 s into long grass, off when it reaches the boundary, then a ~10 s boundary turn). **b7** = event: 0x02 collision, 0x01 lift; **0x80 = service/test mode** (also set while in the Home 2 4 7 service menu).
- **b6 bit 0x08 = following the boundary wire.** 0x0C = drive + wire-follow (outbound to a start point, blades off); 0x14 = homing, looking for the wire; **0x1C = homing on the wire**; 0x0E briefly after a spiral.
- **b4–b5** (16-bit): undecoded. Only changes while docked, not at every docking, and is not monotonic (seen 0 → 10000 → 19 → 477 → 479 → 0 in one evening). Grew a lot after an 18-minute multi-lap homing and little after short runs — looks like a per-session figure for something during runs.
- Lifting with the cover open only sets b2 = 0x0C (no lift event, no alarm). The lift alarm only arms while active.

## 0x081 / 0x090 / 0x3A0
b1 0x20 = cover open, 0x02 = lifted. 0x081 and 0x3A0 b3 0x80 = warning active ("Outside loop", "Mower lifted").
- **Read the lid from 0x081 b1 0x20**, not from 0x080 b0 bit 0x08: the display also sets that bit after a lift alarm with the lid shut (seen 17 Dec 2026, b0 = 0x85 / 0x8D, lid shut).
- **Lift alarm: use 0x3A0 b1 0x02.** In 0x081 the 0x02 bit lasted only ~0.8 s; 0x3A0 keeps it until Enter or the lid is opened.
- **0x3A0 is sent only when something changes** and is all zeros when nothing is wrong, so after a clean power-up it may not appear at all until the first warning. Treat "not seen yet" as "no alarm".
- Lid shut, lifted while stopped off the wire: the lift alarm raised its own buzzer and screen ID 0x00 even with the boundary warning already active.

### Where do the 3A0xx fault codes come from? (Dec 2026)
The display shows and logs codes like 3A037 (outside loop) or 3A011 (lifted), but **no code number has been seen on the bus**. Switching on outside the boundary and entering the PIN set **0x081 and 0x3A0 b3 = 0x80** at the same instant, with 0x301 b1 toggling the buzzer bit (0x08) for the beeps — no 0x37 anywhere. Lifting the mower while it is idle only changes the raw lift switches (0x301 b2 0x04 / 0x0C) and raises no warning; the lift alarm only arms while the mower is active.

Working conclusion: **the main board sends raw sensor states plus one general "warning active" flag, and the display derives the code itself** (the comms codes 3A031 / 3A071 are logged separately by each end). So a code can be reconstructed in Home Assistant from the warning flag plus whichever sensor is active. **Lifted off the dock (3A011 logged):** the mower was docked and charging (cover then opened with STOP), then lifted. 0x301 b2 went 0x0D → 0x0C (lift switches + bump bit). Eight seconds later the alarm fired: **0x081 and 0x3A0 b1 → 0x22** (the 0x02 "lifted" bit on top of 0x20 cover open), with the buzzer bit (0x301 b1 0x08) on steady, and screen ID 0x00. The warning flag (b3 0x80) did **not** come on. Setting it down cleared the lift switches and then the alarm, and 3A011 was in the fault log. So different warnings use different bits: outside loop = b3 0x80, lifted = b1 0x02. (The display briefly showed an obstruction message during the lift, so the bump bit may contribute.)

Still to capture while mowing: tilt, upside down, obstruction.

Fault names as the display shows them (press Enter on a fault-log entry): **3A011 = Mower Lifted**, **3A037 = Outside Boundary**, comms codes (3A031 / 3A071) = **Communication Fault**. The log holds the last 20 entries. The detail page also gives each entry a class: comms errors are a **Fault**, outside boundary a **Warning**, lifted a **Caution**. 3A071 is logged by the display (it lost the main board), 3A031 by the main board.

**Switching off:** after about 30 minutes with no key press and off the dock the mower switches itself off, and the +8 V rail drops to 0 V at once. 0x080 b2 bit 0x80 was seen once after a manual Off, but not before a timeout switch-off (the gateway loses power in the same instant), so it can't be used as an early warning.

**Paused:** STOP then closing the lid leaves 0x080 b1 = 0x00 (screen 0x09). The repeating double beeps while paused come from the display only (nothing on the bus), charging continues, and only Enter restarts it — mid-wire it then starts cutting on the spot.

## 0x321 — battery and charging
| Bytes | Meaning |
|---|---|
| b1–b2 (BE) | Battery voltage × 100 (22.2 V nominal pack) |
| b3–b4 (BE) | Current, ≈ ×10 mA (~2.15 A charging) |
| b5 | Battery % (matches the screen; voltage-based) |
| b6–b7 (BE) | Dock / charger voltage × 100 (~29 V loaded) |
| b0 | Rises slowly while charging — probably battery temperature °C |

## Others
| ID | Notes |
|---|---|
| 0x091 | Boundary-wire signal: docked `01 00 0C 0C 01 xx xx xx`; b2/b3 vary 1–12 while moving. **0x0C (12) = no signal**: the station switches the wire off while the mower is docked (its own signal check then shows level 1 / all "lost" / station OFF). Exact scale still to map against the signal-check screen. |
| 0x311 | b5 drifts (temperature?) |
| 0x331 | b1 slowly rising (temperature or counter) |
| 0x341 | Four 16-bit BE values (motor / sensor?) |
| 0x501 | ASCII software version, e.g. "M020500 " |

## Bus physics notes (Dec 2026)
- One node ACKs ~0.5 bit late on every frame (ACK ≈ 2.75–3.0 µs on the bus vs 2.0 µs for a node ACKing on time).
- A **listen-only** ESP32 sees ~150 bus errors/s and receives only ~160–180 of ~272 frames/s; an ESP32-C6 in **normal** mode (ACKing) receives all 272 cleanly with no errors.
- With the "Outside loop" warning showing (cover closed, Auto, no boundary signal) the display's 0x080 alternates rapidly between several b0/b1 values (b0 01/85/00, b1 00/08/2A) instead of a steady mode frame.

## Transmitting
Works with a genuine 5 V transceiver (MCP2515 + TJA1050 tested); fails with GY-230 SN65HVD230 clone modules. See the README's "Solved" section.
- Read-only diagnostic probe on 0x7DF / 0x7E0–0x7E7 (UDS 3E 00, 10 01, 22 F1 90; KWP 1A 80; OBD 01 00): no reply.
- One `0x080 01 02 03 3A 00 00 00 0F` (Stay at home) sent straight after the display's frame, off-loop with a warning showing: no visible effect. To be retested on the dock.
