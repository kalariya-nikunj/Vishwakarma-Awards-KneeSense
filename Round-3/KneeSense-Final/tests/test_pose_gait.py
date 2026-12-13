"""Known 2D geometry, incomplete video and local model regression checks."""

import itertools
import json
from fractions import Fraction
from types import SimpleNamespace

import av
import numpy as np
import pytest

from backend import pose_gait as engine


def synthetic_walk(times, direction=1, moving=True):
    width, height = 900, 350
    arr = np.full((len(times), 2, len(engine.NAMES), 3), np.nan)
    for side in range(2):
        shift = (80 * times if moving else np.zeros(len(times))) * direction
        hip = np.column_stack(
            (shift + (45 if direction == 1 else 850), np.full(len(times), 152.0))
        )
        swing = np.cos(2 * np.pi * (times - 0.25 - 0.5 * side)) * direction
        placements = {
            "hip": hip,
            "knee": hip + np.column_stack((10 * swing, np.full(len(times), 70.0))),
            "ankle": hip + np.column_stack((25 * swing, np.full(len(times), 125.0))),
            "heel": hip
            + np.column_stack((25 * swing - 5 * direction, np.full(len(times), 130.0))),
            "toe": hip
            + np.column_stack(
                (25 * swing + 12 * direction, np.full(len(times), 131.0))
            ),
            "shoulder": hip + (0, -88),
            "elbow": hip + (0, -44),
            "wrist": hip + (0, -5),
        }
        for joint, xy in placements.items():
            arr[:, side, engine.INDEX[joint], :2] = xy / [width, height]
            arr[:, side, engine.INDEX[joint], 2] = 0.95
    return arr, width, height


def test_projected_angles_directions_and_nonuniform_quadratic_rates():
    times = np.arange(90) / 30 + np.sin(np.arange(90)) * 0.0012
    points, width, height = synthetic_walk(times)
    hip_index, knee_index, ankle_index = [
        engine.INDEX[k] for k in ("hip", "knee", "ankle")
    ]
    hip = points[:, 0, hip_index, :2] * [width, height]
    knee = hip + [0, 55]
    expected = 10 + 20 * times + 7 * times**2
    theta = np.deg2rad(expected)
    points[:, 0, knee_index, :2] = knee / [width, height]
    points[:, 0, ankle_index, :2] = (
        knee + 44 * np.column_stack((np.sin(theta), np.cos(theta)))
    ) / [width, height]
    points[40, 0, ankle_index] = np.nan
    _, segments, joints = engine._kinematics(points, times, width, height)
    assert segments["thigh"][25, 0] == pytest.approx([-90, 0])
    assert segments["shank"][25, 0] == pytest.approx([-90 + expected[25], expected[25]])
    assert joints["knee"][25, 0] == pytest.approx(
        [expected[25], 20 + 14 * times[25], 14]
    )
    assert np.isnan(joints["knee"][40, 0]).all()
    assert np.isnan(joints["knee"][39, 0, 1:]).all()
    assert np.isnan(joints["knee"][41, 0, 1:]).all()
    assert np.isnan(joints["knee"][0, 0, 1:]).all()
    assert joints["shoulder"][25, 0, 0] == pytest.approx(0)
    assert joints["elbow"][25, 0, 0] == pytest.approx(0)


@pytest.mark.parametrize("direction", [-1, 1])
def test_camera_gait_events_require_overground_alternating_steps(direction):
    times = np.arange(361) / 60
    points, w, h = synthetic_walk(times, direction=direction)
    measures, events = engine._gait(points[..., :2] * [w, h], times)
    lookup = {m["key"]: m for m in measures}
    assert len(events) >= 9
    assert all(a["side"] != b["side"] for a, b in itertools.pairwise(events))
    # A flat peak of a discrete three-frame median can move its midpoint by one frame.
    assert lookup["camera_cadence_steps_min"]["value"] == pytest.approx(120, abs=1)
    assert lookup["camera_right_step_time_s"]["value"] == pytest.approx(0.5, abs=1 / 60)
    assert lookup["camera_left_stride_time_s"]["value"] == pytest.approx(1, abs=1 / 60)
    assert abs(lookup["camera_step_time_asymmetry_pct"]["value"]) < 2
    still, _, _ = synthetic_walk(times, direction=direction, moving=False)
    assert engine._gait(still[..., :2] * [w, h], times) == ([], [])
    points[:, 1, engine.INDEX["heel"]] = np.nan
    unilateral, contacts = engine._gait(points[..., :2] * [w, h], times)
    assert [row["key"] for row in unilateral] == ["camera_left_stride_time_s"]
    assert unilateral[0]["value"] == pytest.approx(1, abs=1 / 60) and len(contacts) >= 3
    assert all(c["side"] == "left" for c in contacts)
    # The remaining foot must traverse a full cycle; a cluster of forward jitters cannot form strides.
    points[:, 0, engine.INDEX["heel"], 0] += 0.15 * direction
    assert engine._gait(points[..., :2] * [w, h], times) == ([], [])


def test_joint_report_quantiles_use_magnitudes_and_withhold_sparse_rates():
    times = np.arange(40) / 20
    angle = 120 - 10 * times - 2 * times**2
    two_sides = np.column_stack((angle, np.full(len(times), np.nan)))
    curve = engine._joint_curve(times, two_sides)
    arcs, rows = engine._joint_summaries({"knee": curve}, times)
    assert len(arcs) == len(rows) == 1 and rows[0]["side"] == "left"
    row = rows[0]
    supported_times = times[2:-2]
    assert row["angle_p05_deg"] == pytest.approx(np.percentile(angle, 5))
    assert row["angle_p95_deg"] == pytest.approx(np.percentile(angle, 95))
    assert row["angular_speed_p95_deg_s"] == pytest.approx(
        np.percentile(10 + 4 * supported_times, 95)
    )
    assert row["angular_acceleration_p95_deg_s2"] == pytest.approx(4)
    assert row["velocity_frames"] == row["acceleration_frames"] == len(supported_times)
    # The joint angle remains observable at 5 Hz, without enough samples for a centred fit.
    slow_times = np.arange(15) / 5
    slow = np.column_stack((15 * slow_times, np.full(len(slow_times), np.nan)))
    _, rows = engine._joint_summaries(
        {"hip": engine._joint_curve(slow_times, slow)}, slow_times
    )
    assert rows[0]["angle_frames"] == 15
    assert (
        rows[0]["angular_speed_p95_deg_s"] is None
        and rows[0]["angular_acceleration_p95_deg_s2"] is None
    )
    assert rows[0]["velocity_frames"] == rows[0]["acceleration_frames"] == 0


def test_landmarks_reject_occlusion_and_multiple_subjects():
    joint = SimpleNamespace(x=0.2, y=0.3, visibility=0.93, presence=0.92)
    one = [joint] * 33
    one[26] = SimpleNamespace(x=0.2, y=0.3, visibility=0.35, presence=0.9)
    one[11] = SimpleNamespace(x=1.05, y=0.3, visibility=0.99, presence=0.99)
    points = engine._coordinates(SimpleNamespace(pose_landmarks=[one]))
    assert points[0, engine.INDEX["knee"], 2] == pytest.approx(0.92)
    assert np.isnan(points[1, engine.INDEX["knee"]]).all()
    assert np.isnan(points[0, engine.INDEX["shoulder"]]).all()
    assert np.isnan(
        engine._coordinates(SimpleNamespace(pose_landmarks=[one, one]))
    ).all()


def test_progression_metrics_pagination_and_ambiguous_identity(tmp_path, monkeypatch):
    times = np.arange(210) / 30
    points, w, h = synthetic_walk(times)
    counts = np.ones(len(times), dtype=np.uint8)
    clip = {
        "id": "synthetic-check",
        "provenance": "SIMULATED",
        "width": w,
        "height": h,
        "frame_times_s": times.tolist(),
    }
    monkeypatch.setattr(
        engine, "_infer_video", lambda _path, _times: (points, counts, w, h)
    )
    report = engine.analyze_clip(tmp_path, clip)
    assert report["status"] == "ready" and report["provenance"] == "SIMULATED"
    assert (tmp_path / "pose_report.json").is_file()
    data = json.loads((tmp_path / "pose_tracks.json").read_bytes())
    assert engine.read_track_page(tmp_path, 77, 5)["frames"] == data["frames"][77:82]
    assert engine.read_track_page(tmp_path, 209, 5)["frames"] == data["frames"][-1:]
    assert engine.read_track_page(tmp_path, 210, 1)["frames"] == []
    assert data["frames"][79]["sides"]["left"]["joints"]["hip"]["angle_deg"] is not None
    assert report["knee_coverage_pct"] == {"left": 100.0, "right": 100.0}
    knee = next(
        row
        for row in report["joint_kinematics"]
        if row["joint"] == "knee" and row["side"] == "left"
    )
    assert (
        knee["angle_frames"] == len(times)
        and knee["velocity_frames"] < knee["angle_frames"]
    )
    assert (
        knee["angular_speed_p95_deg_s"] > 0
        and knee["angular_acceleration_p95_deg_s2"] > 0
    )
    assert data["frames"][79]["person_count"] == 1
    counts[100] = 2
    points[100] = np.nan
    ambiguous = engine.analyze_clip(tmp_path, clip)
    assert (
        ambiguous["ambiguous_frames"] == 1
        and ambiguous["events"] == []
        and ambiguous["measures"] == []
        and ambiguous["joint_kinematics"] == []
    )
    suggestion = ambiguous["suggested_interval"]
    assert (suggestion["first_frame"], suggestion["last_frame"]) == (101, 209)
    monkeypatch.setattr(
        engine,
        "_infer_video",
        lambda *_: pytest.fail("The stored clip was inferred a second time"),
    )
    interval = engine.summarize_interval(tmp_path, clip, **suggestion)
    assert interval["status"] == "ready" and interval["ambiguous_frames"] == 0
    assert interval["frame_count"] == 109 and interval["first_frame"] == 101
    window_knee = next(
        row
        for row in interval["joint_kinematics"]
        if row["joint"] == "knee" and row["side"] == "left"
    )
    assert window_knee["angle_frames"] == 109
    assert window_knee["velocity_frames"] == window_knee["acceleration_frames"] == 105
    assert interval["end_time_s"] == times[-1] and interval["provenance"] == "SIMULATED"
    assert all(
        event["frame"] >= 101 and event["time_s"] == times[event["frame"]]
        for event in interval["events"]
    )
    with pytest.raises(ValueError, match="more than one person"):
        engine.summarize_interval(tmp_path, clip, 50, 160)
    with pytest.raises(ValueError, match="start first"):
        engine.summarize_interval(tmp_path, clip, 10, 9)
    assert engine.summarize_interval(tmp_path, clip, 1, 3)["status"] == "insufficient"


def test_real_cpu_model_returns_no_person_on_blank_movie(tmp_path):
    with av.open(str(tmp_path / "preview.mp4"), "w") as out:
        stream = out.add_stream("libx264", rate=25)
        (
            stream.codec_context.width,
            stream.codec_context.height,
            stream.codec_context.pix_fmt,
        ) = 128, 96, "yuv420p"
        for i in range(15):
            image = np.zeros((96, 128, 3), np.uint8)
            frame = av.VideoFrame.from_ndarray(image, format="rgb24")
            frame.pts = i
            frame.time_base = Fraction(1, 25)
            out.mux(stream.encode(frame))
        out.mux(stream.encode())
    clip = {
        "id": "empty-test",
        "provenance": "SIMULATED",
        "width": 128,
        "height": 96,
        "frame_times_s": (np.arange(15) / 25).tolist(),
    }
    result = engine.analyze_clip(tmp_path, clip)
    assert (
        result["status"] == "insufficient"
        and result["detected_frames"] == 0
        and not result["measures"]
    )
    assert (
        engine.read_track_page(tmp_path, 0, 1)["frames"][0]["sides"]["right"]["joints"][
            "knee"
        ]["angle_deg"]
        is None
    )
