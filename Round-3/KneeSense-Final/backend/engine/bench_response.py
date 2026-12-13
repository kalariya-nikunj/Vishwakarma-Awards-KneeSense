"""Check the off-body operator cues against the two recorded KneeSense pod streams."""

import csv
from dataclasses import dataclass
from html import escape
import math
from pathlib import Path
from statistics import median

from . import align
from . import logger


PHASES = (
    ("rest", 6, "Leave both pods still on the bench and all four insole sites unloaded."),
    ("thigh", 8, "Pick up only the THIGH pod. Tilt it at least 45 degrees and rotate it back and forth; pause briefly at each end. Keep the shank still."),
    ("quiet1", 4, "Put the thigh pod down. Keep both pods still and the insole unloaded."),
    ("shank", 8, "Pick up only the SHANK pod. Tilt it at least 45 degrees and rotate it back and forth; pause briefly at each end. Keep the thigh still."),
    ("quiet2", 4, "Put the shank pod down. Leave both pods still and all four insole sites unloaded."),
    ("heel", 4, "Press and hold only the centre of the heel sensor."),
    ("release_heel", 3, "Release the heel completely. Keep every site unloaded."),
    ("mt1", 4, "Press and hold only MT1, the ball of the foot behind the big toe."),
    ("release_mt1", 3, "Release MT1 completely. Keep every site unloaded."),
    ("mt5", 4, "Press and hold only MT5, the ball of the foot behind the little toe."),
    ("release_mt5", 3, "Release MT5 completely. Keep every site unloaded."),
    ("toe", 4, "Press and hold only the big-toe pad."),
    ("release_toe", 5, "Release the big toe completely. Leave all four sites unloaded."),
)

THIGH, SHANK = logger.DEVICES
SITES = ("heel", "mt1", "mt5", "toe")
# Nominal v1.2 firmware settings: ±8 g and ±2000 degrees/s.
G_PER_COUNT = 0.000244
DPS_PER_COUNT = 0.070
NS = 1_000_000_000
GUARD_S = 0.45  # Allow for operator reaction and batched notification arrival.


@dataclass
class Sample:
    seq: int
    dev_us: int
    host_ns: int
    accel: tuple
    gyro: tuple
    fsr: tuple


def read_rows(path, device):
    channels = logger.MOTION_FIELDS + (logger.FSR_FIELDS if device == SHANK else ())
    required = ("seq", "t_dev_us", "t_host_ns", *channels)
    rows = []
    with path.open(encoding="utf-8-sig", newline="") as file:
        reader = csv.DictReader(file, strict=True)
        names = reader.fieldnames or []
        if len(set(names)) != len(names) or set(required) - set(names):
            raise ValueError("missing or duplicate raw CSV columns")
        for record in reader:
            try:
                seq, dev, host, *values = (int(record[k]) for k in required)
                if not all(0 <= value < 2**64 for value in (seq, dev, host)) or None in record:
                    raise ValueError("invalid row fields")
                if rows and (seq <= rows[-1].seq or dev <= rows[-1].dev_us or host < rows[-1].host_ns):
                    raise ValueError("non-monotonic sample, device or host time")
                if any(not -32768 <= v <= 32767 for v in values[:6]) or any(not 0 <= v <= 4095 for v in values[6:]):
                    raise ValueError("sensor value outside the ADC or IMU range")
                if device == THIGH and any(record.get(k) for k in logger.FSR_FIELDS):
                    raise ValueError("unexpected FSR samples on the thigh")
            except (TypeError, ValueError) as exc:
                raise ValueError(f"raw CSV line {reader.line_num}: {exc}") from exc
            rows.append(Sample(seq, dev, host, tuple(values[:3]), tuple(values[3:6]), tuple(values[6:])))
    return rows


def phase_bounds(cues):
    """Only valid, nonoverlapping cues in protocol order may label observations."""
    keys = [key for key, _, _ in PHASES]
    bounds = {}
    previous_index, previous_end = -1, -1
    for cue in cues:
        if not isinstance(cue, dict) or cue.get("key") not in keys:
            raise ValueError("unknown or malformed operator cue")
        key = cue["key"]
        start, end = cue.get("start_host_ns"), cue.get("end_host_ns")
        if type(start) is not int or type(end) is not int or not 0 <= start < end < 2**64:
            raise ValueError(f"{key} needs actual start and end host timestamps")
        index = keys.index(key)
        if index <= previous_index or start < previous_end:
            raise ValueError(f"{key} duplicates, overlaps or precedes an earlier cue")
        bounds[key] = (start, end)
        previous_index, previous_end = index, end
    return bounds


def phase_window(rows, bounds, nominal_s):
    if not bounds:
        return [], {"usable": False, "samples": 0, "reason": "cue missing"}
    start, end = bounds
    actual_s = (end - start) / NS
    lo, hi = start + round(GUARD_S * NS), end - round(GUARD_S * NS)
    selected = [s for s in rows if lo <= s.host_ns < hi]
    count = len(selected)
    span = (selected[-1].dev_us - selected[0].dev_us) / 1e6 if count >= 2 else 0
    rate = (selected[-1].seq - selected[0].seq) / span if span else None
    arrival_gap = max(((b.host_ns - a.host_ns) / NS for a, b in zip(selected, selected[1:])), default=0)
    # Use receipt time only to assign slow operator cues. Use the board clock for rate and span.
    enough = actual_s >= nominal_s - 0.35 and actual_s <= nominal_s + 1.0
    inner_s = (hi - lo) / NS
    usable = (enough and count >= 0.8 * 100 * inner_s and 0.8 * inner_s <= span <= inner_s + 0.5
              and count >= 2 and arrival_gap <= 0.5
              and selected[0].host_ns - lo <= 0.4 * NS and hi - selected[-1].host_ns <= 0.4 * NS)
    return selected, {"usable": usable, "samples": count, "device_span_s": round(span, 3),
                      "longest_host_arrival_gap_s": round(arrival_gap, 3),
                      "device_rate_hz": round(rate, 2) if rate is not None else None, "cue_s": round(actual_s, 3)}


def percentile(values, fraction):
    ordered = sorted(values)
    return ordered[round((len(ordered) - 1) * fraction)]


def component_median(vectors):
    return tuple(median(axis) for axis in zip(*vectors))


def motion_evidence(quiet, active):
    ref = component_median(row.accel for row in quiet)
    bias = component_median(row.gyro for row in quiet)
    ref_norm = math.hypot(*ref)

    def summarize(rows):
        rotation, tilts = [], []
        for row in rows:
            rotation.append(math.dist(row.gyro, bias) * DPS_PER_COUNT)
            norm = math.hypot(*row.accel)
            if ref_norm and 0.75 <= norm * G_PER_COUNT <= 1.25:
                cosine = sum(a*b for a, b in zip(row.accel, ref)) / (norm * ref_norm)
                tilts.append(math.degrees(math.acos(max(-1.0, min(1.0, cosine)))))
        # Require a substantial portion near gravity magnitude before interpreting direction.
        tilt = round(percentile(tilts, 0.90), 2) if len(tilts) >= len(rows) / 2 else None
        return round(percentile(rotation, 0.90), 2), tilt

    rest_gyro, rest_tilt = summarize(quiet)
    moving_gyro, moving_tilt = summarize(active)
    clipped = sum(any(value in (-32768, 32767) for value in (*r.accel, *r.gyro)) for r in quiet + active)
    return {"quiet_gyro_p90_dps": rest_gyro, "cue_gyro_p90_dps": moving_gyro,
            "quiet_tilt_p90_deg": rest_tilt, "cue_tilt_p90_deg": moving_tilt,
            "quiet_gravity_g": round(ref_norm * G_PER_COUNT, 3),
            "quiet_gyro_bias_dps": round(math.hypot(*bias) * DPS_PER_COUNT, 2), "imu_rail_samples": clipped}


def usable(coverage, device, *keys):
    return all(coverage[device][key]["usable"] for key in keys)


def check_motion(device, peer, cue, rest, windows, coverage):
    out = {"name": f"{device} isolated rotation", "status": "inconclusive"}
    if not all(usable(coverage, d, rest, cue) for d in (device, peer)):
        return {**out, "detail": f"Need adequate samples from both pods during {rest} and {cue}."}
    target, still = (motion_evidence(windows[d][rest], windows[d][cue]) for d in (device, peer))
    reasons = []
    for name, e in ((device, target), (peer, still)):
        if not (0.75 <= e["quiet_gravity_g"] <= 1.25) or e["quiet_tilt_p90_deg"] is None:
            reasons.append(f"{name} has an implausible quiet gravity reference")
        if e["quiet_gyro_bias_dps"] > 12 or e["quiet_gyro_p90_dps"] > 8 or (e["quiet_tilt_p90_deg"] or 0) > 8:
            reasons.append(f"{name} was moving or noisy in the quiet cue")
        if e["imu_rail_samples"]:
            reasons.append(f"{name} reached an IMU rail")
    gyro_min = max(25, 5 * target["quiet_gyro_p90_dps"], 2 * still["cue_gyro_p90_dps"])
    tilt_min = max(20, 4 * (target["quiet_tilt_p90_deg"] or 0), 2 * (still["cue_tilt_p90_deg"] or 0))
    if target["cue_gyro_p90_dps"] < gyro_min:
        reasons.append("target gyro response too small or peer also rotated")
    if target["cue_tilt_p90_deg"] is None or target["cue_tilt_p90_deg"] < tilt_min:
        reasons.append("gravity direction did not show a reliable tilt")
    if still["cue_gyro_p90_dps"] > 12 or still["cue_tilt_p90_deg"] is None or still["cue_tilt_p90_deg"] > 12:
        reasons.append("stationary peer moved or had an unreliable tilt estimate")
    detail = (f'Target gyro P90 {target["cue_gyro_p90_dps"]:g} °/s and tilt {target["cue_tilt_p90_deg"]}°, '
              f'peer {still["cue_gyro_p90_dps"]:g} °/s and {still["cue_tilt_p90_deg"]}°. ')
    return {**out, "status": "review" if reasons else "pass", "detail": detail + (", ".join(reasons) or "Isolated motion observed."),
            "target": target, "peer": still, "required_gyro_dps": round(gyro_min, 2), "required_tilt_deg": round(tilt_min, 2)}


def check_press(i, windows, coverage):
    site = SITES[i]
    before = "quiet2" if i == 0 else "release_" + SITES[i - 1]
    release = "release_" + site
    result = {"name": f"{site} press and release", "status": "inconclusive"}
    if not usable(coverage, SHANK, before, site, release):
        return {**result, "detail": f"Need adequate shank samples for {before}, {site} and {release}."}
    quiet, held, free = (windows[SHANK][k] for k in (before, site, release))
    baselines = component_median(r.fsr for r in quiet)
    pressures = component_median(r.fsr for r in held)
    deltas = [h-b for h, b in zip(pressures, baselines)]
    noises = [percentile(axis, 0.95) - percentile(axis, 0.05) for axis in zip(*(r.fsr for r in quiet))]
    delta = deltas[i]
    release_level = median(r.fsr[i] for r in free)
    release_error = percentile((abs(r.fsr[i] - baselines[i]) for r in free), 0.90)
    minimum = max(120, 6 * noises[i])
    recovery_limit = max(60, 3 * noises[i], 0.2 * max(0, delta))
    cross = [SITES[j] for j in range(4) if j != i and deltas[j] > max(75, 0.4 * max(0, delta), 6 * noises[j])]
    rail_samples = sum(r.fsr[i] == 4095 for r in quiet + held + free)
    reasons = []
    if delta < minimum:
        reasons.append("weak or missing rise at the instructed site")
    if release_error > recovery_limit:
        reasons.append("did not return to unloaded baseline")
    if cross:
        reasons.append("other responding site(s): " + ", ".join(cross))
    if rail_samples:
        reasons.append("at ADC full scale")
    detail = f"Median counts {baselines[i]:g} unloaded, {pressures[i]:g} held, {release_level:g} released. "
    return {**result, "status": "review" if reasons else "pass",
            "detail": detail + (", ".join(reasons) or "Expected site rose and recovered."),
            "baseline_counts": baselines[i], "held_counts": pressures[i], "released_counts": release_level,
            "delta_counts": delta, "noise_span_counts": noises[i], "required_delta_counts": minimum,
            "all_site_deltas_counts": dict(zip(SITES, deltas)), "recovery_error_p90_counts": release_error,
            "recovery_limit_counts": recovery_limit, "full_scale_samples": rail_samples}


def response_svg(session_id, status, presses, motions):
    colors = ("#66717d", "#126690", "#a55014")
    svg = ['<svg xmlns="http://www.w3.org/2000/svg" width="980" height="640" viewBox="0 0 980 640" role="img">',
           '<title>Guided bench sensor responses</title><rect width="100%" height="100%" fill="white"/>',
           '<g font-family="sans-serif" fill="#182633">',
           f'<text x="20" y="28" font-size="20">Guided bench test · {escape(session_id)}</text>',
           f'<text x="20" y="51" font-size="13">Response result: {escape(status)}. A dash marks unavailable evidence.</text>']

    def panel(title, x, y, width, height, labels, groups, legend, ymax):
        left, top, bottom = x + 49, y + 47, y + height - 28
        chart_width = width - 57
        svg.append(f'<text x="{x}" y="{y}" font-size="16" font-weight="bold">{title}</text>')
        for j, label in enumerate(legend):
            lx = x + j * (width/3)
            svg.append(f'<rect x="{lx}" y="{y+13}" width="9" height="9" fill="{colors[j]}"/>'
                       f'<text x="{lx+13}" y="{y+22}" font-size="12">{label}</text>')
        for tick in (0, ymax/2, ymax):
            ty = bottom - (bottom-top)*tick/ymax
            svg.append(f'<path d="M{left} {ty:.1f}h{chart_width}" stroke="#d9dfe3"/>'
                       f'<text x="{left-5}" y="{ty+4:.1f}" text-anchor="end" font-size="11">{tick:g}</text>')
        step = chart_width / len(groups)
        bar = min(35, step / 5)
        for index, values in enumerate(groups):
            cx = left + (index + 0.5)*step
            for series, v in enumerate(values):
                bx = cx + (series-1)*bar
                if v is None:
                    svg.append(f'<text x="{bx:.1f}" y="{bottom-4}" text-anchor="middle">–</text>')
                else:
                    h = v/ymax*(bottom-top)
                    svg.append(f'<rect x="{bx-bar*0.4:.1f}" y="{bottom-h:.1f}" width="{bar*0.8:.1f}" height="{h:.1f}" fill="{colors[series]}"/>'
                               f'<text x="{bx:.1f}" y="{bottom-h-3:.1f}" text-anchor="middle" font-size="10">{v:.0f}</text>')
            svg.append(f'<text x="{cx:.1f}" y="{bottom+18}" text-anchor="middle" font-size="12">{labels[index]}</text>')

    fsr_values = [[c.get(k) for k in ("baseline_counts", "held_counts", "released_counts")] for c in presses]
    panel("Insole median response (12-bit ADC counts)", 20, 86, 935, 244,
          ["Heel", "MT1", "MT5", "Big toe"], fsr_values, ["Unloaded", "Press / hold", "Released"], 4095)
    for left, measure, title, floor in [(20, "gyro", "Angular speed P90 (nominal °/s)", 50),
                                         (505, "tilt", "Gravity direction change P90 (degrees)", 40)]:
        suffix = "dps" if measure == "gyro" else "deg"
        quiet, active = f"quiet_{measure}_p90_{suffix}", f"cue_{measure}_p90_{suffix}"
        values = [[c.get("target", {}).get(quiet), c.get("target", {}).get(active), c.get("peer", {}).get(active)] for c in motions]
        ymax = max([floor] + [v for group in values for v in group if v is not None])
        panel(title, left, 369, 455, 219, ["Thigh cue", "Shank cue"], values,
              ["Target at rest", "Target in cue", "Other pod"], math.ceil(ymax/10)*10)
    svg.append('<text x="20" y="617" font-size="12">Press values refer to the named sensor. The JSON report also gives changes at all four sites during each press.</text></g></svg>')
    return "".join(svg)


def analyze(folder, cues, transport_ok):
    """Evaluate actual multi-second cue windows. Return JSON-safe evidence for the operator."""
    folder = Path(folder)
    checks, coverage, windows = [], {}, {}
    if not transport_ok:
        checks.append({"name": "Transport evidence", "status": "inconclusive",
                       "detail": "Full two-pod transport checks did not pass. Inspect the capture quality."})
    try:
        bounds = phase_bounds(cues or ())
    except (TypeError, ValueError) as exc:
        checks.append({"name": "Operator cues", "status": "inconclusive", "detail": str(exc)})
        bounds = {}
    has_data = False
    for device in (THIGH, SHANK):
        try:
            rows = read_rows(folder / f"{device}_raw.csv", device)
        except (OSError, UnicodeError, ValueError, csv.Error) as exc:
            checks.append({"name": f"{device} input", "status": "inconclusive", "detail": str(exc)})
            rows = []
        has_data |= bool(rows)
        coverage[device], windows[device] = {}, {}
        for key, duration, _ in PHASES:
            selected, summary = phase_window(rows, bounds.get(key), duration)
            windows[device][key] = selected
            coverage[device][key] = summary
        gaps = [key for key, summary in coverage[device].items() if not summary["usable"]]
        checks.append({"name": f"{device} cue coverage", "status": "inconclusive" if gaps else "pass",
                       "detail": "Missing or incomplete: " + ", ".join(gaps) if gaps else "All 13 operator windows covered.",
                       "unusable_cues": gaps})
    motions = [check_motion(THIGH, SHANK, "thigh", "rest", windows, coverage),
               check_motion(SHANK, THIGH, "shank", "quiet1", windows, coverage)]
    presses = [check_press(i, windows, coverage) for i in range(4)]
    checks.extend(motions + presses)
    statuses = {check["status"] for check in checks}
    status = "inconclusive" if "inconclusive" in statuses else "review" if "review" in statuses else "pass"
    plot_path = folder / "bench_response.svg"
    plot = None
    try:
        if has_data:
            svg = response_svg(folder.name, status, presses, motions)
            align.write_atomic(plot_path, lambda file: file.write(svg))
            plot = plot_path.name
        else:
            plot_path.unlink(missing_ok=True)
    except OSError as exc:
        checks.append({"name": "Response plot", "status": "inconclusive", "detail": str(exc)})
        status = "inconclusive"
    return {"status": status, "checks": checks, "phase_coverage": coverage, "plot": plot,
            "criteria": {
                "timing": "Host arrival time labels operator cues only. Discard 0.45 s at each edge. Require nominal duration within -0.35/+1 s and at least 80% of expected samples and device time span. Allow 0.4 s at the inner edges, 0.5 s maximum between arrivals and at most 0.5 s excess device time span.",
                "motion": "Rotation is P90 magnitude of quiet-offset gyro. Tilt is the P90 angle to median quiet gravity, using samples at 0.75–1.25 g. Require at least half in that range, target ≥25 °/s and ≥20°, also ≥5×/4× quiet noise and ≥2× the other pod. Stationary peer ≤12 °/s and ≤12°. No clipped IMU readings.",
                "insole": "Median held rise ≥120 counts and ≥6× quiet P95–P05 noise. Each other rise ≤max(75 counts, 40% of target rise, 6× its own noise). Released P90 absolute error ≤max(60 counts, 20% of rise, 3× noise). Full-scale counts need review.",
                "scope": "Off-body engineering response checks. FSR values are ADC counts. Nominal IMU scaling is 0.244 mg/count and 0.070 °/s/count. These checks do not measure clock synchronization or clinical accuracy."}}
