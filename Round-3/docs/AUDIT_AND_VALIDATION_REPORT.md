# KneeSense — Repository Audit & Scientific Validation Report

**Application ID:** `VK26-IITI-HT-0186`  
**Status Date:** 2026-11-22

---

## Part 1: Stage 1 Project & Hardware Audit

### What Previously Worked (Document 1 Baseline)
- Custom carrier PCB (KiCad) and 3D-printed PLA + laser-cut acrylic wearable enclosure (~40 × 35 × 15 mm, ~25–30 g).
- Two-node Seeed XIAO nRF52840 Sense BLE capture (`KS_THIGH`, `KS_SHANK`) streaming 6-axis accelerometer (`m/s²`) and gyroscope (`deg/s`) data at ~43–45 Hz (50 Hz firmware target).
- Raw CSV logging (`host_time_s, device, device_t_ms, ax_ms2, ay_ms2, az_ms2, gx_dps, gy_dps, gz_dps, accel_mag_ms2`) and offline raw Python signal plots.

### What Was Built in This Platform
1. **Four-IMU Synchronization & Parser Engine:** Multi-node linear clock-offset and drift alignment, duplicate timestamp rejection, packet-loss measurement, legacy 2-node CSV compatibility, and 4-node bilateral (`IMU_1`..`IMU_4`) support.
2. **Six-Axis Calibration & Relative Knee Kinematics:** Stationary gyroscope bias calibration with automatic motion rejection, gravity alignment, Mahony/Madgwick 6-axis fusion, quaternion relative orientation + swing-twist flexion extraction, and duplicate anatomical-mapping safeguards.
3. **Dual-Mode Gait Analysis:** Automatic selection between a full 5-event / 4-subphase model (when heel + forefoot FSR channels are active) and a reduced 2-event model (single-zone FSR or IMU-only shank angular velocity), refractory-gated step counting, cadence, stance/swing ratios, and reference-distance validated speed.
4. **Configurable FSR Module:** Flexible channel count & anatomical mapping, per-channel linear/quadratic load calibration ($R^2$, Adjusted $R^2$, RMSE, hysteresis), adaptive weighted sliding filter, trapezoidal force impulse (N·s), and hardware-honest discrete foot sensor map.
5. **Six-Stage Quality Gates:** Enforces `COMPLETE`, `REPEAT_REQUIRED`, and `WITHHELD` discipline across packet completeness, timestamp alignment, calibration validity, signal health, protocol movement validity, and cycle repeatability.
6. **Offline Persistence, Longitudinal Comparison & Reporting:** Local SQLite database separating immutable raw CSV archives from processed outputs, non-destructive reprocessing, within-subject baseline comparison (same-protocol enforced), transparent rule-based research insights, CSV/JSON exports, and Python Bleak BLE bridge.

---

## Part 2: Stage 8 Verification & Validation Matrix

| Measurement / Capability | Verification Status | Method & Observed Result | Remaining Physical Requirement |
|---|---|---|---|
| Quaternion algebra & swing-twist extraction | **Verified (Automated Unit Test)** | Exact 60° synthetic pair recovered within `< 0.05°` (`tests/engine.test.ts`). | None (pure math). |
| 6-axis relative knee flexion (synthetic walking) | **Verified (Synthetic Benchmark)** | MAE `< 2.5°`, RMSE `< 3.0°`, stationary zero-motion ROM `< 2.5°`. | **Unvalidated on humans** until compared against a digital goniometer or optical motion capture across participants. |
| 4-IMU clock sync & packet loss detection | **Verified (Automated Unit Test)** | Aligns offset clocks (e.g., `1585000 ms` vs `240100 ms`) and flags `> 5%` packet loss. | Field-test BLE throughput with 4 simultaneous physical XIAO nodes at 50 Hz. |
| Stationary calibration motion-rejection | **Verified (Automated Unit Test)** | Accepts quiet holds (`SD < 2 deg/s`), rejects noisy motion (`SD > 6.5 deg/s`). | Verify on human standing trials across strap placements. |
| Gait cadence & step detection | **Verified (Synthetic Benchmark)** | Cadence relative error `< 5%` on 102 spm synthetic walking; correctly switches between `FULL_5_EVENT` and `REDUCED_2_EVENT`. | Validate against manual step counts and synchronized video annotations on real walking trials. |
| Walking speed & step/stride length | **Reference-Distance Validated (Formula)** | Uses measured walkway distance ÷ active walking time; experimental IMU proxy explicitly flagged unvalidated. | Validate timing boundaries over a measured 10 m / 18 m walkway with stopwatch/video. |
| FSR curve fitting & adaptive filtering | **Verified (Automated Unit Test)** | $R^2 > 0.999$ on reference load points; preserves sharp step plateaus (`> 95%` peak retention). | Perform physical force-gauge calibration on your exact flexible insole material before citing Newtons or kPa. |
| Legacy 2-node CSV import & SQLite persistence | **Verified (Automated Unit Test)** | Parses exact `KS_THIGH`/`KS_SHANK` CSV headers, persists raw CSV separately, blocks cross-protocol baseline comparisons. | Import and inspect full-length field recordings from the prototype SD/BLE logs. |
| Physical BLE hardware link (4 nodes) | **Unverified in Sandbox** | `python_bridge/kneesense_ble_bridge.py` implemented using `bleak` + HTTP ingest. | Confirm exact GATT characteristic UUID in XIAO nRF52840 firmware and test on Windows laptop Bluetooth adapter. |

### Clinical & Research Boundary Statement
KneeSense is an engineering research and movement-assessment platform. It does **not** diagnose knee osteoarthritis, compute clinical severity scores, or measure internal joint contact forces from plantar FSR sensors. All IMU-derived angles and longitudinal deltas must be interpreted within the documented calibration and quality-gate constraints.
