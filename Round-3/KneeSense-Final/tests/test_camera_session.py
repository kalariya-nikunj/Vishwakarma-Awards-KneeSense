"""Cross-source invariants at the actual HTTP entry points. All fixtures are synthetic."""

import time
from fractions import Fraction

import av
import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend import integrations, markers, pose_gait, reports
from backend.app import create_app


def wait_ready(client, base):
    for _ in range(160):
        state = client.get(base + "/pose").json()
        if state.get("state") == "ready":
            return state
        if state.get("state") == "error":
            pytest.fail(str(state))
        time.sleep(0.05)
    pytest.fail("The local job did not finish.")


def test_camera_upload_to_report_and_interval_recovery(tmp_path, monkeypatch):
    monkeypatch.setattr(integrations, "cloud_available", lambda: False)

    # Deterministic projection through the real uploader, frame index, kinematics and reports.
    def infer(path, times):
        count = len(times)
        values = np.full((count, 2, len(pose_gait.NAMES), 3), np.nan, dtype=np.float32)
        for i in range(count):
            for side in range(2):
                for name, xy in {
                    "hip": (0.45, 0.45),
                    "knee": (0.43, 0.65),
                    "ankle": (0.45 + 0.08 * np.sin(i * 0.2), 0.86),
                }.items():
                    values[i, side, pose_gait.INDEX[name]] = (*xy, 0.95)
        people = np.ones(count, dtype=np.uint8)
        people[5] = 2
        values[5] = np.nan
        return values, people, 160, 96

    monkeypatch.setattr(pose_gait, "_infer_video", infer)
    path = tmp_path / "fixture.mp4"
    with av.open(str(path), "w") as movie:
        st = movie.add_stream("libx264", rate=20)
        st.codec_context.width, st.codec_context.height = 160, 96
        st.codec_context.pix_fmt = "yuv420p"
        for i in range(65):
            frame = av.VideoFrame.from_ndarray(
                np.zeros((96, 160, 3), dtype=np.uint8), format="rgb24"
            )
            frame.pts, frame.time_base = i, Fraction(1, 20)
            movie.mux(st.encode(frame))
        movie.mux(st.encode())
    with TestClient(create_app(tmp_path / "private")) as client:
        assert (
            client.post(
                "/api/auth/setup",
                json={"name": "Fixture", "password": "local-test-only"},
            ).status_code
            == 200
        )
        for code, permission in (("P01", True), ("P02", False)):
            assert (
                client.post(
                    "/api/participants",
                    json={"id": code, "consent": True, "consent_video": permission},
                ).status_code
                == 201
            )
        body = {
            "participant_id": "P01",
            "leg": "right",
            "protocol": "walk",
            "capture_mode": "camera",
        }
        assert (
            client.post(
                "/api/sessions", json={**body, "participant_id": "P02"}
            ).status_code
            == 422
        )
        session = client.post("/api/sessions", json=body).json()
        base = "/api/sessions/" + session["id"]
        assert client.post(base + "/start", json={}).status_code == 409
        invalid = client.post(base + "/markers/live-pose", content=b"not an image")
        assert invalid.status_code == 422
        clip = client.post(base + "/markers/clip", content=path.read_bytes()).json()
        url = base + "/markers/clip/" + clip["id"]
        assert wait_ready(client, url)["report"]["ambiguous_frames"] == 1
        report = client.get(base + "/report").json()
        assert report["report_mode"] == "camera" and not report["camera"]["measures"]
        assert client.get(base).json()["state"] == "complete"
        assert client.get(url + "/pose/curve").json()["samples"] == []
        choice = {"first_frame": 10, "last_frame": 64, "single_walker_confirmed": True}
        assert (
            client.post(
                url + "/pose/interval",
                json={**choice, "single_walker_confirmed": False},
            ).status_code
            == 422
        )
        assert (
            client.post(
                url + "/pose/interval", json={**choice, "first_frame": 0}
            ).status_code
            == 422
        )
        result = client.post(url + "/pose/interval", json=choice)
        assert result.status_code == 200, result.text
        assert result.json()["report"]["frame_count"] == 55
        report = client.get(base + "/report").json()
        assert report["camera"]["measures"] and report["camera"]["last_frame"] == 64
        curve = client.get(
            url + "/pose/curve", params={"name": "knee", "quantity": "velocity_deg_s"}
        ).json()["samples"]
        assert curve[0][0] >= 0.5 and any(row[1] is not None for row in curve)
        assert (
            client.get(url + "/pose/frames?start=7&limit=5").json()["frames"][0][
                "frame"
            ]
            == 7
        )
        assert client.get(url + "/comparison").json()["status"] == "unavailable"
        assert client.get(base + "/export").status_code == 200
        assert (
            client.delete(url + "/pose/interval").json()["report"]["ambiguous_frames"]
            == 1
        )


def test_comparison_requires_verified_clocks_walking_window_and_real_samples(
    tmp_path, monkeypatch
):
    # Locally fabricated values exercise the recorded-data branch; never release as field evidence.
    folder = tmp_path
    loc = folder / "camera"
    loc.mkdir()
    doc = {
        "id": "matching",
        "instrumented_leg": "right",
        "provenance": "RECORDED",
        "frame_count": 7,
    }
    reports.write(loc / "pose_report.json", {"status": "ready"})
    (loc / "pose_tracks.json").write_text("{}")
    (folder / "KS-SHANK_raw.csv").write_text("t_dev_us\n0\n1000000\n")
    reports.write(
        folder / "quality.json",
        {
            "knee_angle_usable": True,
            "sync": {"aligned_start_since_first_shank_sample_s": 0.5},
        },
    )
    inputs = {
        "walking_interval_s": [0.51, 0.60],
        "goniometer_same_zero_pose": True,
        "standing_goniometer_deg": 10,
    }
    reports.write(folder / "walking_analysis_inputs.json", inputs)
    (folder / "knee_angle.csv").write_text(
        "t_s,knee_angle_deg\n0,-30\n.01,-30\n.02,-30\n.03,-30\n.10,-30\n"
    )
    rows = [
        {
            "frame": i,
            "time_s": i * 0.01,
            "sides": {"right": {"joints": {"knee": {"angle_deg": 23}}}},
        }
        for i in range(7)
    ]
    monkeypatch.setattr(pose_gait, "read_track_page", lambda *_: {"frames": rows})
    sync = {
        "status": "passed",
        "slope": 1,
        "offset_s": 0.5,
        "camera_support_s": [0, 0.05],
    }
    assert (
        markers._pose_comparison(
            folder, loc, doc, {**sync, "status": "provisional"}, "v"
        )["status"]
        == "unavailable"
    )
    r = markers._pose_comparison(folder, loc, doc, sync, "v")
    assert r["paired_frame_count"] == 3 and r["mae_deg"] == pytest.approx(3)
    reports.write(
        folder / "walking_analysis_inputs.json",
        {**inputs, "goniometer_same_zero_pose": False},
    )
    assert (
        markers._pose_comparison(folder, loc, doc, sync, "v")["status"] == "unavailable"
    )


def test_running_workstation_accepts_memory_only_ai_key(monkeypatch):
    from pathlib import Path
    from tempfile import TemporaryDirectory

    from backend import ai_key

    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setattr(integrations, "cloud_available", lambda: False)
    with TemporaryDirectory(prefix="ks-key-") as short_path:
        home = Path(short_path)
        with TestClient(create_app(home)) as client:
            assert client.get("/api/status").json()["ai_enabled"] is False
            entry = home / ai_key.SOCKET_NAME
            assert entry.is_socket() and entry.stat().st_mode & 0o777 == 0o600
            assert ai_key.notify_running(home, "invalid value") == 2
            assert ai_key.notify_running(home, "local-test-value") == 0
            assert client.get("/api/status").json()["ai_enabled"] is True
            assert b"local-test-value" not in client.get("/api/status").content
        assert not entry.exists()
        assert ai_key.notify_running(home, "local-test-value") == 3
        for file in home.iterdir():
            if file.is_file():
                assert b"local-test-value" not in file.read_bytes()
