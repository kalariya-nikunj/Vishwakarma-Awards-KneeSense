"""Ground each statement in a recorded measurement, its scope, source and independent quality."""

import json
import math
import os
import tempfile
from pathlib import Path
from statistics import fmean

CORE = {
    "late_stance_min_knee_flexion_deg": (
        "Knee bend in late stance",
        "°",
        "How bent the knee was at its straightest point late in ground contact.",
    ),
    "stride_knee_rom_deg": (
        "Knee movement range",
        "°",
        "How far the knee bent and straightened across a full stride.",
    ),
    "walk_speed_m_s": (
        "Comfortable walking speed",
        "m/s",
        "How quickly you crossed the measured 10 metres at your comfortable pace.",
    ),
}
KNEE_KEYS = ("late_stance_min_knee_flexion_deg", "stride_knee_rom_deg")
SUPPORT = {
    "stride_time_s": (
        "Stride time",
        "s",
        "Time from one landing to the next on the same foot.",
    ),
    "stance_time_s": (
        "Stance time",
        "s",
        "Time the instrumented foot spent on the ground.",
    ),
    "swing_time_s": ("Swing time", "s", "Time the instrumented foot spent in the air."),
    "stance_pct": (
        "Stance fraction",
        "%",
        "Percentage of each stride spent on the ground.",
    ),
    "cadence_steps_min": (
        "Cadence",
        "steps/min",
        "Estimated number of steps per minute during alternating walking.",
    ),
}
FILES = (
    "KS-THIGH_raw.csv",
    "KS-SHANK_raw.csv",
    "session.json",
    "devices.json",
    "capture_status.json",
    "bench_summary.json",
    "hardware_results.json",
    "cues.json",
    "preflight.json",
    "zero_reference.json",
    "quality.json",
    "aligned.csv",
    "raw_traces.svg",
    "bench_response.svg",
    "sync_motion.svg",
    "walking_variables.svg",
    "variables.json",
    "walking_analysis_inputs.json",
    "walking_calibration.json",
    "knee_angle.csv",
    "packets.jsonl",
    "rig_windows.csv",
    "rig_calibration.json",
    "flexion_angle.svg",
    "flexion_angles.csv",
    "flexion_analysis_inputs.json",
    "flexion_calibration.json",
    "rig_analysis_inputs.json",
    "rig_form.json",
    "rig_validation.json",
    "operator_reference.json",
)
QUALITY_LABELS = {
    "pass": "Complete",
    "passed": "Complete",
    "review": "Repeat",
    "inconclusive": "Repeat",
    "failed": "Repeat",
    "invalid": "Repeat",
    "withheld": "Withheld",
    "pending": "Pending",
    "stopped": "Repeat",
    "interrupted": "Repeat",
}


def read(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def write(path, obj):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        dir=path.parent, mode="w", encoding="utf-8", delete=False
    ) as temp:
        try:
            json.dump(obj, temp, indent=2, allow_nan=False)
            temp.flush()
            os.fsync(temp.fileno())
        except BaseException:
            Path(temp.name).unlink(missing_ok=True)
            raise
    os.replace(temp.name, path)


def num(v):
    return type(v) in (int, float) and math.isfinite(v)


def report(store, session, marker=None):
    folder = store.sessions_dir / session["id"]
    hardware = read(folder / "hardware_results.json") or {}
    raw = read(folder / "variables.json") or {}
    if raw and (
        raw.get("session_ids") != [session["id"]]
        or raw.get("participant") != session.get("participant_id")
        or raw.get("leg") != session["leg"]
        or raw.get("visit_id") != session.get("visit_id")
        or raw.get("visit_date") != session.get("visit_date")
    ):
        raw = {}
    provenance = hardware.get("provenance", raw.get("provenance", "RECORDED"))
    if raw.get("provenance") == "SIMULATED":
        provenance = "SIMULATED"
    checks = [
        c for c in hardware.get("checks", []) if isinstance(c, dict) and "name" in c
    ]
    state = session["state"]
    status = hardware.get("status") or session.get("quality")
    decision = QUALITY_LABELS.get(
        str(status).lower(),
        "Withheld" if state in ("complete", "failed", "stopped") else "Pending",
    )
    if state in ("failed", "stopped"):
        decision = "Repeat"
    if state in ("draft", "recording", "connecting"):
        decision = "Pending"
    recorded_profile = read(folder / "preflight.json") or {}
    angle_method = (recorded_profile.get("calibration") or {}).get(
        "estimator", "complementary"
    )
    measures = []
    if session["protocol"] == "walk":
        values = {
            r["name"]: r
            for r in raw.get("measurements", [])
            if r.get("scope") == "pass" and r.get("session_id") == session["id"]
        }
        for key, (label, unit, meaning) in {**CORE, **SUPPORT}.items():
            row = values.get(key, {})
            value = row.get("value") if num(row.get("value")) else None
            flags = list(row.get("flags", []))
            reason = " · ".join(x.replace("_", " ") for x in flags) or (
                ""
                if value is not None
                else "Waiting for usable inputs and quality checks."
            )
            measures.append(
                {
                    "key": key,
                    "label": label,
                    "unit": unit,
                    "value": value,
                    "meaning": meaning,
                    "reason": reason,
                    "source": row.get("source"),
                    "estimator": angle_method
                    if key in KNEE_KEYS and value is not None
                    else None,
                    "n_strides": row.get("n_strides", 0),
                    "core": key in CORE,
                    "flags": flags,
                }
            )
        if all(m["value"] is None for m in measures) and state == "complete":
            decision = "Withheld"
    reference = read(folder / "operator_reference.json") or {}
    if session["protocol"] in ("chair", "flexion") and reference:
        is_chair = session["protocol"] == "chair"
        key = "manual_count" if is_chair else "reference_deg"
        value = reference.get(key)
        if num(value):
            measures.append(
                {
                    "key": key,
                    "label": "Observed chair stands"
                    if is_chair
                    else "Goniometer reference",
                    "value": value,
                    "unit": "stands" if is_chair else "°",
                    "meaning": "Independent observation entered by the operator.",
                    "source": "manual_count" if is_chair else "goniometer",
                    "reason": "",
                    "n_strides": 0,
                    "core": True,
                    "flags": [],
                }
            )
    if session["protocol"] in ("bench", "sync", "rig"):
        patient = [
            "This equipment check measures how the sensors respond. Participant walking measurements come from a walking session."
        ]
    else:
        patient = [
            f"{m['label']} was {m['value']:.2f} {m['unit']}. {m['meaning']}"
            for m in measures
            if m["core"] and m["value"] is not None
        ]
        missing = [m["label"] for m in measures if m["core"] and m["value"] is None]
        if missing:
            patient.append(
                "Still awaiting a usable measurement for " + ", ".join(missing) + "."
            )
        if not patient:
            patient = [
                "The operator has not completed the measurements for this session."
            ]
    if decision == "Repeat" and session["protocol"] in ("walk", "chair", "flexion"):
        patient.append(
            "The recording needs review. Your operator can explain which measurements were usable and whether to repeat the test."
        )
    if provenance == "SIMULATED":
        patient.insert(
            0, "Practice data only. These values were generated for software testing."
        )
    files = [
        {"name": n, "url": f"/api/sessions/{session['id']}/files/{n}"}
        for n in FILES
        if (folder / n).is_file()
    ]
    return {
        "session": session,
        "participant": store.participant(session["participant_id"])
        if session.get("participant_id")
        else None,
        "decision": decision,
        "checks": checks,
        "measures": measures,
        "patient_summary": patient,
        "files": files,
        "marker_summary": marker or {},
        "provenance": provenance,
        "course": hardware.get("course") or {},
        "capture_status": read(folder / "capture_status.json") or {},
        "timing": read(folder / "quality.json") or {},
    }


def compare(store, first, second):
    if first["id"] == second["id"]:
        raise ValueError("Choose two different sessions.")
    if first["protocol"] != "walk" or second["protocol"] != "walk":
        raise ValueError("Choose two comfortable 10 m walking sessions.")
    if first["leg"] != second["leg"]:
        raise ValueError("Choose sessions recorded on the same instrumented side.")
    reports = [report(store, s) for s in (first, second)]
    if reports[0]["provenance"] != reports[1]["provenance"]:
        raise ValueError(
            "Both sessions must have the same recorded or simulated source."
        )
    same = first.get("participant_id") == second.get("participant_id")
    result = []
    for key, (label, unit, _) in CORE.items():
        a, b = (next(m for m in r["measures"] if m["key"] == key) for r in reports)
        reason = ""
        if a["value"] is None or b["value"] is None:
            reason = "One or both sessions lack this measurement."
        elif a.get("estimator") != b.get("estimator"):
            reason = "The two angle curves used different orientation methods."
        elif a["source"] != b["source"]:
            reason = "The two measurements used different reference methods."
        result.append(
            {
                "key": key,
                "label": label,
                "unit": unit,
                "first": a["value"],
                "second": b["value"],
                "delta": None if reason else b["value"] - a["value"],
                "reason": reason,
            }
        )
    return {
        "kind": "personal" if same else "between_participants",
        "first": first,
        "second": second,
        "rows": result,
        "first_age": (reports[0]["participant"] or {}).get("age"),
        "second_age": (reports[1]["participant"] or {}).get("age"),
        "note": (
            "Differences are second pass minus first pass. Visit walking speed uses three comparable passes."
            if same
            else "This comparison describes these two recorded walks. Age is supplied by the participants. Two walks cannot establish a population trend or an individual OA probability."
        ),
    }


def visits(store, code):
    grouped = {}
    for session in store.sessions(code):
        if session["protocol"] != "walk" or session["state"] != "complete":
            continue
        r = report(store, session)
        key = (
            session["visit_date"],
            session["visit_id"],
            session["leg"],
            r["provenance"],
        )
        slots = grouped.setdefault(key, {})
        speed = next((m for m in r["measures"] if m["key"] == "walk_speed_m_s"), {})
        course = r["course"]
        elapsed = course.get("elapsed_s")
        if (
            not num(speed.get("value"))
            or not num(elapsed)
            or elapsed <= 0
            or course.get("distance_m") != 10
            or course.get("pace") != "comfortable"
            or course.get("timing_source") != speed["source"]
            or not math.isclose(speed["value"], 10 / elapsed, rel_tol=1e-8)
        ):
            continue
        if session["trial"] in (1, 2, 3):
            # Sessions are newest first. A successful repeat replaces the earlier attempt at the same numbered pass.
            knee = {
                m["key"]: (m["value"], m.get("estimator"))
                for m in r["measures"]
                if m["key"] in KNEE_KEYS
            }
            slots.setdefault(
                session["trial"], (speed["value"], speed["source"], session["id"], knee)
            )
    output, baselines = [], {}
    for (day, vid, leg, source), slots in sorted(grouped.items()):
        methods = {v[1] for v in slots.values()}
        ok = len(slots) == 3 and len(methods) == 1
        mean = fmean(v[0] for v in slots.values()) if ok else None
        method = next(iter(methods)) if len(methods) == 1 else None
        baseline = baselines.get((leg, source, method))
        change = mean - baseline[1] if ok and baseline and baseline[0] < day else None
        means = {}
        for key in KNEE_KEYS:
            readings = [v[3].get(key, (None, None)) for v in slots.values()]
            comparable = (
                ok
                and all(num(val) for val, _ in readings)
                and len({m for _, m in readings}) == 1
            )
            means[key] = fmean(val for val, _ in readings) if comparable else None
        output.append(
            {
                "means": means,
                "visit_id": vid,
                "visit_date": day,
                "leg": leg,
                "provenance": source,
                "mean_speed": mean,
                "change": change,
                "baseline_visit_id": baseline[2] if change is not None else None,
                "n_passes": len(slots),
                "session_ids": [slots[k][2] for k in sorted(slots)],
                "source": method,
                "reason": ""
                if ok
                else "Complete passes 1, 2 and 3 with the same course timing method.",
            }
        )
        if ok and baseline is None:
            baselines[leg, source, method] = (day, mean, vid)
    return output
