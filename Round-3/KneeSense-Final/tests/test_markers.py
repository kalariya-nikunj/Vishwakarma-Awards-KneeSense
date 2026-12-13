"""Integration of consent, buffered upload, presentation times and teammate tracking."""

from fractions import Fraction
import json
import math

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import pytest

from backend.markers import create_router, marker_summary

av = pytest.importorskip("av")
np = pytest.importorskip("numpy")
cv2 = pytest.importorskip("cv2")


@pytest.fixture
def camera_app(tmp_path):
    session = {"id": "fixture", "leg": "right", "simulated": True, "consent_video": True}
    folder = tmp_path / "local-session"
    folder.mkdir()
    (folder / "KS-SHANK_raw.csv").write_text(
        "seq,t_dev_us,t_host_ns\n0,5000000,85000\n1,10000000,23000\n", encoding="utf-8",
    )

    def resolve(identity):
        if identity != session["id"]:
            raise HTTPException(404)
        return session, folder

    app = FastAPI()
    app.include_router(create_router(resolve))
    return TestClient(app), session, folder, "/api/sessions/fixture/markers"


@pytest.fixture
def moving_clip(tmp_path):
    """Translate a small checker patch through variable presentation times."""
    path = tmp_path / "synthetic-motion.mp4"
    random = np.random.default_rng(11)
    texture = random.integers(22, 240, (23, 23, 1), dtype=np.uint8)
    with av.open(str(path), "w") as target:
        stream = target.add_stream("libx264", rate=20)
        stream.codec_context.width, stream.codec_context.height, stream.codec_context.pix_fmt = 192, 128, "yuv420p"
        stream.codec_context.time_base = Fraction(1, 90_000)
        stream.codec_context.gop_size = 10
        stream.codec_context.max_b_frames = 0
        for index in range(80):
            picture = np.full((128, 192, 3), 35, dtype=np.uint8)
            # The marker leaves the scene, so the track must stop automatically.
            if index < 61:
                picture[42:65, 22 + index:45 + index] = texture
            frame = av.VideoFrame.from_ndarray(picture, format="rgb24")
            frame.pts = 4_500 * index + (900 if index % 3 == 2 else 0)
            frame.time_base = Fraction(1, 90_000)
            target.mux(stream.encode(frame))
        target.mux(stream.encode())
    return path.read_bytes()


def upload(client, base, moving_clip):
    response = client.post(f"{base}/clip", content=moving_clip, headers={"Content-Type": "video/mp4"})
    assert response.status_code == 201, response.text
    return response.json()


def test_camera_clip_and_real_tracking(camera_app, moving_clip):
    client, session, folder, base = camera_app
    session["consent_video"] = False
    assert client.post(f"{base}/clip", content=moving_clip).status_code == 403
    assert not (folder / "camera_markers").exists()

    session["consent_video"] = True
    clip = upload(client, base, moving_clip)
    location = f"{base}/clip/{clip['id']}"
    assert clip["frame_count"] == 80
    assert clip["frame_times_s"][2] == pytest.approx(0.11)
    assert clip["frame_times_s"][3] == pytest.approx(0.15)
    assert not list(folder.glob("camera_markers/*/upload"))
    assert client.get(base).headers["cache-control"] == "private, no-store"
    assert client.get(f"{base}/clip/{clip['id']}/frame/80").status_code == 404
    frame = client.get(f"{location}/frame/47")
    assert frame.status_code == 200
    decoded = cv2.imdecode(np.frombuffer(frame.content, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    assert decoded.shape == (128, 192)
    assert decoded[42:65, 22 + 47:45 + 47].std() > 30
    assert client.get(f"{location}/video", headers={"Range": "bytes=0-49"}).status_code == 206
    assert frame.headers["cache-control"] == "private, no-store"

    response = client.post(
        f"{location}/track",
        json={"frame": 14, "marker": "knee", "x": (33 + 14) / 192, "y": 53 / 128, "frames_forward": 65},
    )
    assert response.status_code == 200, response.text
    values = response.json()["points"]
    assert values[0]["frame"] == 15
    assert values[-1]["frame"] == 60
    assert abs(values[-1]["x"] * 192 - (33 + 60)) < 1.5
    assert all(point["source"] == "optical_flow" and not point["reviewed"] for point in values)
    session["consent_video"] = False
    assert client.get(f"{location}/video").status_code == 403
    assert client.get(f"{location}/frame/0").status_code == 403


def test_annotations_versions_signed_angle_and_qc(camera_app, moving_clip):
    client, session, folder, base = camera_app
    clip = upload(client, base, moving_clip)
    location = f"{base}/clip/{clip['id']}/annotations"
    angle_points = {
        point: {"x": x, "y": y, "source": "manual", "reviewed": True}
        for point, (x, y) in {"hip": (0.5, 0.15), "knee": (0.5, 0.4), "ankle": (0.3, 0.65)}.items()
    }
    payload = {
        "facing": "right",
        "frames": [{"frame": 27, "points": angle_points}],
        "events": [{"frame": 27, "leg": "right", "kind": "heel_strike"}],
        "cues": [
            {"frame": 4, "shank_elapsed_s": 0.4, "label": "First tap"},
            {"frame": 75, "shank_elapsed_s": 3.95, "label": "Last tap"},
        ],
    }
    first = client.post(location, json=payload)
    assert first.status_code == 201, first.text
    original = first.json()
    assert original["provenance"] == "SIMULATED"
    assert original["session_id"] == session["id"]
    expected = math.degrees(math.atan2(0.2 * clip["width"], 0.25 * clip["height"]))
    assert original["frames"][0]["knee_flexion_deg"] == pytest.approx(expected)
    assert original["sync"]["status"] == "provisional"
    assert original["sync"]["max_residual_ms"] is None

    payload["facing"] = "left"
    payload["cues"].append({"frame": 40, "shank_elapsed_s": 2.2, "label": "Middle tap"})
    second = client.post(location, json=payload)
    assert second.status_code == 201, second.text
    latest = second.json()
    assert latest["frames"][0]["knee_flexion_deg"] == pytest.approx(-expected)
    assert latest["sync"]["status"] == "passed"
    assert latest["sync"]["offset_s"] == pytest.approx(0.2)
    assert latest["sync"]["camera_support_s"] == pytest.approx([0.2, 3.75])
    assert client.get(location).json()["version_ids"] == [latest["version_id"], original["version_id"]]
    historical = client.get(f"{location}/{original['version_id']}").json()
    assert historical["facing"] == "right"
    assert historical["sync"]["status"] == "provisional"
    export = client.get(f"{location}/{latest['version_id']}/schema-export")
    assert export.headers["content-disposition"].startswith("attachment;")
    markers = export.json()
    assert markers["schema_version"] == "1.0" and markers["method"] == "manual"
    assert markers["frames"][0]["points"]["hip"] == {"x_px": 0.5 * clip["width"], "y_px": 0.15 * clip["height"]}
    assert markers["frames"][0]["video_time_s"] == pytest.approx(1.35)
    assert len(markers["sync_cues"]) == 3

    payload["cues"][-1]["shank_elapsed_s"] = 2.8
    assert client.post(location, json=payload).json()["sync"]["status"] == "failed"
    payload["frames"][0]["frame"] = 1001
    assert client.post(location, json=payload).status_code == 422
    summary = marker_summary(folder)
    assert {key: summary[key] for key in ("clip_count", "annotation_version_count", "cue_count")} == {
        "clip_count": 1, "annotation_version_count": 3, "cue_count": 3,
    }


def test_agreement_uses_confirmed_standing_reference(camera_app, moving_clip):
    client, session, folder, base = camera_app
    # Model a recorded input for this numerical test. All pixels and wearable values are fabricated.
    session["simulated"] = False
    clip = upload(client, base, moving_clip)
    (folder / "quality.json").write_text(json.dumps({
        "knee_angle_usable": True, "sync": {"aligned_start_since_first_shank_sample_s": 0.5},
    }))
    (folder / "knee_angle.csv").write_text("t_s,knee_angle_deg\n1.04,7\n1.05,8\n1.06,9\n")
    reference = folder / "walking_analysis_inputs.json"
    reference.write_text(json.dumps({"standing_goniometer_deg": -5, "goniometer_same_zero_pose": False}))
    location = f"{base}/clip/{clip['id']}/annotations"
    saved = client.post(location, json={
        "facing": "right",
        "frames": [{"frame": 27, "points": {
            name: {"x": 0.5, "y": y, "source": "manual", "reviewed": True}
            for name, y in (("hip", 0.2), ("knee", 0.4), ("ankle", 0.6))
        }}],
        "cues": [{"frame": index, "shank_elapsed_s": seconds} for index, seconds in ((4, 0.4), (40, 2.2), (75, 3.95))],
    }).json()
    assert saved["agreement"]["status"] == "unavailable"
    reference.write_text(json.dumps({"standing_goniometer_deg": -5, "goniometer_same_zero_pose": True}))
    report = marker_summary(folder)["agreement"]
    assert report["paired_frame_count"] == 1
    assert report["mae_deg"] == pytest.approx(3.0)
