"""Acquisition quality and raw plotting from the two-pod bench receiver."""

import csv
from html import escape
import json
import math
import sys

from . import align, logger

THIGH, SHANK = logger.DEVICES


CHANNELS = {THIGH: logger.MOTION_FIELDS, SHANK: logger.MOTION_FIELDS + logger.FSR_FIELDS}


FLAG_NAMES = ("LATE", "IMU_ERROR", "OVERFLOW")


def path_data(trace, column, x_min, x_max, y_min, y_max, left, top, width, height):
    # For each horizontal pixel keep the first, minimum, maximum and last reading in time order.
    # A new path segment at a timing or sequence gap keeps missing samples visible.
    commands = []
    group = []
    cell = None
    new_segment = True

    def flush():
        nonlocal new_segment
        if not group:
            return
        low = min(group, key=lambda i: trace.values[i][column])
        high = max(group, key=lambda i: trace.values[i][column])
        for i in sorted({group[0], low, high, group[-1]}):
            x = left + width * (trace.times_s[i] - x_min) / (x_max - x_min)
            y = top + height * (y_max - trace.values[i][column]) / (y_max - y_min)
            commands.append(f"{'M' if new_segment else 'L'}{x:.1f} {y:.1f}")
            new_segment = False
        group.clear()

    for i, t in enumerate(trace.times_s):
        next_cell = int(width * (t - x_min) / (x_max - x_min))
        gap = i > 0 and (trace.sequences[i] != trace.sequences[i - 1] + 1 or t - trace.times_s[i - 1] > 0.025)
        if gap or next_cell != cell:
            flush()
            cell = next_cell
        if gap:
            new_segment = True
        group.append(i)
    flush()
    return " ".join(commands)


def plot_svg(traces, session_id, status):
    width, height = 1200, 870
    items = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img">',
        '<title>KneeSense bench signals</title><rect width="100%" height="100%" fill="white"/>',
        '<g font-family="sans-serif" fill="#183047"><text x="32" y="33" font-size="24">KneeSense bench signals</text>',
        f'<text x="32" y="57" font-size="14">{escape(session_id)} · {escape(status)}</text>',
        '<text x="32" y="79" font-size="13">Time in seconds from each pod’s first sample. The pod clocks are independent. All axes show raw counts.</text>',
    ]
    colors = ("#005b94", "#c24612", "#00724f")
    panels = []
    for pod in logger.DEVICES:
        panels.extend([(pod, "accelerometer", logger.MOTION_FIELDS[:3]), (pod, "gyroscope", logger.MOTION_FIELDS[3:])])
    panels.extend((SHANK, "insole", (site,)) for site in logger.FSR_FIELDS)
    for panel, (device, title, fields) in enumerate(panels):
        left = 87 + 590 * (panel % 2)
        top = 128 + 189 * (panel // 2)
        w, h = 476, 110
        items.append(f'<text x="{left}" y="{top-16}" font-size="16">{device} · {title}</text>')
        for n, field in enumerate(fields):
            items.append(f'<text x="{left+w-126+42*n}" y="{top-16}" font-size="13" fill="{colors[n]}">{field}</text>')
        trace = traces.get(device)
        if not trace or not trace.times_s:
            items.append(f'<text x="{left}" y="{top+48}" font-size="14">No valid samples</text>')
            continue
        columns = [CHANNELS[device].index(field) for field in fields]
        if title == "insole":
            low, high = 0, 4095
        else:
            low = min(row[c] for row in trace.values for c in columns)
            high = max(row[c] for row in trace.values for c in columns)
            if low == high:
                low, high = low - 1, high + 1
        start = trace.times_s[0]
        end = max(trace.times_s[-1], start + 0.01)
        for fraction in (0, 0.5, 1):
            y = top + h * fraction
            value = high - (high - low) * fraction
            items.append(f'<path d="M{left} {y}h{w}" stroke="#d7dfe6"/><text x="{left-6}" y="{y+4}" text-anchor="end" font-size="11">{value:g}</text>')
            x = left + w * fraction
            items.append(f'<text x="{x}" y="{top+h+18}" text-anchor="middle" font-size="11">{start+(end-start)*fraction:.2f} s</text>')
        for c, color in zip(columns, colors):
            d = path_data(trace, c, start, end, low, high, left, top, w, h)
            items.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="1.35"/>')
    return "".join([*items, "</g></svg>"])


def finish(folder, capture, adapter, session_id, duration, error):
    traces = {}
    summary = {"session_id": session_id, "requested_duration_s": duration, "capture_error": error, "pods": {}}
    for device, fields in CHANNELS.items():
        counts = capture.counters[device]
        flagged = adapter.FLAG_COUNTS.get(device, {})
        firmware_flags = {name: flagged.get(name, 0) for name in FLAG_NAMES}
        details = {"invalid_packets_or_rows": counts.invalid, "firmware_flagged_packets": firmware_flags}
        summary["pods"][device] = details
        try:
            trace = align.read_capture(folder / f"{device}_raw.csv", fields)
            details.update(align.capture_quality(trace, fields))
            traces[device] = trace
        except (OSError, IndexError, ValueError, csv.Error) as exc:
            details.update(sample_count=counts.samples, flags=["invalid_capture"], error=str(exc))
            continue
        flags = details["flags"]
        if counts.invalid:
            flags.append("invalid_input")
        flags.extend(name.lower() for name, number in firmware_flags.items() if number)
        if details["duration_s"] < max(0, duration - 0.5):
            flags.append("partial_duration")
        ranges = {}
        for name, values in zip(fields, zip(*trace.values)):
            ranges[name] = {"min": min(values), "max": max(values)}
        details["observed_ranges_counts"] = ranges
        details["unchanged_channels"] = [k for k, v in ranges.items() if v["min"] == v["max"]]

    ok = error is None and not any(pod["flags"] for pod in summary["pods"].values())
    summary["acquisition_status"] = "pass" if ok else "review"
    summary["interpretation"] = (
        "Acquisition check only. Inspect channel ranges during known rotations and each site's individual press. "
        "Unchanged channels require operator review. Pod clocks have independent origins."
    )
    (folder / "bench_summary.json").write_text(json.dumps(summary, indent=2, allow_nan=False)+"\n", encoding="utf-8")
    (folder / "raw_traces.svg").write_text(plot_svg(traces, session_id, summary["acquisition_status"]), encoding="utf-8")
    for device, pod in summary["pods"].items():
        print(f"{device}: {pod['sample_count']} rows; acquisition flags {pod['flags']}; "
              f"unchanged channels {pod.get('unchanged_channels', [])}.", file=sys.stderr)
    return ok
