"""Estimate sagittal-plane knee flexion from a synchronized KneeSense session.

For each pod, provide a thigh/shank object in the calibration JSON. The fields
accel_sin_axis, accel_cos_axis and gyro_axis are signed axes such as "+x" or
"-z". Use two accelerometer axes in the sagittal plane and the perpendicular
gyro axis. Check the signs with a known rotation: atan2(sin, cos) and the
integrated gyro must increase in the same direction on both pods, and bending
the rig knee must increase thigh tilt minus shank tilt. Supply accel_range_g,
gyro_range_dps, accel_counts_per_g and gyro_counts_per_dps for each pod using
verified raw-count sensitivities at the recording's configured ranges.

An input validation error exits with code 2 and preserves prior outputs. Use
the status from the current run when deciding whether a result is current.

Filter equation: Tian et al., Sensors 2019, doi:10.3390/s19030483, eq. (10).
"""

import bisect
import csv
import json
import math
import re
from dataclasses import dataclass
from pathlib import Path
from statistics import fmean
from tempfile import NamedTemporaryFile

from . import orientation


PODS = ("thigh", "shank")
CHANNELS = ("ax", "ay", "az", "gx", "gy", "gz")
PERIOD_S = 0.01
TIME_TOLERANCE_S = 1e-5
RIG_ANGLES = (0, 30, 60, 90, 120)
RIG_REPEATS = (1, 2, 3)
RIG_HOLD_S = 5
RIG_TARGET_DEG = 5


def number(value, label):
    try:
        result = float(value) if not isinstance(value, bool) else math.nan
    except (TypeError, ValueError):
        result = math.nan
    if not math.isfinite(result):
        raise ValueError(f"{label} must be a finite number")
    return result


def positive(value, label):
    result = number(value, label)
    if result <= 0:
        raise ValueError(f"{label} must be greater than zero")
    return result


def read_json(path):
    with path.open(encoding="utf-8") as file:
        result = json.load(file)
    if not isinstance(result, dict):
        raise ValueError(f"{path.name} must contain a JSON object")
    return result


def read_csv(path, columns):
    with path.open(newline="", encoding="utf-8-sig") as file:
        reader = csv.DictReader(file)
        names = reader.fieldnames or []
        missing = [column for column in columns if column not in names]
        if missing or len(names) != len(set(names)):
            raise ValueError(f"{path.name} needs unique column headers including {', '.join(columns)}")
        for row in reader:
            yield tuple(number(row[column], f"{path.name} line {reader.line_num} {column}")
                        for column in columns)


def signed_axis(value, label):
    if not isinstance(value, str) or not re.fullmatch(r"[+-][xyz]", value):
        raise ValueError(f"{label} must be +x, -x, +y, -y, +z or -z")
    return "xyz".index(value[1]), 1 if value[0] == "+" else -1


@dataclass(frozen=True)
class PodCalibration:
    sin_axis: tuple[int, int]
    cos_axis: tuple[int, int]
    gyro_axis: tuple[int, int]
    counts_per_g: float
    counts_per_dps: float

    @classmethod
    def read(cls, pod, config, session):
        settings = config.get(pod)
        if not isinstance(settings, dict):
            raise ValueError(f"calibration requires a {pod} object")
        sin_axis, cos_axis, gyro_axis = (
            signed_axis(settings.get(field), f"{pod}.{field}")
            for field in ("accel_sin_axis", "accel_cos_axis", "gyro_axis")
        )
        if len({sin_axis[0], cos_axis[0], gyro_axis[0]}) != 3:
            raise ValueError(f"{pod}: use two sagittal accelerometer axes and one perpendicular gyro axis")
        for field in ("accel_range_g", "gyro_range_dps"):
            if positive(settings.get(field), f"{pod}.{field}") != positive(session.get(field), f"session.{field}"):
                raise ValueError(f"{pod}.{field} differs from the recorded range")
        return cls(sin_axis, cos_axis, gyro_axis,
                   positive(settings.get("accel_counts_per_g"), f"{pod}.accel_counts_per_g"),
                   positive(settings.get("gyro_counts_per_dps"), f"{pod}.gyro_counts_per_dps"))


def wrapped(angle):
    return (angle + 180) % 360 - 180


def window(times, start, end, minimum_s, label):
    """Find samples in [start, end) and require a full interval on the grid."""
    first = bisect.bisect_left(times, start - TIME_TOLERANCE_S)
    stop = bisect.bisect_left(times, end - TIME_TOLERANCE_S)
    if end - start < minimum_s - TIME_TOLERANCE_S:
        raise ValueError(f"{label} must span at least {minimum_s:g} s")
    if (start < times[0] - TIME_TOLERANCE_S or end > times[-1] + PERIOD_S + TIME_TOLERANCE_S
            or stop - first < round(minimum_s / PERIOD_S)):
        raise ValueError(f"{label} has incomplete 100 Hz sample coverage")
    return slice(first, stop)


def segment_tilt(pod, times, rows, calibration, zero, tau, estimator):
    sin_index, sin_sign = calibration.sin_axis
    cos_index, cos_sign = calibration.cos_axis
    gyro_index, gyro_sign = calibration.gyro_axis
    measured, rates, projections = [], [], []
    for index, row in enumerate(rows):
        accel = tuple(value / calibration.counts_per_g for value in row[:3])
        gyro = tuple(value / calibration.counts_per_dps for value in row[3:])
        sine, cosine = sin_sign * accel[sin_index], cos_sign * accel[cos_index]
        measured.append(math.degrees(math.atan2(sine, cosine)))
        rates.append(gyro_sign * gyro[gyro_index])
        projections.append(math.hypot(sine, cosine))
        if zero.start <= index < zero.stop:
            if not 0.85 <= math.hypot(*accel) <= 1.15 or math.hypot(*gyro) > 5 or projections[-1] < 0.8:
                raise ValueError(f"{pod}: standing-zero interval must be quiet with gravity in the sagittal plane")

    standing = measured[zero]
    relative = [wrapped(angle - standing[0]) for angle in standing]
    if max(relative) - min(relative) > 3:
        raise ValueError(f"{pod}: sagittal tilt varies by more than 3 degrees during standing zero")
    if estimator == orientation.VQF_6D:
        tilt = orientation.vqf_tilt(pod, rows, calibration, zero, PERIOD_S)
        standing_zero = fmean(tilt[zero])
        return [wrapped(angle - standing_zero) for angle in tilt]
    bias = fmean(rates[zero])

    if projections[0] < 0.2:
        raise ValueError(f"{pod}: initial sagittal gravity projection is too small to initialize tilt")
    tilt = [measured[0]]
    for index in range(1, len(times)):
        dt = times[index] - times[index - 1]
        predicted = tilt[-1] + ((rates[index - 1] + rates[index]) / 2 - bias) * dt
        correction = wrapped(measured[index] - predicted)
        # Near-zero sagittal projection has an unreliable atan2 angle.
        gain = dt / (tau + dt) if projections[index] >= 0.2 else 0
        tilt.append(predicted + gain * correction)
    standing_zero = fmean(tilt[zero])
    return [wrapped(angle - standing_zero) for angle in tilt]


def is_simulated(session_dir, session, quality, calibration):
    """Check boolean, explicit provenance, and leading ID or notes markers."""
    if re.match(r"SIMULATED(?:[^A-Z0-9]|$)", session_dir.name.upper()):
        return True
    for record in (session, quality, calibration, *(calibration[pod] for pod in PODS)):
        if record.get("simulated") is True:
            return True
        if any(str(record.get(field, "")).strip().upper() == "SIMULATED"
               for field in ("source", "provenance", "data_source", "firmware_version")):
            return True
        if any(re.match(r"SIMULATED(?:[^A-Z0-9]|$)", str(record.get(field, "")).strip().upper())
               for field in ("session_id", "notes")):
            return True
    return False


def rig_validation(path, times, knee, source):
    fields = ("start_s", "end_s", "nominal_deg", "reference_deg", "repeat")
    windows = sorted(read_csv(path, fields))
    required = {(angle, repeat) for angle in RIG_ANGLES for repeat in RIG_REPEATS}
    seen = set()
    holds = []
    previous_end = -math.inf
    for start, end, angle, reference, repeat in windows:
        label = f"rig hold {angle:g} degrees, repeat {repeat:g}"
        key = (angle, repeat)
        if key not in required or key in seen or start < previous_end:
            raise ValueError(f"{label} is unexpected, duplicated or overlaps another hold")
        if not 0 <= reference <= 180:
            raise ValueError(f"{label}: reference_deg must be a goniometer reading in [0, 180]")
        # Half the 30 degree spacing keeps adjacent test positions distinct.
        if abs(reference - angle) >= 15:
            raise ValueError(f"{label}: goniometer reference must be within 15 degrees of the nominal position")
        samples = knee[window(times, start, end, RIG_HOLD_S, label)]
        errors = [sample - reference for sample in samples]
        holds.append({"start_s": start, "end_s": end, "nominal_deg": int(angle),
                      "reference_deg": reference, "repeat": int(repeat), "sample_count": len(samples),
                      "mean_measured_deg": fmean(samples), "mean_error_deg": fmean(errors),
                      "mean_absolute_error_deg": fmean(map(abs, errors))})
        seen.add(key)
        previous_end = end

    missing = sorted(required - seen)
    mean_error = fmean(hold["mean_error_deg"] for hold in holds) if holds else None
    mae = fmean(hold["mean_absolute_error_deg"] for hold in holds) if holds else None
    passed = source == "RECORDED" and not missing and mae is not None and mae <= RIG_TARGET_DEG
    if source == "SIMULATED":
        status = "SIMULATED"
    elif missing:
        status = "incomplete"
    else:
        status = "pass" if passed else "fail"
    return {"test_id": "B4", "source": source, "status": status, "passed": passed,
            "mae_target_deg": RIG_TARGET_DEG, "mean_error_deg": mean_error,
            "mean_absolute_error_deg": mae, "holds": holds,
            "missing_holds": [{"nominal_deg": angle, "repeat": repeat} for angle, repeat in missing]}


def write_derived(path, write):
    with NamedTemporaryFile(mode="w", encoding="utf-8", newline="", dir=path.parent,
                            prefix=f".{path.stem}-", delete=False) as file:
        temporary = Path(file.name)
        try:
            write(file)
            file.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def angle_series(session_dir, config, zero_bounds, tau):
    quality = read_json(session_dir / "quality.json")
    if quality.get("knee_angle_usable") is not True:
        raise ValueError("quality.json must report knee_angle_usable: true")
    session = read_json(session_dir / "session.json")
    estimator = config.get("estimator", orientation.COMPLEMENTARY)
    current_version = orientation.method_version(estimator)
    if config.get("estimator_version", current_version) != current_version:
        raise ValueError("The installed angle estimator differs from the verified rig version. Recheck the rig.")
    calibration = [PodCalibration.read(pod, config, session) for pod in PODS]
    columns = ("t_s", *(f"{pod}_{channel}" for pod in PODS for channel in CHANNELS))
    rows = list(read_csv(session_dir / "aligned.csv", columns))
    if not rows:
        raise ValueError("aligned.csv contains no samples")
    times = [row[0] for row in rows]
    if any(abs((current - previous) - PERIOD_S) > TIME_TOLERANCE_S
           for previous, current in zip(times, times[1:])):
        raise ValueError("aligned.csv must have a continuous 100 Hz time grid; check for missing or duplicate rows")
    zero = window(times, *zero_bounds, minimum_s=1, label="standing-zero interval")
    thigh = segment_tilt("thigh", times, [row[1:7] for row in rows], calibration[0], zero, tau, estimator)
    shank = segment_tilt("shank", times, [row[7:13] for row in rows], calibration[1], zero, tau, estimator)
    knee = [wrapped(thigh_angle - shank_angle) for thigh_angle, shank_angle in zip(thigh, shank)]
    source = "SIMULATED" if is_simulated(session_dir, session, quality, config) else "RECORDED"

    return times, thigh, shank, knee, source, estimator


def write_series(session_dir, series):
    times, thigh, shank, knee, source, estimator = series
    def write_angles(file):
        writer = csv.writer(file)
        writer.writerow(("t_s", "thigh_tilt_deg", "shank_tilt_deg", "knee_angle_deg", "source", "estimator"))
        writer.writerows((t, a, b, k, source, estimator) for t,a,b,k in zip(times, thigh, shank, knee))
    write_derived(session_dir / "knee_angle.csv", write_angles)


def process_session(session_dir, calibration_path, zero_bounds, tau, rig_windows):
    config = read_json(calibration_path)
    series = angle_series(session_dir, config, zero_bounds, tau)
    times, _, _, knee, source, estimator = series
    if source == "RECORDED" and estimator == orientation.VQF_6D:
        gate = config.get("rig_selection") or {}
        simple, vqf = gate.get("complementary_mae_deg"), gate.get("vqf_6d_mae_deg")
        if (gate.get("source") != "RECORDED" or not gate.get("session_id") or gate.get("status") != "pass"
                or type(simple) not in (int, float) or type(vqf) not in (int, float)
                or not math.isfinite(simple) or not 0 <= vqf < simple or vqf > RIG_TARGET_DEG):
            raise ValueError("The VQF profile needs a passing recorded rig comparison with lower error than complementary tilt.")
    report = None
    if rig_windows is not None:
        if read_json(session_dir/"session.json").get("task") != "rig":
            raise ValueError("rig validation requires session.json with task set to rig")
        report = rig_validation(rig_windows, times, knee, source)
    write_series(session_dir, series)
    if report is not None:
        write_derived(session_dir / "rig_validation.json", lambda file: file.write(json.dumps(report, indent=2) + "\n"))
    return len(times), source, report
