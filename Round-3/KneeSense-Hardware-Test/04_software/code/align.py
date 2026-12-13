#!/usr/bin/env python3
"""Check a KneeSense session and align its raw captures on the shank clock."""

from __future__ import annotations

import argparse
from bisect import bisect_left, bisect_right
import csv
from dataclasses import dataclass
import json
import math
from pathlib import Path
import re
import statistics
import sys
import tempfile


RATE_HZ = 100
SYNC_LIMIT_MS = 10.0
IMU_CHANNELS = ("ax", "ay", "az", "gx", "gy", "gz")
FSR_CHANNELS = ("fsr_heel", "fsr_mt1", "fsr_mt5", "fsr_toe")
DEVICES = ("KS-THIGH", "KS-SHANK")
TIME_EPSILON_S = 1e-8


@dataclass
class Capture:
    origin_us: int
    times_s: list[float]
    sequences: list[int]
    values: list[tuple[int, ...]]


@dataclass
class ClockFit:
    slope: float
    relative_offset_s: float
    start_s: float
    end_s: float


class UnverifiedSync(ValueError):
    """The six sync events cannot be identified or matched reliably."""


def read_capture(path: Path, channels: tuple[str, ...]) -> Capture:
    capture = Capture(0, [], [], [])
    with path.open(newline="", encoding="utf-8-sig") as source:
        reader = csv.DictReader(source, strict=True)
        required = {"seq", "t_dev_us", *channels}
        missing_columns = required - set(reader.fieldnames or [])
        if missing_columns:
            raise ValueError("missing required columns: " + ", ".join(sorted(missing_columns)))
        if len(reader.fieldnames) != len(set(reader.fieldnames)):
            raise ValueError("duplicate CSV column names")
        for row in reader:
            try:
                seq = int(row["seq"])
                timestamp_us = int(row["t_dev_us"])
                sample = tuple(int(row[channel]) for channel in channels)
            except (ValueError, TypeError) as exc:
                raise ValueError(
                    f"line {reader.line_num}: expected integer sequence, device time and channel values"
                ) from exc
            if not capture.times_s:
                capture.origin_us = timestamp_us
            time_s = (timestamp_us - capture.origin_us) / 1_000_000
            if capture.times_s and (time_s <= capture.times_s[-1] or seq <= capture.sequences[-1]):
                raise ValueError(f"line {reader.line_num}: sequence and device time must increase")
            if any(value < 0 or value > 4095 for value in sample[len(IMU_CHANNELS):]):
                raise ValueError(f"line {reader.line_num}: FSR values must be within 0–4095")
            capture.times_s.append(time_s)
            capture.sequences.append(seq)
            capture.values.append(sample)
    return capture


def capture_quality(capture: Capture, channels: tuple[str, ...]) -> dict:
    count = len(capture.times_s)
    duration_s = capture.times_s[-1] if count else 0.0
    expected_count = capture.sequences[-1] - capture.sequences[0] + 1 if count else 0
    lost_count = expected_count - count
    lost_percent = 100 * lost_count / expected_count if expected_count else None
    rate = (expected_count - 1) / duration_s if duration_s else None
    periods_ms = [
        1000 * (time_after - time_before) / (seq_after - seq_before)
        for time_before, time_after, seq_before, seq_after in zip(
            capture.times_s, capture.times_s[1:], capture.sequences, capture.sequences[1:]
        )
    ]
    # The IMU has signed 16-bit outputs. An unloaded FSR can legitimately read zero.
    saturation = dict.fromkeys(channels, 0)
    for channel, values in zip(channels, zip(*capture.values)):
        saturation[channel] = (
            sum(value in (-32768, 32767) for value in values) if channel in IMU_CHANNELS else values.count(4095)
        )
    flags = []
    if rate is None:
        flags.append("insufficient_samples")
    elif abs(rate - RATE_HZ) > RATE_HZ * 0.01:
        flags.append("sample_rate_outside_target")
    if lost_percent is not None and lost_percent >= 1:
        flags.append("lost_samples_outside_target")
    if any(saturation.values()):
        flags.append("sensor_saturation")
    return {
        "sample_count": count,
        "duration_s": duration_s,
        "sample_rate_hz": rate,
        "sample_period_sd_ms": statistics.pstdev(periods_ms) if periods_ms else None,
        "lost_samples": lost_count,
        "lost_sample_percent": lost_percent,
        "saturated_samples": saturation,
        "flags": flags,
    }


def refine_peak(capture: Capture, index: int, highpass: list[float], first: int) -> float:
    """Use a local quadratic fit to reduce sample-grid quantization of peak times."""
    time = capture.times_s[index]
    left_dt = time - capture.times_s[index - 1]
    right_dt = capture.times_s[index + 1] - time
    left, center, right = highpass[index - first - 1:index - first + 2]
    left_slope = (center - left) / left_dt
    right_slope = (right - center) / right_dt
    quadratic = (right_slope - left_slope) / (left_dt + right_dt)
    shift = -(right_slope - quadratic * right_dt) / (2 * quadratic)
    return time + max(-left_dt / 2, min(right_dt / 2, shift))


def detect_triplet(capture: Capture, magnitudes: list[float], edge: str) -> list[float]:
    times = capture.times_s
    duration = times[-1]
    if edge == "start":
        first, stop = 0, bisect_right(times, 11.0)
    else:
        first, stop = bisect_left(times, duration - 13.0), len(times)

    # Subtract a centered local median to isolate brief impacts from changes in tilt.
    highpass = [
        abs(magnitudes[index] - statistics.median(magnitudes[
            bisect_left(times, times[index] - 0.12):bisect_right(times, times[index] + 0.12)
        ]))
        for index in range(first, stop)
    ]
    threshold = max(5.0, 8 * statistics.median(highpass), 0.075 * statistics.median(magnitudes[first:stop]))
    candidates = []
    for index in range(first + 1, stop - 1):
        left, height, right = highpass[index - first - 1:index - first + 2]
        if not (height >= threshold and left < height >= right):
            continue
        if capture.sequences[index + 1] - capture.sequences[index - 1] != 2:
            continue
        if times[index + 1] - times[index - 1] > 0.030:
            continue
        candidates.append((index, height))

    # Suppress ringing within one impact, keeping its strongest peak.
    peaks = []
    for index, height in sorted(candidates, key=lambda peak: peak[1], reverse=True):
        if all(abs(times[index] - times[other]) >= 0.35 for other, _ in peaks):
            peaks.append((index, height))
    peaks.sort()

    triplets = []
    for left, middle, right in zip(peaks, peaks[1:], peaks[2:]):
        a, b, c = times[left[0]], times[middle[0]], times[right[0]]
        if edge == "start" and not 2.0 <= a <= 8.0:
            continue
        if edge == "end" and duration - c > 6.0:
            continue
        if not (0.7 <= b - a <= 1.3 and 0.7 <= c - b <= 1.3 and abs((c - b) - (b - a)) <= 0.3):
            continue
        # Look for the protocol's still period before each triplet. It also keeps
        # sequences of task impacts from easily taking the place of a missed stomp.
        quiet_start = bisect_left(times, a - 1.65, lo=first)
        quiet_end = bisect_right(times, a - 0.15, hi=left[0])
        if quiet_end - quiet_start < 100:
            continue
        weakest_peak = min(left[1], middle[1], right[1])
        if max(highpass[quiet_start - first:quiet_end - first]) > max(threshold, 0.35 * weakest_peak):
            continue
        triplets.append([refine_peak(capture, peak[0], highpass, first) for peak in (left, middle, right)])

    if len(triplets) != 1:
        detail = "no confident" if not triplets else "multiple plausible"
        raise UnverifiedSync(f"{detail} {edge} stomp triplet")
    return triplets[0]


def find_stomps(capture: Capture) -> list[float]:
    if len(capture.times_s) < 3 or capture.times_s[-1] < 8:
        raise UnverifiedSync("capture too short for two distinct stomp triplets")
    magnitudes = [math.hypot(*sample[:3]) for sample in capture.values]
    start = detect_triplet(capture, magnitudes, "start")
    end = detect_triplet(capture, magnitudes, "end")
    if end[0] - start[-1] < 2.0:
        raise UnverifiedSync("start and end stomp triplets need a distinct task interval")
    return start + end


def fit_clocks(thigh: Capture, shank: Capture, stomp_times_s: dict[str, list[float]], sync: dict) -> ClockFit:
    thigh_stomps = stomp_times_s["KS-THIGH"]
    shank_stomps = stomp_times_s["KS-SHANK"]
    line = statistics.linear_regression(thigh_stomps, shank_stomps)
    residuals_ms = [
        (target - (line.slope * source + line.intercept)) * 1000
        for source, target in zip(thigh_stomps, shank_stomps)
    ]
    sync.update({
        "slope": line.slope,
        "offset_s": line.intercept + (shank.origin_us - line.slope * thigh.origin_us) / 1_000_000,
        "drift_ppm": (line.slope - 1) * 1_000_000,
        "residuals_ms": residuals_ms,
        "max_residual_ms": max(map(abs, residuals_ms)),
        "rms_residual_ms": math.sqrt(statistics.mean(residual * residual for residual in residuals_ms)),
    })
    if abs(sync["drift_ppm"]) > 12_000:
        raise UnverifiedSync("clock drift exceeds 1.2%, indicating a suspect stomp match or clock")
    start_s = max(0.0, line.intercept)
    end_s = min(shank.times_s[-1], line.slope * thigh.times_s[-1] + line.intercept)
    if start_s >= end_s:
        raise UnverifiedSync("capture clocks have no overlapping sample range")
    return ClockFit(line.slope, line.intercept, start_s, end_s)


def interpolate(capture: Capture, times: list[float], target: float) -> tuple[int | float | None, ...]:
    right = bisect_left(times, target)
    for neighbor in (right, right - 1):
        if 0 <= neighbor < len(times) and abs(times[neighbor] - target) <= TIME_EPSILON_S:
            return capture.values[neighbor]
    if 0 < right < len(times):
        left = right - 1
        span = times[right] - times[left]
        # At 100 Hz this can fill one missing sample. Longer outages stay blank.
        if capture.sequences[right] - capture.sequences[left] <= 2 and span <= 0.025:
            fraction = (target - times[left]) / span
            return tuple(a + (b - a) * fraction for a, b in zip(capture.values[left], capture.values[right]))
    return (None,) * len(capture.values[0])


def resample(thigh: Capture, shank: Capture, fit: ClockFit) -> tuple[float, list[tuple], dict]:
    first_tick = math.ceil((fit.start_s - TIME_EPSILON_S) * RATE_HZ)
    last_tick = math.floor((fit.end_s + TIME_EPSILON_S) * RATE_HZ)
    thigh_times = [fit.slope * time + fit.relative_offset_s for time in thigh.times_s]
    missing = dict.fromkeys(DEVICES, 0)
    samples = []
    for tick in range(first_tick, last_tick + 1):
        target = tick / RATE_HZ
        thigh_sample = interpolate(thigh, thigh_times, target)
        shank_sample = interpolate(shank, shank.times_s, target)
        missing["KS-THIGH"] += thigh_sample[0] is None
        missing["KS-SHANK"] += shank_sample[0] is None
        samples.append(((tick - first_tick) / RATE_HZ, *thigh_sample, *shank_sample))
    return first_tick / RATE_HZ, samples, missing


def bench_lag(rows: list[tuple], grid_start: float, shank_stomps: list[float]) -> dict:
    # Restrict independent correlation to the middle half of the task. Norms are
    # invariant to how the pods were rotated relative to one another on the bench.
    task_start, task_end = shank_stomps[2], shank_stomps[3]
    trim_s = (task_end - task_start) / 4
    start = max(0, math.ceil((task_start + trim_s - grid_start) * RATE_HZ))
    end = min(len(rows), math.floor((task_end - trim_s - grid_start) * RATE_HZ) + 1)
    thigh_gyro, shank_gyro = [], []
    for row in rows[start:end]:
        thigh = row[4:7]
        shank = row[10:13]
        thigh_gyro.append(None if thigh[0] is None else math.hypot(*thigh))
        shank_gyro.append(None if shank[0] is None else math.hypot(*shank))
    max_lag = 10
    valid = [
        index for index in range(max_lag, len(thigh_gyro) - max_lag)
        if thigh_gyro[index] is not None and None not in shank_gyro[index - max_lag:index + max_lag + 1]
    ]
    if len(valid) < RATE_HZ:
        return {"status": "unverified", "reason": "less than one second of usable central gyro data"}
    source = [thigh_gyro[index] for index in valid]
    scores = {}
    try:
        for lag in range(-max_lag, max_lag + 1):
            scores[lag] = statistics.correlation(source, [shank_gyro[index + lag] for index in valid])
    except statistics.StatisticsError:
        return {"status": "unverified", "reason": "central gyro traces have insufficient variation"}
    lag = max(scores, key=scores.get)
    score = scores[lag]
    if abs(lag) == max_lag or score < 0.7 or any(
        other_score >= score - 0.01 for other, other_score in scores.items() if abs(other - lag) > 2
    ):
        return {
            "status": "unverified",
            "reason": "central gyro correlation has no distinct lag peak",
            "correlation": score,
        }
    lag_ms = lag * 1000 / RATE_HZ
    return {
        "status": "passed" if abs(lag_ms) <= SYNC_LIMIT_MS else "failed",
        "shank_lag_ms": lag_ms,
        "correlation": score,
        "sample_count": len(valid),
    }


def write_atomic(path: Path, writer) -> None:
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="", dir=path.parent, delete=False) as target:
        temporary_path = Path(target.name)
        try:
            writer(target)
            target.close()
            temporary_path.replace(path)
        finally:
            temporary_path.unlink(missing_ok=True)


def write_aligned(path: Path, samples: list[tuple]) -> None:
    def write_csv(target):
        writer = csv.writer(target)
        writer.writerow([
            "t_s",
            *(f"thigh_{channel}" for channel in IMU_CHANNELS),
            *(f"shank_{channel}" for channel in IMU_CHANNELS + FSR_CHANNELS),
        ])
        writer.writerows(samples)

    write_atomic(path, write_csv)


def existing_full_report(session_dir: Path, checked: dict) -> dict | None:
    """Keep an alignment report when a check-only run sees the same inputs."""
    quality_path = session_dir / "quality.json"
    inputs = [session_dir / f"{device}_raw.csv" for device in DEVICES]
    inputs.extend((session_dir / "session.json", session_dir / "aligned.csv"))
    try:
        previous_mtime = quality_path.stat().st_mtime_ns
        if any(path.stat().st_mtime_ns > previous_mtime for path in inputs):
            return None
        previous = json.loads(quality_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(previous, dict) or not isinstance(previous.get("sync"), dict):
        return None
    comparable_fields = ("session_id", "task", "simulated", "devices")
    if "aligned_rows" in previous["sync"] and all(previous.get(key) == checked[key] for key in comparable_fields):
        return previous
    return None


def process(session_dir: Path, check_only: bool = False) -> dict:
    metadata_path = session_dir / "session.json"
    metadata = {}
    metadata_error = None
    flags = []
    try:
        contents = json.loads(metadata_path.read_text(encoding="utf-8"))
        if not isinstance(contents, dict):
            raise ValueError("session.json must contain a JSON object")
        metadata = contents
    except FileNotFoundError:
        flags.append("missing_session_metadata")
    except (OSError, ValueError) as exc:
        flags.append("invalid_session_metadata")
        metadata_error = str(exc)
    has_metadata = not flags
    session_id = metadata.get("session_id") or session_dir.name
    provenance_fields = ("source", "provenance", "data_source", "firmware_version")
    simulated = metadata.get("simulated") is True or any(
        str(metadata.get(key, "")).strip().upper() == "SIMULATED" for key in provenance_fields
    ) or any(
        re.match(r"SIMULATED(?:[^A-Z0-9]|$)", str(value).strip().upper())
        for value in (session_id, session_dir.name, metadata.get("notes", ""))
    )
    quality = {
        "session_id": session_id,
        "task": metadata.get("task"),
        "simulated": simulated,
        "knee_angle_usable": False,
        "devices": {},
        "sync": {"status": "not_run", "limit_ms": SYNC_LIMIT_MS},
        "flags": flags,
    }
    if metadata_error:
        quality["metadata_error"] = metadata_error
    if simulated:
        quality["flags"].append("simulated")

    captures = {}
    for device in DEVICES:
        path = session_dir / f"{device}_raw.csv"
        if not path.exists():
            continue
        channels = IMU_CHANNELS + (FSR_CHANNELS if device == "KS-SHANK" else ())
        try:
            capture = read_capture(path, channels)
        except (ValueError, csv.Error, OSError) as exc:
            quality["devices"][device] = {"flags": ["invalid_capture"], "error": str(exc)}
            quality["flags"].append("invalid_capture")
            continue
        captures[device] = capture
        quality["devices"][device] = capture_quality(capture, channels)
    if not quality["devices"]:
        quality["flags"].append("no_captures")

    sync = quality["sync"]
    aligned_path = session_dir / "aligned.csv"
    samples = []
    if check_only:
        if has_metadata:
            previous = existing_full_report(session_dir, quality)
            if previous is not None:
                return previous
        sync["reason"] = "quality check requested"
    elif len(captures) != 2:
        quality["flags"].append("sync_unavailable")
        sync["reason"] = "alignment requires two valid pod captures"
    else:
        try:
            stomp_times_s = {}
            for device, capture in captures.items():
                try:
                    stomp_times_s[device] = find_stomps(capture)
                except UnverifiedSync as exc:
                    raise UnverifiedSync(f"{device}: {exc}") from exc
            sync["stomp_times_since_first_sample_s"] = stomp_times_s
            thigh, shank = captures["KS-THIGH"], captures["KS-SHANK"]
            fit = fit_clocks(thigh, shank, stomp_times_s, sync)
            grid_start, samples, missing = resample(thigh, shank, fit)
            if not samples:
                raise UnverifiedSync("no overlapping samples on the 100 Hz grid")
            sync["aligned_rows"] = len(samples)
            sync["aligned_start_since_first_shank_sample_s"] = grid_start
            sync["unaligned_rows_by_device"] = missing
            if any(missing.values()):
                quality["flags"].append("aligned_sample_gaps")
            sync["status"] = "passed"
            if sync["max_residual_ms"] > SYNC_LIMIT_MS + 1e-6:
                sync["status"] = "failed"
                quality["flags"].append("sync_residual_outside_target")
            if quality["task"] == "sync_bench":
                sync["bench"] = bench_lag(samples, grid_start, stomp_times_s["KS-SHANK"])
                bench_status = sync["bench"]["status"]
                if bench_status != "passed":
                    quality["flags"].append("sync_bench_" + bench_status)
                    if sync["status"] == "passed":
                        sync["status"] = bench_status
            quality["knee_angle_usable"] = sync["status"] == "passed" and has_metadata and not any(missing.values())
        except UnverifiedSync as exc:
            sync.update(status="unverified", reason=str(exc))
            quality["flags"].append("sync_unverified")

    if samples:
        write_aligned(aligned_path, samples)
    elif not check_only:
        aligned_path.unlink(missing_ok=True)
    write_atomic(
        session_dir / "quality.json",
        lambda target: target.write(json.dumps(quality, indent=2, allow_nan=False) + "\n"),
    )
    return quality


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("session_dir", type=Path, help="directory containing the raw CSVs and session.json")
    parser.add_argument("--check-only", action="store_true", help="check raw data without rerunning alignment")
    args = parser.parse_args()
    try:
        quality = process(args.session_dir, args.check_only)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{parser.prog}: {exc}\n")
    for device, stats in quality["devices"].items():
        if "error" in stats:
            print(f"{device}: {stats['error']}", file=sys.stderr)
        elif stats["sample_rate_hz"] is None:
            print(f"{device}: insufficient samples for a rate estimate")
        else:
            print(f"{device}: {stats['sample_rate_hz']:.2f} Hz, {stats['lost_samples']} lost samples")
    sync = quality["sync"]
    if "max_residual_ms" in sync:
        print(
            f"Sync {sync['status']}: {sync['max_residual_ms']:.3f} ms max residual, "
            f"{sync['drift_ppm']:.1f} ppm drift"
        )
    if "reason" in sync:
        print(f"Sync {sync['status']}: {sync['reason']}")
    if "metadata_error" in quality:
        print(f"session.json: {quality['metadata_error']}", file=sys.stderr)
    if not args.check_only:
        print("Knee angle usable: " + ("yes" if quality["knee_angle_usable"] else "no"))
    print(f"Quality: {args.session_dir / 'quality.json'}")
    if {"no_captures", "invalid_capture", "invalid_session_metadata"} & set(quality["flags"]):
        return 1
    return int(not args.check_only and len(quality["devices"]) == 2 and not quality["knee_angle_usable"])


if __name__ == "__main__":
    sys.exit(main())
