#!/usr/bin/env python3
"""Guide a two-pod KneeSense bench test, record the real sensors, and explain the results."""

import argparse
import asyncio
import csv
from contextlib import ExitStack
from datetime import date, datetime
from html import escape
import json
import math
from pathlib import Path
import re
import statistics
import sys
import threading
import time
import webbrowser

import align
import bench_response
import dual_bench
import knee_angle
import logger
import walking_pass


ADC_SITES = ("heel", "mt1", "mt5", "toe")
DEVICES = logger.DEVICES
HERE = Path(__file__).resolve()
DECODER_DIR = HERE.parents[2] / "01_hardware" / "firmware"
CORE_PREREQUISITES = [
    ("Late-stance minimum knee flexion (°)", "Walking strides, synchronized and calibrated IMUs, contact/release timing, and the signed goniometer angle in the standing zero pose."),
    ("Whole-stride knee range (°)", "Walking strides, verified contact boundaries and a synchronized, calibrated knee-angle curve."),
    ("Comfortable walking speed (m/s)", "An independently timed 10 m course. A visit mean uses three comfortable passes; change requires a comparable earlier visit."),
]
PASS_LABELS = {
    "late_stance_min_knee_flexion_deg": ("Minimum knee flexion in late stance", "°"),
    "stride_knee_rom_deg": ("Whole-stride knee range", "°"),
    "walk_speed_m_s": ("Comfortable 10 m pass speed", "m/s"),
    "stride_time_s": ("Stride time", "s"), "stance_time_s": ("Stance time", "s"),
    "swing_time_s": ("Swing time", "s"), "stance_pct": ("Stance fraction", "%"),
    "cadence_steps_min": ("Cadence", "steps/min"),
}


def read_json(path):
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError(f"{path.name} must contain a JSON object.")
    return value


def write_json(path, value):
    align.write_atomic(path, lambda handle: json.dump(value, handle, indent=2, allow_nan=False))


def load_receiver():
    sys.path.insert(0, str(DECODER_DIR))
    try:
        bleak, adapter = logger.load_ble("kneesense_ble_adapter", DEVICES)
    except ModuleNotFoundError as exc:
        if exc.name == "bleak":
            raise ValueError('Bluetooth support needs Bleak. Run python -m pip install "bleak>=0.22.3" in your virtual environment.') from exc
        raise
    adapter.reset()
    return bleak, adapter


async def scan(bleak):
    discovered = await bleak.BleakScanner.discover(timeout=10, return_adv=True)
    ok = True
    for name in DEVICES:
        addresses = [pod.address for pod, adv in discovered.values() if adv.local_name == name]
        if len(addresses) == 1:
            print(f"{name}  {addresses[0]}")
        elif addresses:
            print(f"{name}  multiple devices: {', '.join(addresses)}. Select your board by address when recording.")
            ok = False
        else:
            print(f"{name}  not seen. Check power and disconnect other Bluetooth readers.")
            ok = False
    return ok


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


class GuidedCapture(dual_bench.BenchCapture):
    def start_guidance(self, phases):
        self.started_at = time.monotonic()
        loop = asyncio.get_running_loop()
        start = loop.time()
        self.change_phase(*phases[0])
        elapsed = phases[0][1]
        for phase in phases[1:]:
            self.timers.append(loop.call_at(start + elapsed, self.change_phase, *phase))
            elapsed += phase[1]

    def change_phase(self, key, duration, instruction):
        now = time.time_ns()
        if self.cues:
            self.cues[-1]["end_host_ns"] = now
        self.cues.append({"key": key, "start_host_ns": now, "end_host_ns": None,
                          "instruction": instruction, "planned_s": duration})
        print(f"\n[{time.monotonic() - self.started_at:5.1f} s] {instruction} ({duration:g} s)", flush=True)

    def finish_guidance(self):
        for timer in self.timers:
            timer.cancel()
        if self.cues:
            self.cues[-1]["end_host_ns"] = time.time_ns()

    def report(self, *, final=False):
        now = time.monotonic()
        if not final and now - self.last_report < 1:
            return
        self.last_report = now
        for stream in self.streams.values():
            stream.flush()
        message = []
        for pod in DEVICES:
            counts = self.counters[pod]
            latest = self.latest.get(pod)
            info = f"{pod[3:].lower()} {counts.samples} rows"
            if latest:
                gyro = math.hypot(*(latest["g"+axis] for axis in "xyz")) * bench_response.DPS_PER_COUNT
                info += f" ({gyro:.0f} °/s)"
            message.append(info)
            if not final and now - self.last_seen.get(pod, self.started_at) >= 5:
                raise RuntimeError(f"{pod} has sent no valid samples for 5 seconds. Check power, its v1.2 role, notifications and MTU.")
        shank = self.latest.get("KS-SHANK")
        if shank:
            message.extend(f"{site} {shank['fsr_' + site]}" for site in ADC_SITES)
        print("  ".join(message), flush=True)

    def __init__(self, files, folder, meta, devices):
        super().__init__(files, folder, meta, devices)
        self.started_at = time.monotonic()
        self.cues = []
        self.timers = []


def live_view(folder, stop, open_browser):
    """Read the growing files in another thread. Plotting cannot hold the BLE callback."""
    path = folder / "live.html"
    try:
        while not stop.is_set():
            traces = {pod: dual_bench.recent_trace(folder / f"{pod}_raw.csv", fields)
                      for pod, fields in dual_bench.CHANNELS.items()}
            svg = dual_bench.plot_svg(traces, folder.name, "Live · latest 10 s on each board")
            page = ('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
                    '<meta http-equiv="refresh" content="1"><title>KneeSense live readings</title>'
                    '<style>svg{display:block;max-width:100%;height:auto;margin:auto}</style>' + svg)
            align.write_atomic(path, lambda f: f.write(page))
            if open_browser:
                webbrowser.open(path.resolve().as_uri())
                open_browser = False
            stop.wait(1)
    except (OSError, ValueError, csv.Error) as exc:
        print(f"Live preview stopped ({exc}). The recorder continues saving raw data.", file=sys.stderr)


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


def write_report(folder, mode, outcome, summary=None):
    summary = summary or {}
    results = transport_checks(summary) if summary else []
    results += list(outcome.get("checks", []))
    if not results:
        results.append({"name": "Inputs", "status": "review", "detail": "No usable results were produced."})
    status = outcome["status"]
    if status == "pass" and summary.get("acquisition_status") != "pass":
        status = "review"
    meta = read_json(folder / "session.json")
    simulated = knee_angle.is_simulated(folder, meta, summary, {"thigh": {}, "shank": {}})
    test_firmware = re.search(r"TEST_PATTERN\s*=\s*1\b", str(meta.get("firmware_version", "")), re.I)
    if test_firmware or outcome.get("provenance") == "SIMULATED":
        simulated = True
    result = dict(outcome, session_id=meta["session_id"], mode=mode, status=status,
                  provenance="SIMULATED" if simulated else "RECORDED", checks=results)
    write_json(folder / "hardware_results.json", result)
    title = {"bench": "Sensor response", "sync": "Two-pod clock agreement", "walk": "Walking pass"}[mode]
    style = """body{font:16px/1.5 system-ui,sans-serif;color:#172d36;max-width:1000px;margin:2rem auto;padding:0 1rem}h1,h2{line-height:1.2}
    table{border-collapse:collapse;width:100%;margin:1em 0}td,th{padding:.55em .65em;text-align:left;vertical-align:top;border-bottom:1px solid #cedce0}
    img{width:100%;height:auto}a{color:#005b8a}strong{text-transform:uppercase}.pass{color:#095d45}.review,.inconclusive{color:#8a3905}small{color:#435b63}"""
    title_text = f"{title} · {status.upper()}"
    content = ['<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
               f'<title>{escape(title_text)}</title><style>{style}</style><h1>{escape(title_text)}</h1>',
               f'<p>{escape(str(meta["session_id"]))} · {result["provenance"]}</p>',
               '<table><thead><tr><th>Check</th><th>Result</th><th>Observation</th></tr></thead><tbody>']
    for row in results:
        mark = str(row["status"]).lower()
        content.append(f'<tr><td>{escape(row["name"])}</td><td><strong class="{escape(mark)}">{escape(mark)}</strong></td><td>{escape(row["detail"])}</td></tr>')
    content.append("</tbody></table>")
    if mode == "walk" and outcome.get("pass_values"):
        content.append('<h2>One walking pass</h2><table><tr><th>Measurement</th><th>Pass value</th></tr>')
        for field, (name, unit) in PASS_LABELS.items():
            value = outcome["pass_values"].get(field)
            cell = f"{value:.2f} {unit}" if value is not None else "Unavailable — see the checks above"
            content.append(f"<tr><td>{name}</td><td>{cell}</td></tr>")
        content.append("</table>")
    figure = {"bench":"bench_response.svg","sync":"sync_motion.svg","walk":"walking_variables.svg"}[mode]
    figures = [(figure, title), ("raw_traces.svg", "Raw thigh, shank and insole signals")]
    for filename, label in figures:
        if (folder/filename).is_file():
            content.append(f'<h2>{escape(label)}</h2><a href="{filename}"><img src="{filename}" alt="{escape(label)}"></a>')
    if mode != "walk":
        content.append('<h2>Walking measurements</h2><p>This off-body session evaluates hardware. The following inputs are collected in a walking trial.</p><ul>')
        content.extend(f'<li><b>{escape(name)}</b>. {escape(need)}</li>' for name, need in CORE_PREREQUISITES)
        content.append("</ul>")
    files = ["hardware_results.json", "bench_summary.json", "capture_status.json", "session.json",
             "KS-THIGH_raw.csv", "KS-SHANK_raw.csv", "cues.json", "quality.json", "aligned.csv", "knee_angle.csv", "variables.json"]
    links = [f'<a href="{f}">{f}</a>' for f in files if (folder/f).is_file()]
    content.append('<h2>Session files</h2><p>'+' · '.join(links)+'</p></html>')
    align.write_atomic(folder/"report.html", lambda f: f.write("".join(content)))
    return result


def walk_config(path):
    cfg = read_json(path)
    calibration = cfg.get("calibration_file")
    if calibration:
        cfg["calibration_file"] = str((path.parent / calibration).resolve())
    return cfg


def analyze_walk(folder, config):
    if read_json(folder/"session.json").get("task") != "walk10m":
        raise ValueError("Choose a walk10m recording. Its analysis uses walking strides and timed course crossings.")
    if (folder/"capture_status.json").is_file() and read_json(folder/"capture_status.json").get("status") == "recording":
        raise ValueError("Wait until the walking capture has finished.")
    cfg = walk_config(config)
    analysis = walking_pass.analyze(folder, cfg)
    write_json(folder / "walking_analysis_inputs.json", cfg)
    return analysis


def session_metadata(args):
    if args.mode == "walk" and args.metadata:
        meta = logger.read_metadata(args.metadata)
        if meta["task"] != "walk10m" or meta.get("leg") not in ("left", "right"):
            raise ValueError("Walk metadata needs task walk10m and the instrumented leg.")
        if args.session_id and args.session_id != meta["session_id"]:
            raise ValueError("--session-id and the supplied walk metadata disagree.")
        return meta
    name = args.session_id or f"{args.mode.upper()}_{datetime.now():%Y%m%d_%H%M%S_%f}"
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}", name) or name.upper().startswith("SIMULATED"):
        raise ValueError("Use a new recording ID of up to 96 letters, digits, underscores or hyphens.")
    meta = dual_bench.metadata(args, name)
    if args.mode == "walk":
        if not re.fullmatch(r"P[0-9]{2,}", args.participant or "") or args.leg is None:
            raise ValueError("Use --participant P01 (your code) and --leg left/right, or provide --metadata.")
        meta.update(participant=args.participant, leg=args.leg, task="walk10m", trial=args.trial,
                    mounting="Same-side thigh, shank and four-site insole",
                    notes="Comfortable walking pass. Course timing and gait window are supplied independently in analysis inputs.")
    elif args.mode == "bench":
        meta.update(mounting="Separate pods on the bench beside the unloaded insole",
                    notes="Guided individual pod rotations and four separate presses. Zero resistor entries mean unrecorded.")
    else:
        meta.update(mounting="Two pods on the same rigid mount",
                    notes="Guided shared taps and common rotation for the clock check. Zero resistor entries mean unrecorded.")
    return meta


def print_result(result, folder):
    print(f"\n{result['mode'].upper()}  {result['status'].upper()}  ·  {result['provenance']}")
    for row in result["checks"]:
        print(f"  {row['status'].upper():12} {row['name']}: {row['detail']}")
    if result.get("pass_values"):
        for field, (label, unit) in PASS_LABELS.items():
            value = result["pass_values"].get(field)
            if value is not None:
                print(f"  {label}: {value:.2f} {unit}")
    print(f"Report: {(folder/'report.html').resolve().as_uri()}")


def next_free_id(data_dir, name):
    """Suggest the next unused ID: SYNC_01 -> SYNC_02, TEST -> TEST_02."""
    match = re.fullmatch(r"(.*?)(\d+)", name)
    stem, number, width = (match[1], int(match[2]), len(match[2])) if match else (name + "_", 1, 2)
    while True:
        number += 1
        candidate = f"{stem}{number:0{width}d}"
        if not (data_dir / candidate).exists():
            return candidate


def acquire(args):
    metadata = session_metadata(args)
    folder = args.data_dir / metadata["session_id"]
    if folder.exists():
        raise ValueError(f"{metadata['session_id']} already has a recording in {folder}. "
                         f"Saved data is never overwritten. Use a new name, for example "
                         f"--session-id {next_free_id(args.data_dir, metadata['session_id'])}")
    duration = args.duration if args.mode == "walk" else (60 if args.mode == "bench" else 140)
    if not math.isfinite(duration) or duration < 25:
        raise ValueError("Use at least 25 seconds for a walking capture to allow two quiet tap groups.")
    if args.fsr_ohms and any(r <= 0 for r in args.fsr_ohms):
        raise ValueError("Enter four positive measured resistances or omit --fsr-ohms.")
    if args.mode == "walk" and args.config:
        walk_config(args.config)  # Catch a missing or unreadable input before recording.
    phases = timed_phases(args.mode, duration)
    bleak, adapter = load_receiver()
    devices = {DEVICES[0]: args.thigh_address, DEVICES[1]: args.shank_address}
    if all(devices.values()) and args.thigh_address.casefold() == args.shank_address.casefold():
        raise ValueError("Each pod must have a distinct address.")
    if args.mode == "sync":
        print("Secure both pods to the SAME rigid object. Support the USB cable. Follow the timed tap cues.")
    elif args.mode == "bench":
        print("Lay the pods and unloaded insole on the table. Follow the rotation, press and release cues.")
    else:
        print("Use untethered, secured pods for worn walking. Have an observer time the marked 10 m.")
    print("Scanning for KS-THIGH and KS-SHANK. Close other pod readers.", flush=True)
    stop_view = threading.Event()
    interrupted = False
    error = None
    with ExitStack() as files:
        capture = GuidedCapture(files, folder, metadata, devices)
        capture.write_status(folder, "recording")
        for stream in capture.streams.values():
            stream.flush()
        live = threading.Thread(target=live_view, args=(folder, stop_view, args.open), daemon=True)
        live.start()
        print(f"Live graph: {(folder/'live.html').resolve().as_uri()}", flush=True)
        try:
            asyncio.run(logger.record_ble(capture, devices, duration, bleak, adapter,
                                          on_subscribed=lambda: capture.start_guidance(phases),
                                          required_service=adapter.SERVICE_UUID))
            error = capture.error
        except KeyboardInterrupt:
            interrupted, error = True, "Stopped by operator."
        except Exception as exc:
            error = str(exc) or type(exc).__name__
        finally:
            capture.finish_guidance()
            stop_view.set()
            live.join()
            capture.report(final=True)
    write_json(folder/"cues.json", capture.cues)
    summary = {}
    try:
        transport_ok = dual_bench.finish(folder, capture, adapter, metadata["session_id"], duration, error)
        capture.write_status(folder, "complete" if transport_ok else "interrupted" if interrupted else "failed" if error else "invalid")
        summary = read_json(folder/"bench_summary.json")
        if args.mode == "bench":
            outcome = bench_response.analyze(folder, capture.cues, transport_ok)
        elif args.mode == "sync":
            outcome = sync_results(folder, transport_ok)
        elif args.config:
            outcome = analyze_walk(folder, args.config)
        else:
            quality = align.process(folder)
            sync = quality["sync"]
            if sync.get("status") == "passed":
                clock_detail = (f"Maximum cue residual {sync['max_residual_ms']:.2f} ms. "
                                f"Aligned time zero is {sync['aligned_start_since_first_shank_sample_s']:.3f} s from the first shank sample.")
            else:
                clock_detail = sync.get("reason", "The measured cue fit missed the 10 ms target.")
            outcome = {"status": "review", "checks": [
                {"name": "Walking clock alignment", "status": "pass" if sync.get("status") == "passed" else "review",
                 "detail": clock_detail},
                {"name": "Walking measurements", "status": "pending",
                 "detail": "Enter the actual walking interval, thresholds and course timing in the walk input file. Run analyze-walk on this folder."}]}
        result = write_report(folder, args.mode, outcome, summary)
    except Exception as exc:
        result = write_report(folder, args.mode, {"status":"review", "checks":[
            {"name":"Analysis", "status":"review", "detail":str(exc) or type(exc).__name__}]},
            read_json(folder/"bench_summary.json") if (folder/"bench_summary.json").exists() else {})
        current = read_json(folder/"capture_status.json")
        if current["status"] == "recording":
            capture.write_status(folder, "failed")
    align.write_atomic(folder/"live.html", lambda f: f.write('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=report.html"><a href="report.html">Open completed report</a>'))
    print_result(result, folder)
    if interrupted:
        return 130
    if args.mode == "walk" and not args.config:
        return 0 if result["checks"][-1]["status"] == "pending" and summary.get("acquisition_status") == "pass" else 1
    return 0 if result["status"] == "pass" else 1


def make_template(folder):
    folder.mkdir(parents=True, exist_ok=False)
    cfg = {"visit_id":None, "visit_date":None, "walking_interval_s":None,
           "fsr_thresholds":{site:{"on":None,"off":None} for site in ADC_SITES},
           "persistence_samples":3, "calibration_file":None, "zero_interval_aligned_s":None,
           "goniometer_same_zero_pose":False, "standing_goniometer_deg":None,
           "course":{"distance_m":10,"pace":"comfortable","timing_source":"course_stopwatch","elapsed_s":None}}
    write_json(folder/"walk.json", cfg)
    axes = {"accel_sin_axis":None, "accel_cos_axis":None, "gyro_axis":None, "accel_counts_per_g":None,
            "gyro_counts_per_dps":None, "accel_range_g":8, "gyro_range_dps":2000}
    write_json(folder/"calibration.json", {"thigh":axes, "shank":axes})
    print(f"Edit {folder/'walk.json'} with the actual trial inputs. Use the separate calibration file only after rig verification.")


def visit(args):
    rows = []
    for folder in args.sessions:
        record = read_json(folder/"variables.json")
        report = read_json(folder/"hardware_results.json")
        if report.get("mode") != "walk" or record.get("session_ids") != [report.get("session_id")]:
            raise ValueError(f"{folder}: expected the output of analyze-walk for one pass.")
        key = (record["participant"], record["leg"], record["visit_id"], record["visit_date"], record["provenance"])
        speed = [row for row in record["measurements"] if row["name"] == "walk_speed_m_s" and row["scope"] == "pass"]
        course = report.get("course") or {}
        if len(speed) != 1 or speed[0]["value"] is None or course.get("distance_m") != 10 or course.get("pace") != "comfortable":
            raise ValueError(f"{folder}: needs a valid independently timed comfortable 10 m pass.")
        row = speed[0]
        elapsed = course.get("elapsed_s")
        if (row["session_id"] != report["session_id"] or record["provenance"] != report.get("provenance")
                or row["source"] not in ("course_stopwatch", "course_video") or row["source"] != course.get("timing_source")
                or not logger.number(elapsed) or elapsed <= 0 or not logger.number(row["value"])
                or not math.isclose(10 / elapsed, row["value"], rel_tol=1e-8)):
            raise ValueError(f"{folder}: unusable walking speed.")
        rows.append((key, row))
    key, first = rows[0]
    ids = [row["session_id"] for _, row in rows]
    if len(set(ids)) != 3 or any(k != key or row["source"] != first["source"] for k, row in rows):
        raise ValueError("Supply three distinct sessions from the same participant, leg, visit, date, provenance and timing method.")
    person, leg, visit_id, day, source = key
    mean = statistics.fmean(row["value"] for _, row in rows)
    measure = dict(name="walk_speed_m_s", value=mean, unit="m/s", scope="visit", source=first["source"],
                   n_strides=0, n_passes=3, flags=[])
    change = dict(measure, name="walk_speed_change_m_s", value=None, baseline_visit_id=None, flags=["no_comparable_baseline"])
    if args.baseline:
        baseline = read_json(args.baseline/"variables.json")
        eligible = [r for r in baseline["measurements"] if r["name"] == "walk_speed_m_s" and r["scope"] == "visit"]
        if (len(eligible) != 1 or eligible[0].get("n_passes") != 3 or eligible[0]["source"] != measure["source"]
                or not logger.number(eligible[0].get("value")) or eligible[0]["value"] <= 0
                or (baseline["participant"], baseline["leg"], baseline["provenance"]) != (person, leg, source)
                or baseline["visit_id"] == visit_id or date.fromisoformat(baseline["visit_date"]) >= date.fromisoformat(day)
                or set(baseline["session_ids"]) & set(ids)):
            raise ValueError("The baseline must be a comparable earlier three-pass visit for the same person, leg, source and timing method.")
        change.update(value=mean-eligible[0]["value"], baseline_visit_id=baseline["visit_id"], flags=[])
    export = dict(schema_version="1.0", provenance=source, participant=person, leg=leg, visit_id=visit_id,
                  visit_date=day, session_ids=ids, measurements=[row for _,row in rows]+[measure,change])
    args.out.mkdir(parents=True, exist_ok=False)
    write_json(args.out/"variables.json", export)
    labels = [(r["session_id"], r["value"]) for _, r in rows] + [("Three-pass mean", mean)]
    top = max(v for _,v in labels)
    entries = ['<svg xmlns="http://www.w3.org/2000/svg" width="870" height="285" viewBox="0 0 870 285"><title>External comfortable 10 m walking speed</title><rect width="100%" height="100%" fill="white"/><g font-family="sans-serif" fill="#172d36">',
               f'<text x="24" y="34" font-size="22">Comfortable 10 m speed (m/s)</text><text x="24" y="55">{escape(visit_id)} · {source}</text>']
    for i,(label,value) in enumerate(labels):
        y = 74+40*i
        entries.append(f'<text x="24" y="{y+15}">{"Pass "+str(i+1) if i<3 else "Visit mean"}</text><rect x="145" y="{y}" width="{550*value/top:.1f}" height="18" fill="#167367"><title>{escape(label)}</title></rect><text x="720" y="{y+15}">{value:.3f} m/s</text>')
    note = f"Change from baseline: {change['value']:+.3f} m/s" if change["value"] is not None else "Change requires a comparable earlier visit."
    entries += [f'<text x="24" y="255">{escape(note)}</text></g></svg>']
    align.write_atomic(args.out/"visit_speed.svg", lambda f:f.write("".join(entries)))
    print(f"Three-pass mean: {mean:.3f} m/s. {note}\nGraph: {(args.out/'visit_speed.svg').resolve().as_uri()}")


def cli():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)
    sub.add_parser("scan", help="Find the two named pods without subscribing.")
    for name, explanation in [("bench","Guided 60 s rotation and press test."),("sync","Guided 140 s rigid-mount timing test."),
                              ("walk","Record a comfortable walking pass with independent clock cues.")]:
        p = sub.add_parser(name,help=explanation)
        p.add_argument("--session-id", help="New folder name. Default is a timestamped ID.")
        p.add_argument("--data-dir", type=Path, default=Path.cwd()/"data", help="Parent for new sessions (default: ./data).")
        p.add_argument("--open", action="store_true", help="Open the live graph. The same tab displays the final report.")
        p.add_argument("--thigh-address")
        p.add_argument("--shank-address")
        p.add_argument("--firmware-version",default="v1.2", help="Record the identifier actually flashed.")
        p.add_argument("--fsr-ohms",type=int,nargs=4,metavar=("HEEL","MT1","MT5","TOE"))
        if name == "walk":
            p.add_argument("--participant")
            p.add_argument("--leg",choices=("left","right"))
            p.add_argument("--trial",type=int,default=1)
            p.add_argument("--duration",type=float,default=50)
            p.add_argument("--metadata",type=Path,help="Alternatively use project session metadata for this 10 m pass.")
            p.add_argument("--config",type=Path,help="Optional completed analysis inputs. These may also be supplied after the pass.")
    p=sub.add_parser("walk-template",help="Write an editable walking input form and empty calibration fields.")
    p.add_argument("folder",type=Path)
    p=sub.add_parser("analyze-walk",help="Analyze saved walking data with measured references.")
    p.add_argument("session",type=Path)
    p.add_argument("--config",type=Path,required=True)
    p=sub.add_parser("visit-speed",help="Compute visit speed from three independently timed walking passes.")
    p.add_argument("sessions",type=Path,nargs=3)
    p.add_argument("--out",type=Path,required=True,help="New visit output directory.")
    p.add_argument("--baseline",type=Path,help="Comparable earlier visit-speed folder with the same course and instructions.")
    return parser


def main(argv=None):
    args = cli().parse_args((sys.argv[1:] if argv is None else argv) or ["bench"])
    try:
        if args.mode == "scan":
            bleak, _ = load_receiver()
            try:
                return 0 if asyncio.run(scan(bleak)) else 1
            except Exception as exc:
                print(f"Bluetooth scan failed: {exc}. Check that the laptop Bluetooth adapter is powered.", file=sys.stderr)
                return 1
        elif args.mode == "walk-template":
            make_template(args.folder)
        elif args.mode == "visit-speed":
            visit(args)
        elif args.mode == "analyze-walk":
            outcome = analyze_walk(args.session, args.config)
            summary_file = args.session/"bench_summary.json"
            result = write_report(args.session, "walk", outcome, read_json(summary_file) if summary_file.exists() else {})
            print_result(result, args.session)
            return 0 if result["status"] == "pass" else 1
        else:
            if args.mode == "walk" and args.trial < 1:
                raise ValueError("--trial must be positive.")
            return acquire(args)
    except KeyboardInterrupt:
        return 130
    except (OSError, ValueError, KeyError, RuntimeError) as exc:
        print(f"Hardware check: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
