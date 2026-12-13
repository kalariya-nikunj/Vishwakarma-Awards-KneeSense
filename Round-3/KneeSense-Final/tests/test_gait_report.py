"""Camera reports, measured crossing frames, consent and numerical AI interpretation."""

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest

from backend import integrations, interpretation, reports


def measurement(key, label, value, unit, side=None):
    return {
        "key": key,
        "label": label,
        "value": value,
        "unit": unit,
        "source": "camera_pose",
        "side": side,
        "meaning": "Estimated in the recorded camera plane.",
        "n_observations": 12,
    }


@pytest.fixture
def walk(tmp_path):
    store = SimpleNamespace(
        sessions_dir=tmp_path,
        participant=lambda code: {"id": code, "age": 71, "history": "PRIVATE_HISTORY"},
    )
    session = {
        "id": "WALK_PRIVATE",
        "protocol": "walk",
        "participant_id": "P0041",
        "leg": "left",
        "state": "complete",
        "quality": None,
        "capture_mode": "camera",
        "trial": 1,
        "visit_id": "VTEST",
        "visit_date": "2026-12-13",
        "consent_video": True,
        "consent_cloud": False,
    }
    clip_id = uuid4().hex
    marker = {
        "clip_id": clip_id,
        "clip_count": 1,
        "pose_state": "ready",
        "cue_count": 1,
        "sync_status": "insufficient_cues",
        "pose": {
            "clip_id": clip_id,
            "provenance": "RECORDED",
            "status": "ready",
            "frame_count": 240,
            "duration_s": 8.0,
            "detected_frames": 192,
            "coverage_pct": 80,
            "notes": [],
            "measures": [
                measurement(
                    "camera_left_step_time_s", "Left step time", 0.49, "s", "left"
                ),
                measurement(
                    "camera_right_step_time_s", "Right step time", 0.61, "s", "right"
                ),
                measurement(
                    "camera_left_knee_observed_arc_deg",
                    "Left knee observed arc",
                    30,
                    "°",
                    "left",
                ),
            ],
        },
    }
    folder = tmp_path / session["id"]
    clip = folder / "camera_markers" / clip_id
    reports.write(
        clip / "clip.json",
        {
            "id": clip_id,
            "session_id": session["id"],
            "frame_times_s": [0.0, 0.06, 0.10, 1.01, 6.02, 8.0],
        },
    )
    return store, session, marker, folder


def test_clip_without_ble_and_frame_timed_speed(walk):
    store, session, marker, folder = walk
    result = reports.report(store, session, marker)
    assert result["decision"] == "Complete"
    assert [row["key"] for row in result["measures"]] == ["walk_speed_m_s"]
    assert result["measures"][0]["value"] is None
    assert len(result["camera"]["measures"]) == 3
    assert any("left step" in text for text in result["patient_summary"])
    assert all("wearable" not in text.lower() for text in result["patient_summary"])
    saved = reports.save_camera_course(
        folder, session, marker, marker["clip_id"], [0.998, 6.01]
    )
    assert saved["crossing_frames"] == [3, 4] and saved["elapsed_s"] == pytest.approx(
        5.01
    )
    measured = reports.report(store, session, marker)
    assert measured["measures"][0]["value"] == pytest.approx(10 / 5.01)
    assert measured["measures"][0]["source"] == "course_video"
    assert measured["camera_course"]["clip_id"] == marker["clip_id"]
    for invalid in ([2, 1], [0, 27], [1.0, 1.001], [0, float("inf")]):
        with pytest.raises(ValueError):
            reports.save_camera_course(
                folder, session, marker, marker["clip_id"], invalid
            )
    with pytest.raises(ValueError, match="changed"):
        reports.save_camera_course(folder, session, marker, uuid4().hex, [1, 6])
    other = dict(marker, clip_id=uuid4().hex)
    assert not reports.report(store, session, other)["camera_course"]
    assert not reports.report(store, session, other)["camera"]["measures"]
    draft = dict(session, state="draft", capture_mode="wearables")
    assert reports.report(store, draft, marker)["report_mode"] == "camera"
    assert (
        reports.report(store, draft, marker)["decision"] == "Complete"
        and draft["state"] == "draft"
    )


def build_combined(walk):
    store, session, marker, folder = walk
    combined = dict(session, capture_mode="combined")
    reports.write(
        folder / "hardware_results.json", {"status": "pass", "provenance": "RECORDED"}
    )
    rows = [
        {
            "scope": "pass",
            "session_id": session["id"],
            "name": name,
            "source": "shank_insole",
            "n_strides": 8,
            "value": v,
        }
        for name, v in (
            ("stance_time_s", 0.72),
            ("swing_time_s", 0.39),
            ("cadence_steps_min", 107.1),
        )
    ]
    reports.write(
        folder / "variables.json",
        {
            "session_ids": [session["id"]],
            "participant": session["participant_id"],
            "leg": session["leg"],
            "visit_id": session["visit_id"],
            "visit_date": session["visit_date"],
            "measurements": rows,
        },
    )
    return combined


def test_unmatched_sources_and_failed_tracking_are_explicit(walk):
    store, session, marker, folder = walk
    combined = build_combined(walk)
    marker["pose_agreement"] = {
        "status": "available",
        "mae_deg": 2.2,
        "paired_frame_count": 40,
    }
    result = reports.report(store, combined, marker)
    assert result["decision"] == "Repeat" and not result["paired"]
    assert any("separately" in text for text in result["patient_summary"])
    assert (
        "pose_agreement_mae_deg" not in interpretation.evidence(result)["measurements"]
    )
    marker["sync_status"] = "passed"
    result = reports.report(store, combined, marker)
    assert result["paired"][0]["mae_deg"] == 2.2
    assert (
        interpretation.evidence(result)["measurements"]["pose_agreement_mae_deg"][
            "sample_count"
        ]
        == 40
    )
    marker["pose"]["status"] = "insufficient"
    no_pose = reports.report(store, session, marker)
    assert no_pose["decision"] == "Withheld" and not no_pose["camera"]["measures"]


def selection():
    return {
        "findings": [
            {
                "operation": "bilateral_difference",
                "first": "camera_left_step_time_s",
                "second": "camera_right_step_time_s",
                "relation": "less",
            },
            {
                "operation": "stance_vs_swing",
                "first": "stance_time_s",
                "second": "swing_time_s",
                "relation": "greater",
            },
        ]
    }


def test_ai_calculates_checked_observations_and_invalidates_changed_measurements(
    walk, monkeypatch
):
    store, session, marker, folder = walk
    combined = build_combined(walk)
    result = reports.report(store, combined, marker)
    monkeypatch.setenv("OPENAI_API_KEY", "test-only-key")
    calls = []

    encode = json.dumps

    def api_post(url, *, json, headers, timeout):
        payload = json
        calls.append(payload)
        sent = payload["input"]
        for private in (
            "PRIVATE_HISTORY",
            "P0041",
            "WALK_PRIVATE",
            "VTEST",
            marker["clip_id"],
            "test-only-key",
            "video_time_s",
        ):
            assert private not in sent
        assert '"value": 0.49' in sent and '"value": 0.72' in sent
        assert "insufficient_cues" in sent
        assert payload["store"] is False and payload["text"]["format"]["strict"] is True
        body = {
            "status": "completed",
            "output": [
                {"content": [{"type": "output_text", "text": encode(selection())}]}
            ],
        }
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: body)

    monkeypatch.setattr(integrations.httpx, "post", api_post)
    with pytest.raises(ValueError, match="permission"):
        integrations.ai_reading_guide(result, folder, consent_ai=False)
    assert not calls
    ai = integrations.ai_reading_guide(result, folder, consent_ai=True)
    assert (
        len(calls) == 1
        and "right took 0.12 s longer" in ai["sentences"][0]
        and "0.33 s longer on the ground" in ai["sentences"][1]
    )
    assert "independently" in ai["sentences"][-1]
    assert reports.report(store, combined, marker)["ai_interpretation"] == ai
    assert (
        integrations.ai_reading_guide(result, folder, consent_ai=True) == ai
        and len(calls) == 1
    )
    marker["pose"]["measures"][0]["value"] = 0.53
    assert reports.report(store, combined, marker)["ai_interpretation"] is None


def test_invalid_ai_conclusions_are_never_saved_or_shown(walk, monkeypatch):
    store, session, marker, folder = walk
    result = reports.report(store, build_combined(walk), marker)
    monkeypatch.setenv("OPENAI_API_KEY", "test-only-key")
    responses = [
        {
            "status": "completed",
            "output": [{"content": [{"type": "refusal", "refusal": "Declined"}]}],
        },
        {"status": "incomplete", "output": []},
    ]
    for change in (
        {"relation": "greater"},
        {"first": "predicted_age"},
        {"second": "stance_time_s"},
        {"diagnosis": "OA"},
    ):
        doc = selection()
        doc["findings"][0].update(change)
        responses.append(
            {
                "status": "completed",
                "output": [
                    {"content": [{"type": "output_text", "text": json.dumps(doc)}]}
                ],
            }
        )
    for body in responses:
        monkeypatch.setattr(
            integrations.httpx,
            "post",
            lambda *a, **k: SimpleNamespace(
                json=lambda: body, raise_for_status=lambda: None
            ),
        )
        with pytest.raises(ValueError):
            integrations.ai_reading_guide(result, folder, consent_ai=True)
        assert not (folder / "ai_interpretation.json").exists()
    result["provenance"] = "SIMULATED"
    with pytest.raises(ValueError, match="recorded"):
        integrations.ai_reading_guide(result, folder, consent_ai=True)


def test_reviewed_angles_are_bound_to_one_walker_and_selected_frames(walk):
    store, session, marker, folder = walk
    version = marker["annotation_version_id"] = uuid4().hex
    clip = folder / "camera_markers" / marker["clip_id"]
    points = {k: {"reviewed": True} for k in ("hip", "knee", "ankle")}
    reports.write(
        clip / "annotations" / f"{version}.json",
        {
            "session_id": session["id"],
            "instrumented_leg": "left",
            "clip_id": marker["clip_id"],
            "version_id": version,
            "facing": "left",
            "frames": [
                {"frame": 3, "knee_flexion_deg": 76.0, "points": points},
                {"frame": 22, "knee_flexion_deg": 19.0, "points": points},
                {"frame": 25, "knee_flexion_deg": 11.0, "points": {}},
            ],
        },
    )
    marker["pose"].update(status="partial", first_frame=10, last_frame=45, measures=[])
    r = reports.report(store, session, marker)
    assert all(
        row["value"] == 19 and row["n_observations"] == 1
        for row in r["camera"]["reviewed"]
    )
    assert "reviewed_knee_min_deg" in interpretation.evidence(r)["measurements"]
    marker["pose"]["ambiguous_frames"] = 2
    assert not reports.report(store, session, marker)["camera"]["reviewed"]


def test_operator_kinematics_keeps_units_counts_and_missing_values(walk):
    store, session, marker, _ = walk
    row = {
        "side": "left",
        "joint": "knee",
        "angle_p05_deg": 6.5,
        "angle_p95_deg": 36.5,
        "angle_frames": 125,
        "velocity_frames": 99,
        "acceleration_frames": 1,
        "angular_speed_p95_deg_s": 151.3,
        "angular_acceleration_p95_deg_s2": None,
    }
    marker["pose"]["joint_kinematics"] = [
        row,
        dict(row, joint="shoulder", angle_p95_deg=float("nan")),
        dict(row, side="invalid"),
        dict(row, joint="hip", angle_frames=300),
        dict(row, joint="elbow", angular_acceleration_p95_deg_s2=-5),
    ]
    result = reports.report(store, session, marker)
    rows = result["camera"]["joint_kinematics"]
    assert [r["joint"] for r in rows] == ["knee", "elbow"]
    assert rows[0] == row and rows[1]["angular_acceleration_p95_deg_s2"] is None
    assert "151.3" not in json.dumps(interpretation.evidence(result))
    marker["pose"]["ambiguous_frames"] = 1
    assert not reports.report(store, session, marker)["camera"]["joint_kinematics"]
