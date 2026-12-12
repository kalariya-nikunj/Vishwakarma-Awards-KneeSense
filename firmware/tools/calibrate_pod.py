#!/usr/bin/env python3
"""Derive per-pod calibration from a short *stationary* capture.

The firmware ships raw counts (final v1 contract); calibration is laptop-side.
From one still recording this computes, per device:
  * gyro zero-rate bias  (mean gx,gy,gz -> counts and deg/s)
  * accel gravity check   (mean vector magnitude in g; should be ~1.0) and the
    measured gravity direction (a 1-position sanity check -- full accel
    scale/offset needs a 6-position routine, see CALIBRATION.md)
  * FSR unloaded baseline  (mean per site, shank only -- pods must be unloaded)
  * measured sample rate
and writes calibration.json next to the raw files. Raw CSVs are never modified.

Usage:
    python3 calibrate_pod.py <session_dir>      # reads KS-*_raw.csv
    python3 calibrate_pod.py --selftest         # offline math check, no files

Input columns (raw CSV written by the laptop logger, one file per pod):
    seq,t_dev_us,t_host_ns,ax,ay,az,gx,gy,gz[,fsr_heel,fsr_mt1,fsr_mt5,fsr_toe]
"""
from __future__ import annotations

import csv
import json
import math
import sys
from pathlib import Path

# Nominal LSM6DS3TR-C sensitivities at the firmware's configured ranges.
# VERIFY against the datasheet / on the rig; recorded here so downstream code
# and future re-derivation see exactly what was assumed.
ACCEL_G_PER_LSB = 0.000244   # +/- 8 g  -> 0.244 mg/LSB
GYRO_DPS_PER_LSB = 0.070     # +/- 2000 dps -> 70 mdps/LSB
MOTION = ("ax", "ay", "az", "gx", "gy", "gz")
FSR = ("fsr_heel", "fsr_mt1", "fsr_mt5", "fsr_toe")


def _mean(xs):
    return sum(xs) / len(xs) if xs else 0.0


def calibrate(rows: list[dict], device: str) -> dict:
    if not rows:
        raise ValueError(f"{device}: no samples")
    cols = {k: [float(r[k]) for r in rows] for k in MOTION}
    gbias = {k: _mean(cols[k]) for k in ("gx", "gy", "gz")}
    ax, ay, az = _mean(cols["ax"]), _mean(cols["ay"]), _mean(cols["az"])
    gmag_g = math.sqrt(ax * ax + ay * ay + az * az) * ACCEL_G_PER_LSB

    # measured rate from device time (us)
    t = [int(r["t_dev_us"]) for r in rows]
    rate = (len(t) - 1) / ((t[-1] - t[0]) / 1e6) if len(t) > 1 and t[-1] > t[0] else 0.0

    # gyro noise (std) as a stillness quality indicator
    def _std(xs, m):
        return math.sqrt(_mean([(x - m) ** 2 for x in xs])) if xs else 0.0
    gstd = {k: _std(cols[k], gbias[k]) for k in ("gx", "gy", "gz")}

    out = {
        "device": device,
        "n_samples": len(rows),
        "measured_rate_hz": round(rate, 2),
        "sensitivities": {
            "accel_g_per_lsb": ACCEL_G_PER_LSB,
            "gyro_dps_per_lsb": GYRO_DPS_PER_LSB,
            "accel_range_g": 8, "gyro_range_dps": 2000,
            "note": "nominal LSM6DS3TR-C; verify against datasheet and rig",
        },
        "gyro_bias_counts": {k: round(gbias[k], 2) for k in gbias},
        "gyro_bias_dps": {k: round(gbias[k] * GYRO_DPS_PER_LSB, 4) for k in gbias},
        "gyro_noise_counts_std": {k: round(gstd[k], 2) for k in gstd},
        "accel_gravity_check": {
            "mean_counts": {"ax": round(ax, 1), "ay": round(ay, 1), "az": round(az, 1)},
            "magnitude_g": round(gmag_g, 4),
            "ok": bool(0.9 <= gmag_g <= 1.1),
            "note": "1-position sanity only; 6-position needed for full accel cal",
        },
    }
    if all(f in rows[0] and rows[0][f] not in ("", None) for f in FSR):
        base = {f: round(_mean([float(r[f]) for r in rows]), 1) for f in FSR}
        out["fsr_unloaded_baseline_counts"] = base
        out["fsr_note"] = "pods must be UNLOADED for this capture; record R_fixed in session.json"
    return out


def run_session(session_dir: Path) -> int:
    results = {}
    files = sorted(session_dir.glob("KS-*_raw.csv"))
    if not files:
        print(f"calibrate: no KS-*_raw.csv in {session_dir}", file=sys.stderr)
        return 2
    for path in files:
        device = path.name.removesuffix("_raw.csv")
        with path.open(encoding="utf-8", newline="") as fh:
            rows = list(csv.DictReader(fh))
        cal = calibrate(rows, device)
        results[device] = cal
        gb = cal["gyro_bias_dps"]
        ac = cal["accel_gravity_check"]
        print(f"{device}: rate {cal['measured_rate_hz']} Hz, "
              f"gyro bias {gb['gx']}/{gb['gy']}/{gb['gz']} dps, "
              f"|accel| {ac['magnitude_g']} g {'OK' if ac['ok'] else 'CHECK'}")
    out = session_dir / "calibration.json"
    out.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    print(f"calibrate: wrote {out}")
    return 0


def selftest() -> int:
    # Synthesize a still shank capture: known gyro bias + gravity on az.
    bias = {"gx": -12.0, "gy": 7.0, "gz": 3.0}
    g_counts = 1.0 / ACCEL_G_PER_LSB      # 1 g on az
    rows = []
    for i in range(500):
        t = 1_000_000 + i * 10_000
        rows.append({
            "seq": i, "t_dev_us": t, "t_host_ns": 0,
            "ax": 2, "ay": -3, "az": round(g_counts),
            "gx": bias["gx"], "gy": bias["gy"], "gz": bias["gz"],
            "fsr_heel": 40, "fsr_mt1": 35, "fsr_mt5": 38, "fsr_toe": 42,
        })
    cal = calibrate(rows, "KS-SHANK")
    assert abs(cal["gyro_bias_counts"]["gx"] - bias["gx"]) < 1e-6, cal
    assert abs(cal["gyro_bias_dps"]["gy"] - bias["gy"] * GYRO_DPS_PER_LSB) < 1e-9
    assert cal["accel_gravity_check"]["ok"], cal["accel_gravity_check"]
    assert abs(cal["measured_rate_hz"] - 100.0) < 0.5, cal["measured_rate_hz"]
    assert cal["fsr_unloaded_baseline_counts"]["fsr_heel"] == 40.0
    print("calibrate self-test passed:", json.dumps(cal["gyro_bias_dps"]))
    return 0


def main() -> int:
    args = sys.argv[1:]
    if not args or args[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    if args[0] == "--selftest":
        return selftest()
    return run_session(Path(args[0]))


if __name__ == "__main__":
    sys.exit(main())
