"""Ground each statement in a recorded measurement, its scope, source and independent quality."""

import json
import math
import os
import tempfile
from bisect import bisect_left
from pathlib import Path
from statistics import fmean
from uuid import UUID

from .interpretation import saved_interpretation
from .camera_report import (
    camera_pattern,
    clip_report,
    measured_number as num,
    paired_findings,
)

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


def _clip_folder(folder, clip_id):
    try:
        return folder / "camera_markers" / UUID(str(clip_id)).hex
    except (ValueError, TypeError, AttributeError):
        raise ValueError("Choose a recorded clip from this session.")


def save_camera_course(folder, session, marker, clip_id, crossings_s):
    if (
        session["protocol"] != "walk"
        or not session.get("participant_id")
        or not session.get("consent_video")
    ):
        raise ValueError("A walking session with video consent is required.")
    if not clip_id or clip_id != marker.get("clip_id"):
        raise ValueError("The selected camera clip changed. Open the report again.")
    location = _clip_folder(folder, clip_id)
    clip = read(location / "clip.json") or {}
    times = clip.get("frame_times_s", [])
    if (
        clip.get("id") != clip_id
        or clip.get("session_id") != session["id"]
        or len(times) < 2
    ):
        raise ValueError(
            "The selected clip has no usable frame times for this session."
        )
    if (
        not isinstance(crossings_s, (list, tuple))
        or len(crossings_s) != 2
        or not all(num(t) for t in crossings_s)
    ):
        raise ValueError(
            "Enter both torso crossings in seconds from the selected video."
        )
    if not times[0] <= crossings_s[0] < crossings_s[1] <= times[-1]:
        raise ValueError("The finish must follow the start within the selected clip.")
    # Match to the recorded presentation timestamps, including variable-rate recordings.
    frames = []
    for stamp in crossings_s:
        right = min(bisect_left(times, stamp), len(times) - 1)
        frames.append(
            min(
                {right, max(0, right - 1)},
                key=lambda idx: (abs(times[idx] - stamp), idx),
            )
        )
    start, finish = (times[idx] for idx in frames)
    if finish <= start:
        raise ValueError("Choose two different crossing frames.")
    course = {
        "clip_id": clip_id,
        "session_id": session["id"],
        "distance_m": 10,
        "pace": "comfortable",
        "timing_source": "course_video",
        "crossing_frames": frames,
        "crossings_video_s": [start, finish],
        "elapsed_s": finish - start,
    }
    write(location / "course.json", course)
    return course


def _camera_course(folder, session, marker):
    if (
        not marker.get("clip_id")
        or not session.get("consent_video")
        or session["protocol"] != "walk"
    ):
        return {}
    value = read(_clip_folder(folder, marker["clip_id"]) / "course.json") or {}
    if (
        value.get("session_id") == session["id"]
        and value.get("clip_id") == marker["clip_id"]
        and value.get("timing_source") == "course_video"
        and value.get("distance_m") == 10
        and num(value.get("elapsed_s"))
        and value["elapsed_s"] > 0
    ):
        return value
    return {}


def _reviewed_angles(folder, session, marker, camera):
    if (
        not camera["clip_id"]
        or not marker.get("annotation_version_id")
        or camera["ambiguous_frames"]
    ):
        return []
    try:
        version = UUID(marker["annotation_version_id"]).hex
    except (TypeError, ValueError):
        return []
    target = _clip_folder(folder, camera["clip_id"]) / "annotations" / f"{version}.json"
    doc = read(target) or {}
    side = session.get("leg")
    if (
        side not in ("left", "right")
        or doc.get("session_id") != session["id"]
        or doc.get("clip_id") != camera["clip_id"]
        or doc.get("instrumented_leg") != side
        or doc.get("version_id") != version
        or doc.get("facing") not in ("left", "right")
    ):
        return []
    first, last = camera.get("first_frame"), camera.get("last_frame")
    angles = [
        row["knee_flexion_deg"]
        for row in doc["frames"]
        if num(row.get("knee_flexion_deg"))
        and (first is None or first <= row["frame"])
        and (last is None or row["frame"] <= last)
        and all(
            (row["points"].get(name) or {}).get("reviewed") is True
            for name in ("hip", "knee", "ankle")
        )
    ]
    if not angles:
        return []
    return [
        {
            "key": f"reviewed_knee_{bound}_deg",
            "source": "reviewed_camera",
            "side": side,
            "value": fn(angles),
            "unit": "°",
            "label": f"{label} reviewed {side} knee bend",
            "meaning": f"{label} signed angle among the {len(angles)} frames with all three landmarks reviewed.",
            "n_observations": len(angles),
        }
        for bound, label, fn in (("min", "Smallest", min), ("max", "Largest", max))
    ]


def report(store, session, marker=None):
    folder = store.sessions_dir / session["id"]
    mode = session.get("capture_mode", "wearables")
    camera_only = mode == "camera"
    if (
        marker is None
        and session.get("consent_video")
        and (folder / "camera_markers").is_dir()
    ):
        from .markers import marker_summary

        marker = marker_summary(folder)
    marker = (marker or {}) if session.get("consent_video") else {}
    camera = clip_report(marker)
    camera["reviewed"] = _reviewed_angles(folder, session, marker, camera)
    video_course = _camera_course(folder, session, marker)
    hardware = read(folder / "hardware_results.json") or {}
    raw = read(folder / "variables.json") or {}
    if (
        mode == "wearables"
        and session["state"] == "draft"
        and camera["clip_id"]
        and not hardware
        and not raw
        and not (folder / "KS-SHANK_raw.csv").exists()
    ):
        # In the first release operators could attach a real video to an unstarted wearable draft.
        # Report what is available without closing the draft or manufacturing missing pod results.
        camera_only, mode = True, "camera"
    paired = paired_findings(marker) if not camera_only else []
    if raw and (
        raw.get("session_ids") != [session["id"]]
        or raw.get("participant") != session.get("participant_id")
        or raw.get("leg") != session["leg"]
        or raw.get("visit_id") != session.get("visit_id")
        or raw.get("visit_date") != session.get("visit_date")
    ):
        raw = {}
    provenance = hardware.get("provenance", raw.get("provenance", "RECORDED"))
    if (
        raw.get("provenance") == "SIMULATED"
        or camera.get("provenance") == "SIMULATED"
        or marker.get("provenance") == "SIMULATED"
    ):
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
    course = hardware.get("course") or {}
    if session["protocol"] == "walk":
        values = {
            r["name"]: r
            for r in raw.get("measurements", [])
            if r.get("scope") == "pass" and r.get("session_id") == session["id"]
        }
        names = (
            {"walk_speed_m_s": CORE["walk_speed_m_s"]}
            if camera_only
            else {**CORE, **SUPPORT}
        )
        for key, (label, unit, meaning) in names.items():
            row = {} if camera_only else values.get(key, {})
            if key == "walk_speed_m_s" and not num(row.get("value")) and video_course:
                row = {
                    "value": 10 / video_course["elapsed_s"],
                    "source": "course_video",
                }
                course = video_course
            value = row.get("value") if num(row.get("value")) else None
            flags = list(row.get("flags", []))
            reason = " · ".join(x.replace("_", " ") for x in flags) or (
                ""
                if value is not None
                else (
                    "Mark the start and finish torso crossings on the measured 10 m course."
                    if camera_only
                    else "Waiting for usable inputs and quality checks."
                )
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
                    "estimator": (
                        angle_method if key in KNEE_KEYS and value is not None else None
                    ),
                    "n_strides": row.get("n_strides", 0),
                    "core": key in CORE,
                    "flags": flags,
                }
            )
        if all(m["value"] is None for m in measures) and state == "complete":
            decision = "Withheld"
    if camera_only:
        checks = []
        if camera["measures"]:
            decision = "Complete" if camera["status"] == "ready" else "Repeat"
        elif camera["reviewed"]:
            decision = "Repeat"
        elif video_course:
            decision = (
                "Complete" if camera["state"] not in ("ready", "error") else "Repeat"
            )
        elif camera["state"] in ("ready", "error"):
            decision = "Withheld"
        else:
            decision = "Pending"
    if camera["clip_id"]:
        if camera["state"] == "ready":
            detail = f"A person was detected in {camera['detected_frames']} of {camera['frame_count']} frames."
            checks.append(
                {
                    "name": "Automatic camera landmarks",
                    "status": "pass" if camera["status"] == "ready" else "review",
                    "detail": detail,
                }
            )
        if mode == "combined":
            mapped = marker.get("sync_status") == "passed"
            checks.append(
                {
                    "name": "Camera and shank clocks",
                    "status": "pass" if mapped else "review",
                    "detail": f"{marker.get('cue_count', 0)} matched cues. "
                    + (
                        "Timing checked inside the matched cue interval."
                        if mapped
                        else "Match physical cues in Camera analysis before comparing individual moments."
                    ),
                }
            )
            if decision == "Complete" and (
                not mapped or not camera["measures"] or camera["status"] != "ready"
            ):
                decision = "Repeat"
    elif mode == "combined" and decision == "Complete":
        decision = "Repeat"
    reference = read(folder / "operator_reference.json") or {}
    if session["protocol"] in ("chair", "flexion") and reference:
        is_chair = session["protocol"] == "chair"
        key = "manual_count" if is_chair else "reference_deg"
        value = reference.get(key)
        if num(value):
            measures.append(
                {
                    "key": key,
                    "label": (
                        "Observed chair stands" if is_chair else "Goniometer reference"
                    ),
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
        patient.extend(camera_pattern(camera["measures"]))
        if camera["reviewed"]:
            low, high = camera["reviewed"]
            n = low["n_observations"]
            interval = (
                f"{low['value']:.1f}°"
                if n == 1
                else f"{low['value']:.1f}° to {high['value']:.1f}°"
            )
            patient.append(
                f"Using the reviewed hip, knee and ankle points, the operator measured {interval} of {session['leg']} knee bend in {n} selected frame{'s' if n != 1 else ''}."
            )
        if (
            camera_only
            and camera["state"] == "ready"
            and not camera["measures"]
            and not camera["reviewed"]
        ):
            patient.append(
                "The camera could not measure a walking pattern in the selected clip. Review the visible person and foot contacts."
            )
        if mode == "combined" and camera["measures"] and not paired:
            patient.append(
                "Camera and wearable measurements are shown separately. A matched comparison needs verified timing and overlapping usable angles."
            )
        elif paired:
            for finding in paired:
                patient.append(
                    f"{finding['label']} and the wearable knee angle differed by an average of {finding['mae_deg']:.1f}° across {finding['n']} matched frames (absolute difference)."
                )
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
    result = {
        "session": session,
        "participant": (
            store.participant(session["participant_id"])
            if session.get("participant_id")
            else None
        ),
        "decision": decision,
        "checks": checks,
        "measures": measures,
        "patient_summary": patient,
        "files": files,
        "report_mode": mode,
        "marker_summary": marker,
        "camera": camera,
        "camera_course": video_course,
        "paired": paired,
        "provenance": provenance,
        "course": course,
        "capture_status": read(folder / "capture_status.json") or {},
        "timing": read(folder / "quality.json") or {},
    }
    result["ai_interpretation"] = saved_interpretation(
        result, read(folder / "ai_interpretation.json")
    )
    return result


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
        a, b = (
            next((m for m in r["measures"] if m["key"] == key), {"value": None})
            for r in reports
        )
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
    camera_rows = [{m["key"]: m for m in r["camera"]["measures"]} for r in reports]
    for key in sorted(camera_rows[0].keys() & camera_rows[1].keys()):
        a, b = (rows[key] for rows in camera_rows)
        result.append(
            {
                "key": key,
                "label": "Video · " + a["label"],
                "unit": a["unit"],
                "first": a["value"],
                "second": b["value"],
                "delta": b["value"] - a["value"],
                "reason": "",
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
                "reason": (
                    ""
                    if ok
                    else "Complete passes 1, 2 and 3 with the same course timing method."
                ),
            }
        )
        if ok and baseline is None:
            baselines[leg, source, method] = (day, mean, vid)
    return output
