"""Analyze one marked 10 m pass from a walk10m session and reviewed operator inputs."""

from bisect import bisect_left, bisect_right
import csv
from datetime import date
from html import escape
import json
import math
from pathlib import Path
import re
from statistics import fmean

from . import align
from . import knee_angle


SITES = ("heel", "mt1", "mt5", "toe")
THIGH, SHANK = align.DEVICES
SPEED = "walk_speed_m_s"
ROM = "stride_knee_rom_deg"
MINIMUM = "late_stance_min_knee_flexion_deg"
TIMINGS = ("stride_time_s", "stance_time_s", "swing_time_s", "stance_pct")
EVENTS = ("initial_contact_s", "foot_off_s", "next_initial_contact_s")
CADENCE = "cadence_steps_min"
BAD_INPUT = (ValueError, OSError, csv.Error, TypeError, KeyError)


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def bounds(value, label):
    if not isinstance(value, (list, tuple)) or len(value) != 2 or not all(map(finite, value)):
        raise ValueError(f"Supply {label} as [start_s, end_s] in seconds.")
    if not 0 <= value[0] < value[1]:
        raise ValueError(f"{label} needs 0 <= start_s < end_s.")
    return tuple(value)


def unique_reference(primary, extra, name):
    values = [v for v in (primary, extra) if v is not None]
    if not values or not all(map(finite, values)):
        raise ValueError(f"Supply a measured finite {name}.")
    if len(values) == 2 and not math.isclose(*values, rel_tol=0, abs_tol=1e-9):
        raise ValueError(f"Session and config {name} disagree. Reconcile the two records.")
    return values[0]


def course_reference(course, reference):
    if course.get("distance_m") != 10 or course.get("pace") != "comfortable":
        raise ValueError("Confirm the marked 10 m course and comfortable pace in course.distance_m and course.pace.")
    source = course.get("timing_source")
    if source == "course_stopwatch":
        elapsed = unique_reference(reference.get("stopwatch_s"), course.get("elapsed_s"), "10 m torso-crossing duration (s)")
    elif source == "course_video":
        first, last = bounds(course.get("crossings_video_s"), "course.crossings_video_s for the two torso crossings")
        elapsed = unique_reference(last - first, course.get("elapsed_s"), "video crossing duration (s)")
    else:
        raise ValueError("Set course.timing_source to course_stopwatch or course_video.")
    if elapsed <= 0:
        raise ValueError("Crossing duration must be positive.")
    if not math.isfinite(10 / elapsed):
        raise ValueError("Crossing duration is outside the representable speed range.")
    return elapsed


def capture_for(folder, session_id, device, status, summary):
    if status.get("status") not in ("complete", "invalid", "failed", "interrupted"):
        raise ValueError("Supply the completed acquisition's capture_status.json before using sensor data.")
    if summary.get("session_id") != session_id:
        raise ValueError("Supply the matching bench_summary.json with per-pod transport and firmware diagnostics.")
    if status["status"] == "failed":
        error = str(summary.get("capture_error") or "")
        other = THIGH if device == SHANK else SHANK
        if device in error or other not in error:
            raise ValueError(f"Acquisition failed for {device} or both pods: {error or 'unknown capture error'}.")
    pod_records = summary.get("pods")
    counters = status.get("pods")
    if not isinstance(pod_records, dict) or not isinstance(counters, dict):
        raise ValueError("Capture and transport reports need per-pod diagnostics.")
    pod = pod_records.get(device)
    counter = counters.get(device)
    if not isinstance(pod, dict) or not isinstance(counter, dict):
        raise ValueError(f"No usable transport diagnostics for {device}.")
    flags = pod.get("firmware_flagged_packets")
    if not isinstance(flags, dict) or any(type(flags.get(k)) != int or flags[k] < 0 for k in ("LATE", "IMU_ERROR", "OVERFLOW")):
        raise ValueError(f"Missing firmware flag counts for {device}.")
    for field in ("invalid", "non_increasing_sequences"):
        if counter.get(field) != 0:
            raise ValueError(f"Review {device} capture counter {field}.")
    if pod.get("invalid_packets_or_rows") != 0 or flags["OVERFLOW"]:
        raise ValueError(f"Invalid rows or buffer overflow on {device}. Repeat this pass.")
    fields = align.IMU_CHANNELS + (align.FSR_CHANNELS if device == SHANK else ())
    trace = align.read_capture(folder / f"{device}_raw.csv", fields)
    qc = align.capture_quality(trace, fields)
    if len(trace.times_s) < 2 or pod.get("sample_count") != len(trace.values) or counter.get("samples") != len(trace.values):
        raise ValueError(f"{device} CSV length disagrees with capture diagnostics or has too few samples.")
    fatal = [f for f in qc["flags"] if f != "sensor_saturation"]
    if fatal:
        raise ValueError(f"{device} quality flags: {', '.join(fatal)}.")
    if any(any(not -32768 <= v <= 32767 for v in row[:6]) for row in trace.values):
        raise ValueError(f"Out-of-range motion count in {device}.")
    return trace, flags


def sustained(values, on, off, n):
    """Hysteresis plus persistence; put a confirmed transition at its first observed sample."""
    states = []
    state = candidate = None
    count = 0
    for value in values:
        states.append(state)
        proposed = True if value >= on else False if value <= off else state
        if proposed is None or proposed == state:
            count, candidate = 0, None
            continue
        if proposed != candidate:
            count, candidate = 0, proposed
        count += 1
        if count >= n:
            state = proposed
            states[-n:] = [state] * n
            count, candidate = 0, None
    return states


def detect_strides(trace, config):
    start, end = bounds(config.get("walking_interval_s"), "walking_interval_s on the shank clock")
    if start < trace.times_s[0] or end > trace.times_s[-1] + 1e-6:
        raise ValueError("The reviewed walking interval extends beyond the recorded shank samples.")
    limits = config.get("fsr_thresholds", {})
    thresholds = []
    for site in SITES:
        entry = limits.get(site, {}) if isinstance(limits, dict) else {}
        if not isinstance(entry, dict):
            raise ValueError(f"Supply numeric on and off thresholds for {site}.")
        on, off = entry.get("on"), entry.get("off")
        if not finite(on) or not finite(off) or not 0 <= off < on <= 4095:
            raise ValueError(f"Supply measured fsr_thresholds.{site}.on and .off with 0 <= off < on <= 4095.")
        thresholds.append((on, off))
    n = config.get("persistence_samples", 3)
    if type(n) is not int or n < 1:
        raise ValueError("persistence_samples must be a positive integer.")
    # Each run has unbroken board timing, complete sequences and no clipped FSR.
    runs = []
    current = []
    first, stop = bisect_left(trace.times_s, start), bisect_right(trace.times_s, end)
    for i in range(first, stop):
        gap = i > first and (trace.sequences[i] != trace.sequences[i-1] + 1 or trace.times_s[i] - trace.times_s[i-1] > 0.015001)
        clipped = 4095 in trace.values[i][6:]
        if gap or clipped:
            if current:
                runs.append(current)
            current = []
        if not clipped:
            current.append(i)
    if current:
        runs.append(current)
    strides = []
    for run in runs:
        sites = [sustained((trace.values[i][6+j] for i in run), on, off, n)
                 for j, (on, off) in enumerate(thresholds)]
        previous = None
        ic = fo = None
        for i, cells in zip(run, zip(*sites)):
            state = True if any(c is True for c in cells) else False if all(c is False for c in cells) else None
            t = trace.times_s[i]
            if state is None:
                ic = fo = None
            elif state and previous is False:
                if ic is not None and fo is not None and ic < fo < t:
                    strides.append((ic, fo, t))
                ic, fo = t, None
            elif not state and previous is True:
                fo = t
            previous = state
    return strides


def unwrap_angles(values, anchor):
    """Continue the signed standing-relative angle through ±180° from the standing zero."""
    out = list(values)
    for i in range(anchor + 1, len(values)):
        out[i] = out[i-1] + knee_angle.wrapped(values[i] - values[i-1])
    for i in range(anchor - 1, -1, -1):
        out[i] = out[i+1] + knee_angle.wrapped(values[i] - values[i+1])
    return out


def angle_inputs(folder, session, config, simulated, traces, packet_flags):
    if any(packet_flags[p]["IMU_ERROR"] for p in (THIGH, SHANK)):
        raise ValueError("A pod reported IMU_ERROR. Repeated motion readings cannot support a knee angle.")
    path_value = config.get("calibration_file")
    if not isinstance(path_value, (str, Path)) or not str(path_value).strip():
        raise ValueError("Supply calibration_file with the measured signed axes and sensitivities of both mounted pods.")
    calibration = folder / path_value
    zero = bounds(config.get("zero_interval_aligned_s"), "zero_interval_aligned_s in aligned time")
    settings = knee_angle.read_json(calibration)
    if any(not isinstance(settings.get(p), dict) for p in knee_angle.PODS):
        raise ValueError("Calibration file needs measured thigh and shank settings.")
    if not simulated and knee_angle.is_simulated(folder, session, {}, settings):
        raise ValueError("Simulated calibration cannot calibrate a recorded pass.")
    qc = align.process(folder)
    if not qc["knee_angle_usable"]:
        raise ValueError(f"Pod sync/gap quality prevents knee analysis: {qc['sync'].get('reason', qc['sync']['status'])}.")
    knee_angle.process_session(folder, calibration, zero, 0.49, None)
    sync = qc["sync"]
    start_shank = sync["aligned_start_since_first_shank_sample_s"]
    rows = list(knee_angle.read_csv(folder / "knee_angle.csv", ("t_s", "knee_angle_deg")))
    times = [r[0] + start_shank for r in rows]
    anchor = min(range(len(times)), key=lambda i: abs(times[i] - start_shank - zero[0]))
    angles = unwrap_angles([r[1] for r in rows], anchor)
    slope = sync["slope"]
    cues = sync["stomp_times_since_first_sample_s"]
    offset = fmean(cues[SHANK]) - slope * fmean(cues[THIGH])
    # The aligner may fill a single missing sample. Mask every original IMU gap and
    # rail hit so extrema never use an interpolated or clipped swing excursion.
    invalid_intervals = []
    for pod, trace in traces.items():
        pod_times = trace.times_s if pod == SHANK else [offset + slope * t for t in trace.times_s]
        for i, row in enumerate(trace.values):
            if any(v in (-32768, 32767) for v in row[:6]):
                invalid_intervals.append((pod_times[max(0, i-1)], pod_times[min(i+1, len(pod_times)-1)]))
            if i and (trace.sequences[i] != trace.sequences[i-1] + 1 or trace.times_s[i] - trace.times_s[i-1] > 0.015001):
                invalid_intervals.append((pod_times[i-1], pod_times[i]))
    if any(a <= start_shank + zero[1] and b >= start_shank + zero[0] for a, b in invalid_intervals):
        raise ValueError("The standing-zero interval contains a gap or clipped motion sample. Select a usable quiet interval.")
    return times, angles, invalid_intervals


def angle_window(times, angles, start, end):
    """Include both phase boundaries using linear interpolation on the verified common grid."""
    def at(t):
        i = bisect_left(times, t)
        if i < len(times) and math.isclose(times[i], t, rel_tol=0, abs_tol=1e-8):
            return angles[i]
        if i == 0 or i == len(times):
            raise ValueError("Angle window extends beyond aligned data.")
        alpha = (t - times[i-1]) / (times[i] - times[i-1])
        return angles[i-1] + alpha * (angles[i] - angles[i-1])
    left, right = bisect_right(times, start), bisect_left(times, end)
    return [(start, at(start)), *zip(times[left:right], angles[left:right]), (end, at(end))]


def plot(folder, session_id, provenance, summaries, strides, curves, minima, calibrated):
    items = ['<svg xmlns="http://www.w3.org/2000/svg" width="1060" height="740" viewBox="0 0 1060 740" role="img">',
             '<title>Walking measurements for one pass</title><rect width="100%" height="100%" fill="white"/>',
             '<g font-family="sans-serif" fill="#16324b">']
    def label(x, y, body, size=15):
        items.append(f'<text x="{x}" y="{y}" font-size="{size}">{escape(str(body))}</text>')
    def fmt(value, unit):
        return f"{value:.2f} {unit}" if value is not None else "unavailable"
    label(30, 37, "Walking measurements · single 10 m pass", 26)
    label(30, 63, f"{session_id} · {provenance} · {len(strides)} complete usable shank strides")
    label(30, 92, "Comfortable speed  " + fmt(summaries[SPEED], "m/s") +
          "     |     Cadence  " + fmt(summaries[CADENCE], "steps/min"))
    label(30, 118, "Mean whole-stride knee range  " + fmt(summaries[ROM], "°") +
          "     |     Mean minimum flexion in late stance  " + fmt(summaries[MINIMUM], "°"))

    def chart(y, title, segments, x_label, y_unit, markers=(), percent=False):
        label(30, y, title, 17)
        coords = [p for series in segments for p in series]
        if not coords:
            label(82, y+59, "Unavailable for this pass. See the analysis checks and variable flags.")
            return
        xmin, xmax = min(p[0] for p in coords), max(p[0] for p in coords)
        ymin, ymax = min(p[1] for p in coords), max(p[1] for p in coords)
        if xmin == xmax:
            xmin, xmax = xmin - 0.5, xmax + 0.5
        if percent:
            ymin, ymax = 0, 100
        elif ymax - ymin < 0.2:
            ymin, ymax = ymin - 1, ymax + 1
        def position(point):
            return 93+890*(point[0]-xmin)/(xmax-xmin), y+111-83*(point[1]-ymin)/(ymax-ymin)
        for fraction in (0, 0.5, 1):
            gy = y+111-83*fraction
            items.append(f'<path d="M93 {gy}h890" stroke="#d8e2e9"/>')
            label(14, gy+4, f"{ymin+(ymax-ymin)*fraction:.1f} {y_unit}", 12)
            label(78 + 890*fraction, y+130, f"{xmin+(xmax-xmin)*fraction:.2f}", 12)
        label(460, y+148, x_label, 12)
        for series in segments:
            xy = [position(p) for p in series]
            pts = " ".join(f"{x:.1f},{cy:.1f}" for x,cy in xy)
            items.append(f'<polyline points="{pts}" fill="none" stroke="#005f8b" stroke-width="1.8"/>')
            if len(xy) <= 30:
                for x,cy in xy:
                    items.append(f'<circle cx="{x:.1f}" cy="{cy:.1f}" r="3" fill="#005f8b"/>')
        for p in markers:
            x,cy = position(p)
            items.append(f'<circle cx="{x:.1f}" cy="{cy:.1f}" r="4" fill="#ba4913"/>')
    chart(168, "Knee flexion during usable strides · " + ("anatomical, orange = late-stance minimum" if calibrated else "standing-relative"),
          curves, "shank elapsed seconds", "°", minima)
    chart(336, "Whole-stride knee range by stride", [[(s["index"], s[ROM]) for s in strides if s.get(ROM) is not None]],
          "stride index", "°")
    chart(504, "Time on the ground by stride", [[(s["index"], s["stance_pct"]) for s in strides]], "stride index", "%", percent=True)
    label(30, 695, "Speed uses independent torso crossings. The three-pass visit mean and change from baseline require other passes or visits.", 13)
    items.append("</g></svg>")
    align.write_atomic(folder / "walking_variables.svg", lambda out: out.write("".join(items)))


def analyze(folder, config):
    """Generate per-pass variables.json and walking_variables.svg; return evidence and missing-input checks."""
    folder = Path(folder)
    checks = []
    def check(name, ok, detail):
        checks.append({"name": name, "status": "pass" if ok else "review", "detail": detail})
    def optional_file(name):
        try:
            return knee_angle.read_json(folder / name)
        except BAD_INPUT:
            return {}

    session = optional_file("session.json")
    if not isinstance(config, dict):
        config = {}
    # These files are regenerated from this pass; a failed retry must not expose prior estimates.
    # A rig or bench folder can have an independent knee-angle file that belongs to another task.
    previous_plot = folder / "walking_variables.svg"
    walking = session.get("task") == "walk10m"
    if walking or previous_plot.exists():
        for derived in ("variables.json", "walking_variables.svg"):
            (folder / derived).unlink(missing_ok=True)
    if walking:
        (folder / "knee_angle.csv").unlink(missing_ok=True)
    sid, participant, leg = (session.get(k) for k in ("session_id", "participant", "leg"))
    visit_id, visit_date = config.get("visit_id"), config.get("visit_date")
    try:
        if session.get("task") != "walk10m":
            raise ValueError("Use a walk10m session. Bench, rig and standing captures are ineligible.")
        if not isinstance(sid, str) or not sid.strip() or not re.fullmatch(r"P[0-9]{2,}", participant or "") or leg not in ("left", "right"):
            raise ValueError("Walking session needs a session_id, coded P## participant and left/right instrumented leg.")
        if not isinstance(visit_id, str) or not visit_id.strip():
            raise ValueError("Supply the actual visit_id.")
        if not isinstance(visit_date, str) or not re.fullmatch("[0-9]{4}-[0-9]{2}-[0-9]{2}", visit_date):
            raise ValueError("Supply the visit_date in YYYY-MM-DD format.")
        date.fromisoformat(visit_date)
    except (ValueError, TypeError) as exc:
        check("Walking session identity", False, str(exc))
        return {"status": "review", "checks": checks, "artifacts": []}

    check("Walking session identity", True, f"{sid}, {participant}, {leg} leg, visit {visit_id} on {visit_date}.")
    status = optional_file("capture_status.json")
    summary = optional_file("bench_summary.json")
    simulated = knee_angle.is_simulated(folder, session, summary, {"thigh": {}, "shank": {}})
    pattern = re.search(r"TEST_PATTERN\s*=\s*1\b", str(session.get("firmware_version", "")), re.I) is not None
    provenance = "SIMULATED" if simulated or pattern else "RECORDED"
    rows, pass_values = [], {}
    def add(name, value, units, source, n, flags=(), stride=None):
        row = {"name": name, "value": value, "unit": units, "source": source, "n_strides": n,
               "flags": list(flags), "scope": "pass" if stride is None else "stride", "session_id": sid}
        if stride is None:
            pass_values[name] = value
        else:
            row["stride_index"] = stride
        rows.append(row)

    reference = session.get("reference")
    if not isinstance(reference, dict):
        reference = {}
    course = config.get("course") or {}
    if not isinstance(course, dict):
        course = {}
    source = course.get("timing_source")
    speed_source = source if source in ("course_video", "course_stopwatch") else "course_stopwatch"
    elapsed = None
    try:
        elapsed = course_reference(course, reference)
        add(SPEED, 10/elapsed, "m/s", speed_source, 0)
        check("10 m pass speed", True, f"{10/elapsed:.3f} m/s from independently timed {elapsed:g} s.")
    except BAD_INPUT as exc:
        add(SPEED, None, "m/s", speed_source, 0, ["missing_or_conflicting_course_reference"])
        check("10 m pass speed", False, str(exc))

    traces, packet_flags = {}, {}
    for pod in (SHANK, THIGH):
        try:
            if pattern:
                raise ValueError("Real walking needs real-sensor firmware. This capture reports TEST_PATTERN=1.")
            traces[pod], packet_flags[pod] = capture_for(folder, sid, pod, status, summary)
            check(f"{pod} transport", True, f"{len(traces[pod].values)} raw rows checked against device diagnostics.")
        except BAD_INPUT as exc:
            check(f"{pod} transport", False, str(exc))

    events = []
    timing_flag = "unusable_shank_transport"
    if SHANK in traces:
        try:
            events = detect_strides(traces[SHANK], config)
            if not events:
                raise ValueError("No complete IC → release → next IC in verified data. Inspect the interval, thresholds, gaps and clipping.")
            check("Insole events", True, f"{len(events)} complete strides inside the reviewed walking interval.")
        except BAD_INPUT as exc:
            timing_flag = "no_usable_strides_or_thresholds"
            check("Insole events", False, str(exc))
    else:
        check("Insole events", False, "Shank transport needs review before deriving foot timing.")

    angle_data = None
    if len(traces) == 2:
        try:
            angle_data = angle_inputs(folder, session, config, simulated, traces, packet_flags)
            check("Synchronized knee angle", True, "Recomputed aligned angles from both pods and the supplied standing-zero calibration.")
        except BAD_INPUT as exc:
            (folder / "knee_angle.csv").unlink(missing_ok=True)
            check("Synchronized knee angle", False, str(exc))
    else:
        check("Synchronized knee angle", False, "Both pods need usable raw motion data and verified synchronization.")
    standing = None
    try:
        if config.get("goniometer_same_zero_pose") is not True:
            raise ValueError("Confirm goniometer_same_zero_pose only for a signed reading in the actual zero pose.")
        standing = unique_reference(reference.get("goniometer_deg"), config.get("standing_goniometer_deg"), "signed standing knee angle (degrees)")
        if abs(standing) > 180:
            raise ValueError("Standing flexion must be a signed angle in degrees between -180 and 180.")
        check("Anatomical reference", True, f"Same-pose signed standing goniometer reference: {standing:g}°.")
    except BAD_INPUT as exc:
        standing = None
        check("Anatomical reference", False, str(exc))

    curves, minimum_points, stride_data = [], [], []
    for index, (ic, fo, next_ic) in enumerate(events, 1):
        stride_time = next_ic - ic
        stance = fo - ic
        values = dict(zip(TIMINGS, (stride_time, stance, next_ic - fo, 100*stance/stride_time)))
        for name, val in zip(EVENTS, (ic, fo, next_ic)):
            add(name, val, "s", "shank_insole", 1, stride=index)
        for name, val in values.items():
            add(name, val, "%" if name == "stance_pct" else "s", "shank_insole", 1, stride=index)
        angular_flags = ["unavailable_synchronized_calibrated_angle"]
        min_flags = []
        values.update({ROM: None, MINIMUM: None, "index": index})
        if angle_data is not None:
            times, angles, bad = angle_data
            if ic < times[0] or next_ic > times[-1] or any(a <= next_ic and b >= ic for a,b in bad):
                angular_flags = ["stride_has_motion_gap_clip_or_incomplete_angle_coverage"]
            else:
                points = angle_window(times, angles, ic, next_ic)
                vals = [deg for t,deg in points]
                values[ROM] = max(vals)-min(vals)
                curves.append([(t, deg+(standing or 0)) for t,deg in points])
                angular_flags = []
                if standing is not None:
                    late = angle_window(times, angles, ic+0.5*stance, ic+0.85*stance)
                    t, deg = min(late, key=lambda p:p[1])
                    values[MINIMUM] = deg+standing
                    minimum_points.append((t, deg+standing))
                    if math.isclose(deg, late[0][1]) or math.isclose(deg, late[-1][1]):
                        min_flags = ["minimum_at_window_boundary"]
        if standing is None:
            min_flags = ["missing_same_pose_goniometer"]
        add(ROM, values[ROM], "deg", "paired_imus_insole", int(values[ROM] is not None), angular_flags, index)
        add(MINIMUM, values[MINIMUM], "deg", "paired_imus_insole", int(values[MINIMUM] is not None), angular_flags+min_flags, index)
        stride_data.append(values)
    for name in (*TIMINGS, ROM, MINIMUM):
        vals = [s[name] for s in stride_data if s[name] is not None]
        knee = name in (ROM, MINIMUM)
        reasons = []
        if not events:
            reasons.append(timing_flag)
        if knee and not vals:
            if angle_data is None:
                reasons.append("unavailable_synchronized_calibrated_angle")
            elif events and not curves:
                reasons.append("no_stride_with_valid_angle_coverage")
            if name == MINIMUM and standing is None:
                reasons.append("missing_same_pose_goniometer")
        if vals and len(vals) < len(events):
            reasons.append("some_strides_excluded")
        if name == MINIMUM and any("minimum_at_window_boundary" in r["flags"] for r in rows if r["name"] == MINIMUM):
            reasons.append("minimum_at_window_boundary")
        add(name, fmean(vals) if vals else None, "deg" if knee else "%" if name == "stance_pct" else "s",
            "paired_imus_insole" if knee else "shank_insole", len(vals), reasons)
    cadence = 120/pass_values["stride_time_s"] if events else None
    add(CADENCE, cadence, "steps/min", "shank_insole", len(events), [] if events else [timing_flag])
    check("Usable per-pass core values", all(pass_values[k] is not None for k in (SPEED, ROM, MINIMUM)),
          f"{len(events)} complete strides, {len(curves)} usable knee ranges, {len(minimum_points)} anatomical minima. "
          "One pass provides no visit mean or longitudinal change.")
    variables = {"schema_version":"1.0","provenance":provenance,"participant":participant,"leg":leg,
                 "visit_id":visit_id,"visit_date":visit_date,"session_ids":[sid],"measurements":rows}
    align.write_atomic(folder/"variables.json", lambda out: out.write(json.dumps(variables, indent=2, allow_nan=False)+"\n"))
    plot(folder, sid, provenance, pass_values, stride_data, curves, minimum_points, standing is not None)
    result = "pass" if all(check["status"] == "pass" for check in checks) else "review"
    artifacts = ["variables.json", "walking_variables.svg"]
    if angle_data is not None:
        artifacts.append("knee_angle.csv")
    return {"status": result, "checks": checks, "artifacts": artifacts,
            "session_id": sid, "provenance": provenance, "n_strides": len(events), "pass_values": pass_values,
            "course": {"distance_m": course.get("distance_m"), "pace": course.get("pace"),
                       "timing_source": source, "elapsed_s": elapsed}}
