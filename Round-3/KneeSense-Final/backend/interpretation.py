"""Check AI-selected observations against the numeric evidence before rendering patient text."""

import hashlib
import json

from .camera_report import CAMERA_UNITS, REVIEWED_UNITS, measured_number

SOURCES = {
    "course_stopwatch": "Stopwatch",
    "course_video": "Course video",
    "paired_imus_insole": "Wearables",
    "shank_insole": "Insole",
    "manual_count": "Observer",
    "goniometer": "Goniometer",
    "camera_pose": "Camera",
    "reviewed_camera": "Reviewed camera landmarks",
    "agreement": "Reviewed markers and wearable",
    "pose_agreement": "Automatic landmarks and wearable",
}
MEASUREMENT_UNITS = {
    "walk_speed_m_s": "m/s",
    "late_stance_min_knee_flexion_deg": "°",
    "stride_knee_rom_deg": "°",
    "stride_time_s": "s",
    "stance_time_s": "s",
    "swing_time_s": "s",
    "stance_pct": "%",
    "cadence_steps_min": "steps/min",
    "manual_count": "stands",
    "reference_deg": "°",
    **CAMERA_UNITS,
    **REVIEWED_UNITS,
}
SYNC_STATES = {
    "passed",
    "failed",
    "provisional",
    "unavailable",
    "insufficient_cues",
    "unverified_shank",
}
KINDS = ("describe", "bilateral_difference", "stance_vs_swing", "paired_difference")
RELATIONS = ("single", "greater", "less", "equal")
OPERATIONS = {
    "describe": "Describe an individual numeric observation in its source context.",
    "bilateral_difference": "Compare the same camera metric for the two sides of this clip.",
    "stance_vs_swing": "Compare insole stance time to swing time on the instrumented foot.",
    "paired_difference": "Interpret only an explicitly supplied time-matched camera/wearable mean absolute angle difference.",
}


def evidence(result):
    readings = {}
    camera = result.get("camera", {})
    for m in [
        *result["measures"],
        *camera.get("measures", []),
        *camera.get("reviewed", []),
    ]:
        key, source, value = m["key"], m["source"], m["value"]
        if (
            source not in SOURCES
            or not measured_number(value)
            or MEASUREMENT_UNITS.get(key) != m["unit"]
        ):
            continue
        count = m.get("n_observations", m.get("n_strides", 0))
        readings[key] = {
            "source": source,
            "value": value,
            "unit": m["unit"],
            "sample_count": count if type(count) is int and count >= 0 else 0,
        }
        flags = [
            flag
            for flag in m.get("flags", [])
            if flag in ("some_strides_excluded", "minimum_at_window_boundary")
        ]
        if flags:
            readings[key]["quality_flags"] = flags
    for row in result.get("paired", []):
        if (
            row["key"] in ("agreement", "pose_agreement")
            and result["marker_summary"].get("sync_status") == "passed"
        ):
            readings[row["key"] + "_mae_deg"] = {
                "source": row["key"],
                "value": row["mae_deg"],
                "unit": "°",
                "sample_count": row["n"],
            }
    marker = result.get("marker_summary", {})
    sync_status = marker.get("sync_status")
    checks = [c["status"] for c in result["checks"] if isinstance(c.get("status"), str)]
    quality = {
        "decision": result["decision"],
        "checks_for_review": sum(s in ("failed", "review") for s in checks),
        "camera_landmark_coverage_pct": (
            camera.get("coverage_pct")
            if measured_number(camera.get("coverage_pct"))
            else None
        ),
        "camera_to_shank_sync": (
            sync_status if sync_status in SYNC_STATES else "unavailable"
        ),
        "camera_sync_cues": (
            marker.get("cue_count") if type(marker.get("cue_count")) is int else None
        ),
        "maximum_camera_sync_residual_ms": (
            (marker.get("sync") or {}).get("max_residual_ms")
            if measured_number((marker.get("sync") or {}).get("max_residual_ms"))
            else None
        ),
    }
    return {
        "protocol": result["session"]["protocol"],
        "quality": quality,
        "measurements": readings,
    }


def fingerprint(result, facts):
    # Retain local identifiers in the fingerprint input only, outside the API payload.
    marker = result.get("marker_summary", {})
    camera = result.get("camera", {})
    input_record = [
        2,
        result["provenance"],
        marker.get("clip_id"),
        marker.get("annotation_version_id"),
        camera.get("first_frame"),
        camera.get("last_frame"),
        facts,
    ]
    return hashlib.sha256(
        json.dumps(
            input_record, sort_keys=True, separators=(",", ":"), allow_nan=False
        ).encode()
    ).hexdigest()


def selection_schema(keys):
    def choices(options):
        return {"type": "string", "enum": list(options)}

    finding = {
        "type": "object",
        "additionalProperties": False,
        "required": ["operation", "first", "second", "relation"],
        "properties": {
            "operation": choices(KINDS),
            "first": choices(keys),
            "second": {"anyOf": [choices(keys), {"type": "null"}]},
            "relation": choices(RELATIONS),
        },
    }
    return {
        "type": "object",
        "additionalProperties": False,
        "required": ["findings"],
        "properties": {"findings": {"type": "array", "items": finding}},
    }


def _primary_sources(sources):
    result = set()
    if sources & {"camera_pose", "reviewed_camera"}:
        result.add("camera")
    if sources & {"paired_imus_insole", "shank_insole"}:
        result.add("wearables")
    return result


def _render_one(finding, readings, labels):
    if not isinstance(finding, dict) or set(finding) != {
        "operation",
        "first",
        "second",
        "relation",
    }:
        raise ValueError("The AI returned an unsupported observation.")
    op, first, second, relation = (
        finding[k] for k in ("operation", "first", "second", "relation")
    )
    if not isinstance(first, str) or first not in readings or op not in KINDS:
        raise ValueError("The AI referred to a measurement outside this report.")
    a = readings[first]
    source = a["source"]
    label, meaning = labels.get(first, ("", ""))
    sources = {source}
    if op in ("describe", "paired_difference"):
        if second is not None or relation != "single":
            raise ValueError("The AI assigned a comparison to one measurement.")
        if op == "paired_difference" and source in ("agreement", "pose_agreement"):
            return (
                f"{SOURCES[source]} knee angles differed by {a['value']:.1f}° on average across "
                f"{a['sample_count']} time-matched frames (absolute difference)."
            ), sources
        if op == "describe" and label and source not in ("agreement", "pose_agreement"):
            return (
                f"{SOURCES[source]} measured {label.lower()} at {a['value']:.2f} {a['unit']}. {meaning}",
                sources,
            )
        raise ValueError("The AI selected an invalid angle comparison.")
    if not isinstance(second, str) or second not in readings or second == first:
        raise ValueError("The AI could not ground the two quantities it compared.")
    b = readings[second]
    if a["unit"] != b["unit"] or source != b["source"]:
        raise ValueError("The AI compared incompatible measurement sources or units.")
    if op == "bilateral_difference":
        sides = {"left", "right"}
        names = [key.split("_", 2) for key in (first, second)]
        if (
            source != "camera_pose"
            or any(len(parts) < 3 for parts in names)
            or {parts[1] for parts in names} != sides
            or names[0][2] != names[1][2]
        ):
            raise ValueError(
                "A bilateral observation needs the same camera variable on each side."
            )
    elif op == "stance_vs_swing" and (
        source != "shank_insole" or {first, second} != {"stance_time_s", "swing_time_s"}
    ):
        raise ValueError(
            "This foot-phase comparison requires both insole timing measurements."
        )
    # Resolve direction at the precision shown on the report.
    va, vb = round(a["value"], 2), round(b["value"], 2)
    correct = "equal" if va == vb else ("greater" if va > vb else "less")
    if relation != correct:
        raise ValueError(
            "The AI's comparison direction disagreed with the measured values."
        )
    la, lb = label.lower(), labels[second][0].lower()
    if correct == "equal":
        sentence = f"{SOURCES[source]} estimated the same {va:.2f} {a['unit']} for {la} and {lb} at the displayed precision."
    else:
        larger_key = first if va > vb else second
        difference = abs(va - vb)
        readings_text = f"{SOURCES[source]} measured {la} at {va:.2f} {a['unit']} and {lb} at {vb:.2f} {b['unit']}."
        if op == "stance_vs_swing":
            phase = "on the ground" if larger_key == "stance_time_s" else "in the air"
            detail = f"The instrumented foot spent {difference:.2f} s longer {phase} per stride."
        else:
            _, side, kind, *_ = larger_key.split("_")
            if a["unit"] == "s":
                detail = f"The {kind} ending on the {side} took {difference:.2f} s longer in the visible sequence."
            else:
                detail = f"The observed {kind} movement span was {difference:.2f}° larger on the {side}."
        sentence = readings_text + " " + detail
    return sentence, sources


def render(result, facts, selection):
    if not isinstance(selection, dict) or set(selection) != {"findings"}:
        raise ValueError("The AI returned an unsupported report structure.")
    items = selection["findings"]
    if not isinstance(items, list) or not 1 <= len(items) <= 6:
        raise ValueError("The AI returned an incomplete set of observations.")
    camera = result.get("camera", {})
    labels = {
        m["key"]: (m["label"], m["meaning"])
        for m in [
            *result["measures"],
            *camera.get("measures", []),
            *camera.get("reviewed", []),
        ]
    }
    sentences, used = [], set()
    for item in items:
        sentence, sources = _render_one(item, facts["measurements"], labels)
        if sentence in sentences:
            raise ValueError("The AI returned a repeated observation.")
        sentences.append(sentence)
        used |= sources
    needed = _primary_sources({v["source"] for v in facts["measurements"].values()})
    if not needed.issubset(_primary_sources(used)):
        raise ValueError(
            "The AI omitted an available recording source. Try generating it again."
        )
    if (
        needed == {"wearables", "camera"}
        and facts["quality"]["camera_to_shank_sync"] != "passed"
    ):
        sentences.append(
            "The camera and insole or pod observations describe this visit independently. Their timing has not been verified for a moment-by-moment comparison."
        )
    return sentences


def saved_interpretation(result, saved):
    if not isinstance(saved, dict) or result["provenance"] != "RECORDED":
        return None
    facts = evidence(result)
    if saved.get("fingerprint") != fingerprint(result, facts):
        return None
    try:
        return {
            "sentences": render(result, facts, saved["selection"]),
            "model": saved["model"],
            "generated_at": saved["generated_at"],
            "provider": "OpenAI",
        }
    except (KeyError, TypeError, ValueError):
        return None
