# KneeSense pod firmware

Firmware for the two KneeSense sensor pods. One source tree, flashed to both
boards with a one-line role change. The pod streams raw IMU (and, on the shank,
four insole FSR) samples over BLE in **packet layout v1**.

The wire contract and the laptop-side decoder are **final** and live in the
separate **HANDOFF reference bundle** (kept read-only), not in this repo. Links
below point there with `../../HANDOFF/...`, relative to this file; if the bundle
sits elsewhere on your machine, adjust the path.

- Contract: [`DATA_FORMAT.md`](../../HANDOFF/04_software/DATA_FORMAT.md) section 3 (final).
- The firmware is validated against the canonical decoder
  [`kneesense_ble_adapter.py`](../../HANDOFF/01_hardware/firmware/kneesense_ble_adapter.py).

| File | What it is |
|---|---|
| [`kneesense_pod/kneesense_pod.ino`](kneesense_pod/kneesense_pod.ino) | The pod firmware (this document covers it). |
| `HANDOFF/01_hardware/firmware/kneesense_ble_adapter.py` | Laptop-side BLE decoder (the logger's `--adapter`). The firmware must match it. |
| `HANDOFF/01_hardware/firmware/check_adapter.py` | Decoder self-test, and the checker for a real `TEST_PATTERN` capture. |

## 1. Board

**Seeed Studio XIAO nRF52840 Sense.**

- nRF52840 SoC with Bluetooth LE 5 (Adafruit nRF52 / Bluefruit stack).
- Onboard **LSM6DS3TR-C** 6-axis IMU on the internal I²C bus (address `0x6A`).
- Analog inputs `A0`–`A3` (12-bit ADC) for the shank insole FSRs.

Both pods run the same firmware. The role is a compile-time switch, so you flash
each board once with the matching setting.

## 2. Pinout and wiring

| Signal | Pin | Pod | Notes |
|---|---|---|---|
| IMU (ax ay az gx gy gz) | internal I²C | both | Onboard LSM6DS3TR-C, no wiring. |
| `fsr_heel` | `A0` | shank | Heel. |
| `fsr_mt1` | `A1` | shank | 1st metatarsal head (big-toe joint). |
| `fsr_mt5` | `A2` | shank | 5th metatarsal head (little-toe joint). |
| `fsr_toe` | `A3` | shank | Big toe. |
| 3V3 / GND | 3V3, GND | shank | Supply for the FSR dividers. |

The thigh pod uses no analog pins. Pin → site mapping is fixed by
`DATA_FORMAT.md` §1 and must not change without a contract decision.

## 3. Build configuration

Edit the switches at the top of `kneesense_pod.ino`:

| Macro | Values | Meaning |
|---|---|---|
| `POD_ROLE` | `ROLE_THIGH` / `ROLE_SHANK` | Advertised name, `device_id`, and whether FSRs are read. Set per board. |
| `OUTPUT_BLE` | `1` / `0` | `1` = BLE streaming (normal). `0` = USB-serial JSON bench fallback. |
| `TEST_PATTERN` | `1` / `0` | `1` = emit the adapter's synthetic pattern instead of real sensors (for the integration check). |

Flash the **thigh** board with `POD_ROLE ROLE_THIGH` and the **shank** board with
`POD_ROLE ROLE_SHANK`.

## 4. FSR insole divider (shank pod)

Each force-sensing resistor (FSR) forms the upper leg of a voltage divider; a
fixed resistor `R_fixed` is the lower leg. The analog pin reads the junction.

```
      3V3 ──[ FSR ]──┬──[ R_fixed ]── GND
                     │
                 A0..A3 (ADC in)
```

- Unloaded, the FSR resistance is very high, so `V_out ≈ 0` → ADC near 0.
- Under load, FSR resistance falls, `V_out` rises toward 3V3 → ADC rises.
- `V_out = 3V3 × R_fixed / (R_fixed + R_fsr)`.

The nRF52840 ADC here is configured for 12-bit output (`analogReadResolution(12)`,
range 0–4095) with the Adafruit core's default 3.6 V full-scale reference, so a
3.3 V rail does not clip. Firmware sends the **raw ADC counts** (0–4095); turning
counts into force is a laptop-side calibration, not firmware work.

**`R_fixed`** trades sensitivity against range: a larger value makes a loaded
site reach high counts sooner (good for light contact, saturates earlier); a
smaller value keeps headroom under heavy load. Start near **10 kΩ** per site,
then tune on the assembled insole so a firm stance lands roughly in the upper
half of the range without clipping at 4095.

**Record the actual resistor fitted at each site** (`heel`, `mt1`, `mt5`, `toe`)
in every recording's `session.json → fsr_resistors_ohm` — the same values
`DATA_FORMAT.md` §4 refers to. The thresholds and unloaded baselines the analysis
uses depend on them.

## 5. Build and flash

The XIAO nRF52840 Sense board support comes from Seeed's **Seeed nRF52 Boards**
package (`Seeeduino:nrf52`), which is built on the Adafruit nRF52 core.

### Arduino IDE
1. **Boards Manager** → add the Seeed URL
   `https://files.seeedstudio.com/arduino/package_seeeduino_boards_index.json`,
   install **Seeed nRF52 Boards**.
2. **Library Manager** → install **Seeed Arduino LSM6DS3**.
3. Board: **Seeed XIAO nRF52840 Sense**. Open `kneesense_pod/kneesense_pod.ino`.
4. Set `POD_ROLE`, **Upload**. If upload fails, double-tap **RESET** to enter the
   UF2 bootloader and upload again (or copy the generated `.uf2` to the mounted
   `XIAO-SENSE` drive).

### arduino-cli
```bash
arduino-cli config add board_manager.additional_urls \
  https://files.seeedstudio.com/arduino/package_seeeduino_boards_index.json
arduino-cli core update-index
arduino-cli core install Seeeduino:nrf52
arduino-cli lib install "Seeed Arduino LSM6DS3"

# compile
arduino-cli compile -b Seeeduino:nrf52:xiaonRF52840Sense kneesense_pod

# flash (set <PORT>, e.g. /dev/ttyACM0)
arduino-cli upload -b Seeeduino:nrf52:xiaonRF52840Sense -p <PORT> kneesense_pod
```

To build the other board, pass the role as a flag instead of editing the file:
`--build-property "compiler.cpp.extra_flags=-DPOD_ROLE=ROLE_THIGH"` (or
`-DOUTPUT_BLE=0`, `-DTEST_PATTERN=1`).

> **Verified.** All four role/mode builds compile and link cleanly for
> `Seeeduino:nrf52:xiaonRF52840Sense` (arduino-cli 1.3.0, Seeed nRF52 1.1.13,
> Seeed LSM6DS3 2.0.8). The full BLE build uses ~15% of flash and ~7% of RAM.
> The upload/UF2 step needs `python` on `PATH`; DFU packaging via the Adafruit
> variant needs `adafruit-nrfutil`.

## 6. First integration check (TEST_PATTERN)

This is the check `DATA_FORMAT.md` §3 asks for. It needs no sensors moving — the
firmware emits a deterministic pattern the checker knows. Run the decoder tools
from the HANDOFF bundle (paths below assume the project root that holds both this
repo and the `HANDOFF/` folder).

1. Decoder self-test (no hardware):
   ```bash
   cd HANDOFF/01_hardware/firmware && python3 check_adapter.py
   ```
2. Build both boards with `TEST_PATTERN 1`, flash, and record with the logger
   (both pods nearby, Bluetooth on). The logger writes `KS-*_raw.csv` into the
   session folder.
3. Verify the capture against the pattern (point it at the session folder the
   logger wrote, which holds the `KS-*_raw.csv` files):
   ```bash
   cd HANDOFF/01_hardware/firmware && python3 check_adapter.py <path/to/session_dir>
   ```
   It reports, per pod: sample count, **pattern mismatches** (must be 0), missing
   samples (`seq` gaps), measured rate, and min/max timestamp step. Confirm the
   rate and a zero mismatch count on the real pods, then rebuild with
   `TEST_PATTERN 0` for normal captures.

## 7. USB-serial bench mode

Build with `OUTPUT_BLE 0`. The pod prints one UTF-8 JSON object per line (LF),
keys exactly `seq,t_dev_us,ax,ay,az,gx,gy,gz` (plus the four `fsr_*` keys on the
shank). `t_dev_us` is already unwrapped to 64-bit in this mode. Use it to sanity-
check a board over USB without BLE; the logger's bench transport reads the same
lines.

## 8. Behaviour notes (how the firmware meets the contract)

- **100 Hz, continuous from power-on.** A software timer samples every 10 ms;
  `seq` counts every sample since boot, so the first streamed packet rarely
  starts at 0. Samples are queued for BLE only while a client has notifications
  enabled (subscribe starts the stream, disconnect ends it — no start/stop
  command).
- **Packets.** 8-byte header + up to 8 sample records, little-endian; the pod
  requests MTU 247 and picks `n = min(8, (MTU − 3 − 8) ÷ record_size)`.
- **Ranges.** Accelerometer ±8 g, gyroscope ±2000 °/s. Nominal LSM6DS3TR-C
  sensitivities are 0.244 mg/LSB and 70 mdps/LSB — **verify against the datasheet
  and on the rig** and record them in the calibration file; firmware ships raw
  counts only.
- **Flags.** `HAS_FSR` set on the shank only; `LATE` when a 10 ms tick was missed
  (a time gap, not a `seq` gap); `IMU_ERROR` when an IMU read fails (that sample
  repeats the previous motion values); `OVERFLOW` when the send buffer filled and
  a sample was dropped (a `seq` gap).
- **Overflow is clean.** Each queued sample carries its own true `seq`, and a
  packet never spans a `seq` gap — the pod flushes a short packet and starts a
  new one flagged `OVERFLOW`. This avoids the earlier sketch's bug of assigning a
  later reading the wrong sequence number after the buffer filled.

The wire layout, test pattern, clock unwrap and all four flags are checked
byte-for-byte against `kneesense_ble_adapter.py`.
