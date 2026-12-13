"""Interpret the selected camera clip without treating 2D observations as wearable measurements."""

import math

JOINTS = ("knee", "hip", "shoulder", "elbow")
SIDES = ("left", "right")
ARC_KEYS = {
    f"camera_{side}_{joint}_observed_arc_deg" for side in SIDES for joint in JOINTS
}
STEP_KEYS = {
    f"camera_{side}_{kind}_time_s" for side in SIDES for kind in ("step", "stride")
}
CAMERA_UNITS = {
    **dict.fromkeys(ARC_KEYS, "°"),
    **dict.fromkeys(STEP_KEYS, "s"),
    "camera_cadence_steps_min": "steps/min",
    "camera_step_time_asymmetry_pct": "%",
}
REVIEWED_UNITS = {"reviewed_knee_min_deg": "°", "reviewed_knee_max_deg": "°"}


def measured_number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _joint_kinematics(pose):
    if pose.get("status") not in ("partial", "ready") or pose.get("ambiguous_frames"):
        return []
    rows = {}
    for row in pose.get("joint_kinematics", []):
        side, joint = row.get("side"), row.get("joint")
        if side not in SIDES or joint not in JOINTS:
            continue
        lo, hi = row.get("angle_p05_deg"), row.get("angle_p95_deg")
        counts = {
            k: row.get(k)
            for k in ("angle_frames", "velocity_frames", "acceleration_frames")
        }
        if not all(
            type(n) is int and 0 <= n <= pose["frame_count"] for n in counts.values()
        ):
            continue
        if (
            not measured_number(lo)
            or not measured_number(hi)
            or lo > hi
            or not counts["angle_frames"]
        ):
            continue
        data = {
            "side": side,
            "joint": joint,
            "angle_p05_deg": lo,
            "angle_p95_deg": hi,
            **counts,
        }
        for key, count_key in (
            ("angular_speed_p95_deg_s", "velocity_frames"),
            ("angular_acceleration_p95_deg_s2", "acceleration_frames"),
        ):
            value = row.get(key)
            data[key] = (
                value
                if measured_number(value) and value >= 0 and counts[count_key]
                else None
            )
        rows[(joint, side)] = data
    return [rows[(j, s)] for j in JOINTS for s in SIDES if (j, s) in rows]


def clip_report(marker):
    pose = marker.get("pose") or {}
    if not marker.get("clip_id") or pose.get("clip_id") != marker.get("clip_id"):
        pose = {}
    status = pose.get("status")
    measures = []
    if status in ("ready", "partial") and not pose.get("ambiguous_frames"):
        for row in pose.get("measures", []):
            key = row.get("key")
            n = row.get("n_observations")
            unit = "°" if row.get("unit") == "deg" else row.get("unit")
            if (
                key not in CAMERA_UNITS
                or row.get("source") != "camera_pose"
                or not measured_number(row.get("value"))
                or type(n) is not int
                or n <= 0
                or unit != CAMERA_UNITS[key]
            ):
                continue
            measures.append(
                {
                    **{
                        field: row.get(field)
                        for field in (
                            "key",
                            "value",
                            "label",
                            "side",
                            "meaning",
                            "n_observations",
                        )
                    },
                    "unit": CAMERA_UNITS[key],
                    "source": "camera_pose",
                }
            )
    return {
        "clip_id": marker.get("clip_id"),
        "state": marker.get("pose_state", "not_started"),
        "status": status,
        "frame_count": pose.get("frame_count", 0),
        "detected_frames": pose.get("detected_frames", 0),
        "duration_s": pose.get("duration_s"),
        "coverage_pct": pose.get("coverage_pct"),
        "notes": pose.get("notes", []),
        "measures": measures,
        "provenance": pose.get("provenance"),
        "ambiguous_frames": pose.get("ambiguous_frames", 0),
        "knee_coverage_pct": pose.get("knee_coverage_pct", {}),
        "first_frame": pose.get("first_frame"),
        "last_frame": pose.get("last_frame"),
        "joint_kinematics": _joint_kinematics(pose),
    }


def camera_pattern(measures):
    values = {item["key"]: item["value"] for item in measures}
    sentences = []
    if "camera_cadence_steps_min" in values:
        sentences.append(
            f"The video estimated {values['camera_cadence_steps_min']:.1f} steps per minute from alternating foot contacts."
        )
    left, right = (values.get(f"camera_{side}_step_time_s") for side in SIDES)
    if left is not None and right is not None:
        sentences.append(
            f"Time to the left step was {left:.2f} s and time to the right step was {right:.2f} s in the visible walking sequence."
        )
    elif "camera_cadence_steps_min" not in values:
        for side in SIDES:
            stride = values.get(f"camera_{side}_stride_time_s")
            if stride is not None:
                sentences.append(
                    f"Successive landings of the {side} foot were about {stride:.2f} s apart in the visible sequence."
                )
    for side in SIDES:
        knee = values.get(f"camera_{side}_knee_observed_arc_deg")
        if knee is not None:
            sentences.append(
                f"The middle 90% of the {side} knee bend readings spanned {knee:.1f}° during its longest continuously visible segment."
            )
    if not sentences and measures:
        item = measures[0]
        sentences.append(
            f"The video estimated {item['label'].lower()} at {item['value']:.2f} {item['unit']}. {item['meaning']}"
        )
    return sentences


def paired_findings(marker):
    """Both results must belong to this clip and pass the physical-cue clock gate."""
    if marker.get("sync_status") != "passed":
        return []
    paired = []
    for key, label in (
        ("agreement", "Manually placed camera points"),
        ("pose_agreement", "Automatic camera landmarks"),
    ):
        facts = marker.get(key) or {}
        count = facts.get("paired_frame_count")
        if (
            facts.get("status") == "available"
            and type(count) is int
            and count > 0
            and measured_number(facts.get("mae_deg"))
            and facts["mae_deg"] >= 0
        ):
            paired.append(
                {
                    "key": key,
                    "label": label,
                    "n": count,
                    "mae_deg": facts["mae_deg"],
                    "bias_deg": facts.get("mean_error_deg"),
                    "rmse_deg": facts.get("rmse_deg"),
                    "method": facts.get("method"),
                }
            )
    return paired
