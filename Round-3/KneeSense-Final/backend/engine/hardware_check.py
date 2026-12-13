"""Guided phase definitions, common-mount tests and report checks from T29."""

import csv
from html import escape
import json
import math

from . import align, bench_response, dual_bench, logger

DEVICES = logger.DEVICES


def read_json(path):
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError(f"{path.name} must contain a JSON object.")
    return value


def write_json(path, value):
    align.write_atomic(path, lambda handle: json.dump(value, handle, indent=2, allow_nan=False))


def timed_phases(mode, duration):
    if mode == "bench":
        return bench_response.PHASES
    rigid = mode == "sync"
    tap = "Tap the common rigid mount now." if rigid else "Give one comfortable shared sync cue now."
    middle = ("Rotate both attached pods together with varied speeds and pauses."
              if rigid else "Begin the marked walk. Have an observer time the two torso crossings.")
    return [
        ("start_still", 3, "Hold still. Both pods need a quiet start."),
        *((f"start_tap_{i}", 1, f"{i}/3. {tap}") for i in range(1, 4)),
        ("settle", 2, "Hold still, then prepare for the movement."),
        ("movement", duration - 20, middle),
        ("end_still", 6, "Finish the movement and hold still before the final cues."),
        *((f"end_tap_{i}", 1, f"{i}/3. {tap}") for i in range(1, 4)),
        ("finish", 3, "Hold still until the capture finishes."),
    ]


def transport_checks(summary):
    rows = []
    for pod in DEVICES:
        pods = summary.get("pods")
        values = pods.get(pod) if isinstance(pods, dict) else None
        if not isinstance(values, dict) or not isinstance(values.get("flags"), list):
            rows.append({"name": pod + " Bluetooth stream", "status": "review",
                         "detail": "Per-pod acquisition diagnostics are missing."})
            continue
        rate = values.get("sample_rate_hz")
        flags = [str(flag) for flag in values["flags"]]
        if not logger.number(rate) or any(values.get(k) is None for k in ("sample_count", "lost_samples", "invalid_packets_or_rows")):
            flags.append("incomplete_stream_statistics")
        status = "review" if flags else "pass"
        rate_text = f"{rate:.2f} Hz" if logger.number(rate) else "rate unavailable"
        detail = (f"{values.get('sample_count', 'unknown')} samples, {rate_text}, {values.get('lost_samples', 'unknown')} estimated lost, "
                  f"{values.get('invalid_packets_or_rows', 'unknown')} invalid. "
                  + ("Review " + ", ".join(flags) + "." if flags else "Within the acquisition targets."))
        rows.append({"name": pod + " Bluetooth stream", "status": status, "detail": detail})
    if summary.get("capture_error"):
        rows.append({"name": "Acquisition", "status": "review", "detail": summary["capture_error"]})
    return rows


def sync_plot(folder):
    trace = align.Capture(0, [], [], [])
    with (folder / "aligned.csv").open(newline="", encoding="utf-8") as source:
        for index, row in enumerate(csv.DictReader(source)):
            fields = [row[f"{role}_g{axis}"] for role in ("thigh", "shank") for axis in "xyz"]
            if any(value == "" for value in fields):
                continue
            gyro = list(map(float, fields))
            trace.sequences.append(index)
            trace.times_s.append(float(row["t_s"]))
            trace.values.append((math.hypot(*gyro[:3]), math.hypot(*gyro[3:])))
    if len(trace.values) < 2:
        return None
    top = max(1, max(max(pair) for pair in trace.values))
    end = max(0.01, trace.times_s[-1])
    svg = ['<svg xmlns="http://www.w3.org/2000/svg" width="960" height="310" viewBox="0 0 960 310">',
           '<title>Aligned rotation of two pods secured to the same object</title><rect width="100%" height="100%" fill="white"/>',
           '<g font-family="sans-serif" fill="#183047"><text x="54" y="34" font-size="21">Common-mount rotation, aligned to the shank</text>',
           '<text x="54" y="57">Gyroscope magnitude in raw counts</text>',
           '<text x="728" y="57" fill="#005b94">Thigh</text><text x="815" y="57" fill="#bc4c15">Shank</text>']
    for frac in (0, .5, 1):
        y = 245 - 165*frac
        svg.append(f'<path d="M70 {y}h820" stroke="#d6e0e6"/><text x="63" y="{y+5}" text-anchor="end">{frac*top:.0f}</text>')
        svg.append(f'<text x="{70+820*frac}" y="271" text-anchor="middle">{end*frac:.1f}</text>')
    for col, color in enumerate(("#005b94", "#bc4c15")):
        path = dual_bench.path_data(trace, col, 0, end, 0, top, 70, 80, 820, 165)
        svg.append(f'<path d="{path}" fill="none" stroke="{color}" stroke-width="1.4"/>')
    svg.append('<text x="480" y="297" text-anchor="middle">Aligned time (s)</text></g></svg>')
    align.write_atomic(folder / "sync_motion.svg", lambda f: f.write("".join(svg)))
    return "sync_motion.svg"


def sync_results(folder, transport_ok):
    quality = align.process(folder)
    sync = quality["sync"]
    residual = sync.get("max_residual_ms")
    middle = sync.get("bench", {})
    checks = [
        {"name": "Six shared tap times", "status": "pass" if residual is not None and residual <= 10 else "review",
         "detail": (f"Worst fitted residual {residual:.2f} ms. Target ≤10 ms." if residual is not None else sync.get("reason", "Could not fit both tap groups."))},
        {"name": "Independent rotation timing", "status": "pass" if middle.get("status") == "passed" else "review",
         "detail": (f"Middle-of-run shank lag {middle['shank_lag_ms']:.1f} ms. Target |lag| ≤10 ms."
                    if "shank_lag_ms" in middle else middle.get("reason", "A clean common-mount motion interval is needed."))},
    ]
    plot = sync_plot(folder) if sync.get("aligned_rows") else None
    passed = transport_ok and quality["knee_angle_usable"] and middle.get("status") == "passed"
    flags = [flag for flag in quality.get("flags", []) if flag != "simulated"]
    if flags:
        checks.append({"name": "Alignment quality", "status": "review", "detail": ", ".join(flags)})
        passed = False
    return {"status": "pass" if passed else "review", "checks": checks, "plot": plot}
