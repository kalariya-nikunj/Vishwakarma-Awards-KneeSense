# KneeSense pod — calibration

The firmware ships **raw counts** (the wire format is final); all calibration
happens on the laptop/rig so the raw data is never altered and calibration can be
re-derived later. Calibration is **per physical unit** — each pod, each insole —
not per board model. Only the nominal IMU sensitivities are tied to the
LSM6DS3TR-C chip the XIAO nRF52840 Sense carries.

| Tool | Purpose |
|---|---|
| [`tools/calibrate_pod.py`](tools/calibrate_pod.py) | Computes gyro bias, accel gravity check and FSR baselines from a still capture. |

---

## Step 0 — confirm the pod streams (do this first)

Before calibrating, check each board is alive and streaming:

1. Flash the firmware ([`kneesense_pod`](kneesense_pod/kneesense_pod.ino), role
   set per board) and power the pod.
2. On a phone, open a BLE scanner (nRF Connect / LightBlue): confirm
   **`KS-THIGH`** / **`KS-SHANK`** advertises, connect, and enable notifications
   on the data characteristic to watch packets arrive.
3. Or a quick USB check: build with `OUTPUT_BLE 0` and open the serial port at
   115200 — you should see one JSON sample line roughly every 10 ms with sane
   values (accel near ±1 g worth of counts at rest; FSRs 0–4095 on the shank).

Once both pods stream, calibrate.

---

## Step 1 — gyro bias + accel gravity check (per pod)

Gyro zero-rate bias differs per chip and drifts with temperature, so capture it
per pod, at room temperature, close to use.

1. Lay the pod **completely still** on a level surface for ~10 s and record with
   the logger (`task: "standing"` or `"rig"`).
2. Run:
   ```bash
   python3 firmware/tools/calibrate_pod.py <session_dir>
   ```
   It reads each `KS-*_raw.csv` and writes `calibration.json` beside them with:
   - `gyro_bias_counts` / `gyro_bias_dps` — subtract these from every gyro
     reading downstream.
   - `gyro_noise_counts_std` — a stillness quality indicator (should be small).
   - `accel_gravity_check` — mean magnitude in g (**must be ≈ 1.0**) and the
     gravity direction. This is a **1-position sanity check only**.
   - `measured_rate_hz` — use the measured rate, not the nominal 100 Hz.

Full accelerometer scale/offset needs a **6-position** routine (±X, ±Y, ±Z each
pointing up through gravity); capture one still session per orientation and
solve per-axis offset+scale. The 1-position check above is enough to catch a
dead/mis-scaled axis; add the 6-position solve if you need calibrated g.

## Step 2 — FSR insole (shank pod)

1. **Resistor (`R_fixed`) per site** — tune each divider resistor so a firm
   stance lands in the upper half of 0–4095 without clipping, then **record the
   actual ohms** in `session.json → fsr_resistors_ohm` (heel, mt1, mt5, toe).
2. **Unloaded baseline** — with the insole worn but the foot unloaded (foot
   lifted), record a few seconds. `calibrate_pod.py` reports
   `fsr_unloaded_baseline_counts` per site; downstream on/off thresholds sit
   above this baseline. Verify loading direction and thresholds against video.
3. Force → kPa (load/area) calibration is **future hardware work**; the present
   output is raw contact, not calibrated pressure.

## Step 3 — mounting & anatomical zero (per session)

These are not board properties — they are set at fitting time and belong with the
session, not a stored per-unit file.

- **Axis / mounting orientation**: how each pod's sensor axes sit on the leg
  (rig steps P2/P3). Confirm the sign of knee flexion with a known bend.
- **Anatomical zero**: in the exact standing-zero pose, record the goniometer
  angle and the selected zero interval, and store it in
  `session.json → reference.goniometer_deg`. This is what turns the
  standing-relative knee angle into true flexion (a missing reading leaves the
  late-stance minimum null).

---

## When to re-calibrate

- **Gyro bias**: per pod, per session (or at least per day); it drifts with
  temperature. Quick and cheap — always worth a fresh still capture.
- **FSR baseline / resistors**: whenever the insole, socks, or shoe change.
- **Accel 6-position / axis alignment**: once per physical build; redo if a
  board or mount is replaced.
- Nothing above changes while you keep the same XIAO nRF52840 Sense boards —
  it is tied to the sensors and the fit, not the MCU.

All calibration outputs are separate files; **raw CSVs are never edited**.
