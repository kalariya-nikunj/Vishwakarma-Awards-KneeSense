"""Record the two KneeSense pods over BLE, or watch an existing capture folder."""

import argparse
import asyncio
import csv
from contextlib import ExitStack
from datetime import datetime
from html import escape
import json
import math
from pathlib import Path
import re
import sys
import time

import align
import logger


THIGH, SHANK = logger.DEVICES
CHANNELS = {THIGH: logger.MOTION_FIELDS, SHANK: logger.MOTION_FIELDS + logger.FSR_FIELDS}
SITES = ("heel", "mt1", "mt5", "toe")
FLAG_NAMES = ("LATE", "IMU_ERROR", "OVERFLOW")


class BenchCapture(logger.Capture):
    def __init__(self, files, folder, metadata, devices):
        super().__init__(files, folder, metadata, devices)
        self.latest = {}
        self.last_seen = {}
        self.subscription_start = None

    def record(self, device, sample, t_host_ns):
        previous_count = self.counters[device].samples
        super().record(device, sample, t_host_ns)
        if self.counters[device].samples > previous_count:
            self.latest[device] = sample
            self.last_seen[device] = time.monotonic()

    def report(self, *, final=False):
        now = time.monotonic()
        if not final and now - self.last_report < 1:
            return
        if self.subscription_start is None:
            self.subscription_start = self.last_report
        super().report(final=final)
        for device in logger.DEVICES:
            if device in self.latest:
                values = " ".join(f"{k}={self.latest[device][k]}" for k in CHANNELS[device])
                print(f"{device} latest: {values}", file=sys.stderr)
            if not final and now - self.last_seen.get(device, self.subscription_start) >= 5:
                raise RuntimeError(f"{device}: no valid samples for 5 s. Check power, role and notification MTU.")


def metadata(args, session_id):
    return {
        "session_id": session_id, "participant": "", "age_group": "", "age": None,
        "sex": "", "height_cm": None, "weight_kg": None, "leg": "",
        "task": "sync_bench", "trial": 1, "firmware_version": args.firmware_version,
        "sample_rate_hz": 100, "accel_range_g": 8, "gyro_range_dps": 2000,
        "fsr_resistors_ohm": dict(zip(SITES, args.fsr_ohms or [0]*4)),
        "mounting": "Off-body bench check",
        "reference": {"stopwatch_s": None, "video_file": "", "manual_count": None, "goniometer_deg": None},
        "notes": "Real-sensor dual BLE bench acquisition. Settings are nominal firmware configuration. "
                 "Zero resistor entries mean unrecorded. Raw axes use pod coordinates.",
    }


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


def recent_trace(path, channels):
    """Read complete CSV rows at the tail only. The writer may append during this read."""
    with path.open("rb") as stream:
        header = stream.readline()
        first = stream.readline()
        trace = align.Capture(0, [], [], [])
        if not first.endswith(b"\n"):
            return trace
        names = next(csv.reader([header.decode("utf-8-sig")]))
        seq_col, time_col, *fields = [names.index(key) for key in ("seq", "t_dev_us", *channels)]
        first_row = next(csv.reader([first.decode("utf-8")]))
        trace.origin_us = int(first_row[time_col])
        stop = stream.seek(0, 2)
        begin = max(len(header), stop - 256 * 1024)
        stream.seek(begin)
        if begin != len(header):
            stream.readline()
        lines = stream.read(max(0, stop - stream.tell())).split(b"\n")[:-1]
    for row in csv.reader([line.decode("utf-8") for line in lines]):
        trace.sequences.append(int(row[seq_col]))
        trace.times_s.append((int(row[time_col]) - trace.origin_us) / 1_000_000)
        trace.values.append(tuple(int(row[c]) for c in fields))
    if trace.times_s:
        cutoff = trace.times_s[-1] - 10
        start = next(i for i, t in enumerate(trace.times_s) if t >= cutoff)
        return align.Capture(trace.origin_us, trace.times_s[start:], trace.sequences[start:], trace.values[start:])
    return trace


def watch(folder):
    target = folder / "live.html"
    print(f"Open {target.resolve()} in a browser. Ctrl+C stops this viewer.")
    while True:
        status = json.loads((folder / "capture_status.json").read_text(encoding="utf-8"))["status"]
        live = status == "recording"
        traces = {d: recent_trace(folder / f"{d}_raw.csv", CHANNELS[d]) for d in logger.DEVICES}
        refresh = '<meta http-equiv="refresh" content="1">' if live else ""
        svg = plot_svg(traces, folder.name, f"{status} · most recent 10 s per pod")
        page = '<!doctype html><meta charset="utf-8"><title>KneeSense live bench</title>' + refresh + svg
        align.write_atomic(target, lambda stream: stream.write(page))
        if not live:
            return
        time.sleep(1)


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


def acquire(args):
    session_id = args.session_id or datetime.now().strftime("BENCH_dual_%Y%m%d_%H%M%S_%f")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}", session_id) or session_id.upper().startswith("SIMULATED_"):
        raise ValueError("Choose a new bench session ID with up to 96 letters, digits, underscores or hyphens.")
    devices = {THIGH: args.thigh_address, SHANK: args.shank_address}
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]/"01_hardware"/"firmware"))
    bleak, adapter = logger.load_ble("kneesense_ble_adapter", devices)
    adapter.reset()
    folder = args.data_dir / session_id
    with ExitStack() as files:
        capture = BenchCapture(files, folder, metadata(args, session_id), devices)
        capture.write_status(folder, "recording")
        print(f"Session folder: {folder.resolve()}", file=sys.stderr, flush=True)
        interrupted = False
        error = None
        try:
            asyncio.run(logger.record_ble(capture, devices, args.duration, bleak, adapter))
            error = capture.error
        except KeyboardInterrupt:
            interrupted, error = True, "interrupted by operator"
        except Exception as exc:
            error = str(exc) or type(exc).__name__
        finally:
            capture.report(final=True)
    try:
        ok = finish(folder, capture, adapter, session_id, args.duration, error)
    except Exception:
        capture.write_status(folder, "failed")
        raise
    status = "complete" if ok else ("interrupted" if interrupted else "failed" if error else "invalid")
    capture.write_status(folder, status)
    print(f"Bench {status}: {folder.resolve()}", file=sys.stderr)
    if error:
        print(error, file=sys.stderr)
    return 130 if interrupted else (0 if ok else 1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--duration", type=float, default=60, help="Seconds after subscription (default: 60).")
    parser.add_argument("--data-dir", type=Path, default=logger.DEFAULT_DATA)
    parser.add_argument("--session-id", help="New folder name (default: timestamped BENCH_dual_...).")
    parser.add_argument("--thigh-address", help="Specific BLE address or OS ID for KS-THIGH.")
    parser.add_argument("--shank-address", help="Specific BLE address or OS ID for KS-SHANK.")
    parser.add_argument("--firmware-version", default="unrecorded", help="Actual flashed firmware identifier(s).")
    parser.add_argument("--fsr-ohms", nargs=4, type=int, metavar=("HEEL", "MT1", "MT5", "TOE"), help="Actual shank pull-down resistances in ohms.")
    parser.add_argument("--watch", type=Path, metavar="SESSION", help="Refresh live.html from this capture folder without connecting to BLE.")
    args = parser.parse_args()
    if not math.isfinite(args.duration) or args.duration <= 0:
        parser.error("--duration must be positive and finite")
    if args.fsr_ohms and min(args.fsr_ohms) <= 0:
        parser.error("enter four positive resistances or omit --fsr-ohms")
    try:
        if args.watch:
            watch(args.watch)
            return 0
        return acquire(args)
    except KeyboardInterrupt:
        return 130
    except Exception as exc:
        print(f"Bench error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
