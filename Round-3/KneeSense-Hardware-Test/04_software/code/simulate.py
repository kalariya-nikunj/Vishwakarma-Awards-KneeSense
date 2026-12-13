"""Generate a deterministic two-pod walking fixture for software checks."""

import argparse
import csv
import json
import math
from pathlib import Path


RATE = 100
ACCEL_COUNTS_PER_G = 4096
GYRO_COUNTS_PER_DPS = 16.384
FIELDS = ("seq", "t_dev_us", "t_host_ns", "ax", "ay", "az", "gx", "gy", "gz",
          "fsr_heel", "fsr_mt1", "fsr_mt5", "fsr_toe")
REAL_DATA = Path(__file__).resolve().parents[2] / "data"


def tilt(t, thigh, duration):
    """Angles in degrees. Ease the first and last steps into quiet standing."""
    start, end = 8, duration - 8
    if not start < t < end:
        return 0.0
    ramp = min(1, t - start, end - t)
    envelope = (1 - math.cos(math.pi * ramp)) / 2
    phase = 2 * math.pi * (t - start) / 1.1
    if thigh:
        return envelope * (10 + 15 * math.sin(phase))
    return envelope * (-12 + 19 * math.sin(phase - 0.9))


def load_pulse(phase, centre, width):
    return max(0.0, 1 - abs(phase - centre) / width)


def generate_csv(folder, thigh, duration, slope, offset, stomps):
    name = "KS-THIGH" if thigh else "KS-SHANK"
    with (folder / f"{name}_raw.csv").open("x", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(FIELDS)
        for seq in range(duration * RATE):
            t = seq / RATE
            shank_s = 1 + t
            board_s = (shank_s - offset) / slope if thigh else shank_s
            # Five samples arrive together. The host clock is diagnostic only.
            host_ns = 10_000_000_000 + (seq // 5 + 1) * 50_000_000 + (2_000_000 if thigh else 0)
            angle = math.radians(tilt(t, thigh, duration))
            dt = 1 / RATE
            velocity = (tilt(t + dt, thigh, duration) - tilt(t - dt, thigh, duration)) / (2 * dt)
            distance = min(abs(t - stomp) for stomp in stomps)
            jolt = max(0.0, 1 - distance / 0.035)
            scale = ACCEL_COUNTS_PER_G * (1 + (1.4 if thigh else 2.1) * jolt)
            fsr = [""] * 4
            if not thigh:
                phase = ((t - 8) / 1.1) % 1
                walking = 8 < t < duration - 8
                fsr = [round(25 + (height * load_pulse(phase, peak, width) if walking else 0))
                       for height, peak, width in ((2000, .10, .10), (1700, .40, .21),
                                                   (1400, .40, .21), (1450, .52, .10))]
                fsr[0] += round(2200 * jolt)
            writer.writerow([seq, round(board_s * 1e6), host_ns, round(scale * math.sin(angle)),
                             0, round(scale * math.cos(angle)), 0,
                             round(velocity * GYRO_COUNTS_PER_DPS), 0, *fsr])


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("session_dir", type=Path, help="new folder named SIMULATED_… outside real data/")
    parser.add_argument("--duration", type=int, default=32, help="simulated seconds, minimum 24")
    parser.add_argument("--offset-ms", type=float, default=250, help="intercept, thigh to shank time")
    parser.add_argument("--drift-ppm", type=float, default=120, help="slope minus one, in ppm")
    args = parser.parse_args()
    folder = args.session_dir.resolve()
    if not folder.name.startswith("SIMULATED_") or REAL_DATA in folder.parents:
        parser.error("choose a new SIMULATED_… directory outside the project's real data/")
    if args.duration < 24:
        parser.error("--duration must be at least 24 seconds for two distinct stomp groups")
    slope = 1 + args.drift_ppm * 1e-6
    offset = args.offset_ms / 1000
    if not (0.99 <= slope <= 1.01 and abs(offset) <= 1):
        parser.error("choose a finite drift within ±10000 ppm and offset within ±1000 ms")
    try:
        folder.mkdir(parents=True, exist_ok=False)
    except FileExistsError:
        parser.error(f"session already exists: {folder}")
    stomps = [4, 5, 6, args.duration - 6, args.duration - 5, args.duration - 4]
    session = {
        "session_id": folder.name, "participant": "", "age_group": "", "age": None,
        "sex": "", "height_cm": None, "weight_kg": None, "leg": "right",
        "task": "walk10m", "trial": 1, "firmware_version": "SIMULATED", "sample_rate_hz": RATE,
        "accel_range_g": 8, "gyro_range_dps": 2000,
        "fsr_resistors_ohm": dict.fromkeys(("heel", "mt1", "mt5", "toe"), 0),
        "mounting": "SIMULATED sagittal rotation about +y, gravity along +z at rest",
        "reference": {"stopwatch_s": None, "video_file": "", "manual_count": None, "goniometer_deg": None},
        "notes": "SIMULATED software fixture. No participant, measured distance or hardware references.",
    }
    write_json(folder / "session.json", session)
    calibration = {
        "accel_sin_axis": "+x", "accel_cos_axis": "+z", "gyro_axis": "+y",
        "accel_counts_per_g": ACCEL_COUNTS_PER_G, "gyro_counts_per_dps": GYRO_COUNTS_PER_DPS,
        "accel_range_g": 8, "gyro_range_dps": 2000,
    }
    write_json(folder / "calibration.json", {"source": "SIMULATED", "thigh": calibration, "shank": calibration})
    write_json(folder / "simulation_truth.json", {
        "source": "SIMULATED", "thigh_to_shank_slope": slope,
        "thigh_to_shank_offset_s": offset, "stomps_s_from_first_sample": stomps,
    })
    for thigh in (False, True):
        generate_csv(folder, thigh, args.duration, slope, offset, stomps)
    print(f"SIMULATED fixture written to {folder}")


if __name__ == "__main__":
    main()
