"""Temporary release fixtures for the real authenticated session API."""

import csv
from io import BytesIO
import json
import math
from zipfile import ZipFile

from fastapi.testclient import TestClient
import pytest

from backend import capture, integrations, reports
from backend.app import create_app
from backend.engine import kneesense_ble_adapter as wire

PODS = {"KS-THIGH": "fixture-thigh", "KS-SHANK": "fixture-shank"}
ORIGIN_NS = 1_700_000_000_000_000_000
AXES = {
    "accel_sin_axis": "+x", "accel_cos_axis": "+z", "gyro_axis": "+y",
    "accel_range_g": 8, "gyro_range_dps": 2000,
    "accel_counts_per_g": 4096, "gyro_counts_per_dps": 16.384,
}
LOGIN = {"name": "Fixture operator", "password": "fixture-password"}


class LocalFirestore:
    def __init__(self, path="", commits=None):
        self.path = path
        self.commits = [] if commits is None else commits

    def collection(self, name):
        return LocalFirestore(f"{self.path}/{name}".lstrip("/"), self.commits)

    document = collection

    def batch(self):
        pending = {}

        class Write:
            def set(self, ref, body):
                pending[ref.path] = body

            def commit(_, timeout):
                assert timeout > 0
                self.commits.append(pending)

        return Write()


def motion_rows(role, angles, taps, walking):
    thigh = role == "KS-THIGH"
    for i, angle in enumerate(angles):
        radians = math.radians(angle if thigh else 0)
        magnitude = 5800 if i in taps else 4096
        speed = 100 * (angle - angles[max(0, i - 1)]) if thigh else 0
        sample = {
            "t_dev_us": ((wire.WRAP - 500_000) if thigh else 8_000_000) + i * 10_000,
            "ax": round(magnitude * math.sin(radians)), "ay": 0, "az": round(magnitude * math.cos(radians)),
            "gx": 0, "gy": round(speed * AXES["gyro_counts_per_dps"]), "gz": 0,
        }
        if not thigh:
            loaded = walking and 8 <= i / 100 < 21 and i % 100 < 60
            sample.update(dict.fromkeys(wire.FSR, 870 if loaded else 110))
        yield sample


def saved_streams(folder, sid, angles, taps, *, walking=False):
    decoder = wire.Decoder()
    first_packets = []
    for role in PODS:
        with (folder / f"{role}_raw.csv").open("w", newline="", encoding="utf-8") as target:
            writer = csv.DictWriter(target, fieldnames=capture.logger.RAW_FIELDS)
            writer.writeheader()
            source = list(motion_rows(role, angles, taps, walking))
            for seq in range(0, len(source), 8):
                packet = wire.encode(role, seq, source[seq:seq + 8])
                batch = decoder.decode(role, packet)
                received = ORIGIN_NS + batch[-1]["seq"] * 10_000_000
                writer.writerows(dict(row, t_host_ns=received) for row in batch)
                if seq == 0:
                    first_packets.append({"role": role, "hex": packet.hex(), "received_ns": str(received)})
    (folder / "packets.jsonl").write_text(
        "".join(json.dumps(packet) + "\n" for packet in first_packets), encoding="utf-8",
    )
    counters = {"samples": len(angles), "invalid": 0, "non_increasing_sequences": 0}
    reports.write(folder / "capture_status.json", {"status": "complete", "pods": dict.fromkeys(PODS, counters)})
    pod = {
        "sample_count": len(angles), "sample_rate_hz": 100, "lost_samples": 0,
        "invalid_packets_or_rows": 0, "flags": [],
        "firmware_flagged_packets": dict.fromkeys(("LATE", "IMU_ERROR", "OVERFLOW"), 0),
    }
    reports.write(folder / "bench_summary.json", {
        "session_id": sid, "acquisition_status": "pass", "pods": dict.fromkeys(PODS, pod),
    })


class FixtureHub:
    """Synthetic transport with real decoded rows. Nothing calls a radio."""

    def __init__(self):
        self.runs = {}

    async def start(self, folder, session, addresses):
        assert addresses == PODS
        reports.write(folder / "session.json", capture._metadata(session))
        reports.write(folder / "devices.json", {"roles": {role: {"address": addr} for role, addr in addresses.items()}})
        self.runs[session["id"]] = (folder, session, "recording")

    async def stop(self, sid):
        folder, session, _ = self.runs[sid]
        self.runs[sid] = (folder, session, "stopped")

    def snapshot(self, sid):
        return {"state": self.runs[sid][2] if sid in self.runs else "idle"}

    def finish(self, sid):
        folder, session, state = self.runs[sid]
        assert state == "recording"
        protocol = session["protocol"]
        # These are synthetic report inputs in a temporary workspace. The recorded
        # branch is needed to exercise real preflight/cloud gates with local doubles.
        evidence = {"status": "pass", "provenance": "RECORDED", "checks": []}
        if protocol == "bench":
            evidence["checks"] = [
                {"name": f"{site} press and release", "status": "pass",
                 "baseline_counts": 110 + i, "held_counts": 870 + i, "noise_span_counts": 10}
                for i, site in enumerate(("heel", "mt1", "mt5", "toe"))
            ]
        elif protocol == "sync":
            reports.write(folder / "quality.json", {"sync": {"max_residual_ms": 0.7, "bench": {"shank_lag_ms": 0}}})
        elif protocol == "rig":
            angles, cues = [], []
            prior, elapsed = 0, 0
            for phase, duration, _ in capture._phases("rig", 200):
                target = int(phase.split("_")[1]) if phase.startswith("position_") else prior
                angles.extend(prior + (target - prior) * (i + 1) / (duration * 100) for i in range(duration * 100))
                cues.append({"key": phase, "start_host_ns": ORIGIN_NS + elapsed * 10**9,
                             "end_host_ns": ORIGIN_NS + (elapsed + duration) * 10**9})
                prior, elapsed = target, elapsed + duration
            saved_streams(folder, sid, angles, {325, 425, 525, 19425, 19525, 19625})
            quality = capture.align.process(folder)
            reports.write(folder / "cues.json", cues)
            reports.write(folder / "rig_form.json", capture._rig_form(folder, quality, cues))
            evidence["status"] = "review"
        else:
            angles = [
                18 * (1 - math.cos(2 * math.pi * (i / 100 - 8))) if 8 <= i / 100 < 21 else 0
                for i in range(3000)
            ]
            saved_streams(folder, sid, angles, {300, 400, 500, 2500, 2600, 2700}, walking=True)
            evidence["status"] = "review"
        reports.write(folder / "hardware_results.json", evidence)
        self.runs[sid] = (folder, session, "complete")


def expect(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def new_capture(client, hub, protocol, **session):
    created = expect(client.post("/api/sessions", json={"protocol": protocol, **session}), 201)
    sid = created["id"]
    inputs = {"addresses": PODS} if protocol not in ("walk", "flexion") else {
        "standing_goniometer_deg": -4, "goniometer_same_zero_pose": True,
    }
    assert expect(client.post(f"/api/sessions/{sid}/start", json=inputs))["state"] == "recording"
    assert expect(client.get(f"/api/sessions/{sid}/live"))["state"] == "recording"
    hub.finish(sid)
    assert expect(client.get(f"/api/sessions/{sid}"))["state"] == "complete"
    return sid


def walking_report(client, sid, elapsed):
    response = client.post(f"/api/sessions/{sid}/analyze", json={
        "walking_interval_s": [8.1, 20.9],
        "course": {"distance_m": 10, "pace": "comfortable", "timing_source": "course_stopwatch", "elapsed_s": elapsed},
        # Editable analysis inputs must never replace the saved equipment calibration.
        "fsr_thresholds": {"heel": {"on": 4095, "off": 4094}}, "calibration": {"thigh": {"gyro_axis": "+z"}},
    })
    return {row["key"]: row for row in expect(response)["measures"]}


def test_two_participant_release_workflow(tmp_path, monkeypatch):
    cloud = LocalFirestore()
    monkeypatch.setattr(integrations, "cloud_available", lambda: True)
    monkeypatch.setattr(integrations, "firestore_client", lambda: cloud)
    hub = FixtureHub()
    with TestClient(create_app(tmp_path, hub)) as client:
        assert expect(client.get("/api/status"))["setup_required"]
        expect(client.get("/api/participants"), 401)
        setup = client.post("/api/auth/setup", json=LOGIN)
        expect(setup)
        assert "httponly" in setup.headers["set-cookie"].lower() and "samesite=strict" in setup.headers["set-cookie"].lower()
        expect(client.post("/api/auth/setup", json=LOGIN), 409)
        expect(client.post("/api/participants", json={"id": "P01", "consent": False}), 422)
        for code, allowed in (("P01", True), ("P02", False)):
            expect(client.post("/api/participants", json={
                "id": code, "consent": True, "consent_video": allowed, "consent_cloud": allowed,
            }), 201)

        bench = new_capture(client, hub, "bench")
        sync = new_capture(client, hub, "sync")
        profile_request = {"bench_id": bench, "sync_id": sync}
        timing = expect(client.post("/api/preflight", json=profile_request))["active"]
        assert timing["scope"] == "timing" and timing["calibration"] is None
        assert timing["fsr_thresholds"]["heel"] == {"off": 186, "on": 262}

        common = {"leg": "right", "visit_id": "V1", "visit_date": "2026-12-13", "duration_s": 30}
        timing_id = new_capture(client, hub, "walk", participant_id="P01", trial=1, **common)
        no_angles = walking_report(client, timing_id, 8)
        assert no_angles["walk_speed_m_s"]["value"] == pytest.approx(1.25)
        assert no_angles["stride_time_s"]["value"] == pytest.approx(1.0)
        assert no_angles["stride_knee_rom_deg"]["value"] is None
        assert no_angles["late_stance_min_knee_flexion_deg"]["value"] is None

        rig = new_capture(client, hub, "rig")
        form = expect(client.get(f"/api/sessions/{rig}/rig-form"))
        assert form["zero_interval"] and len(form["windows"]) == 15
        for hold in form["windows"]:
            hold["reference_deg"] = hold["nominal_deg"] + 0.2
        confirmed = expect(client.post(f"/api/sessions/{rig}/rig", json={
            **form, "calibration": {"thigh": AXES, "shank": AXES},
        }))
        assert (confirmed["rig_validation"] or {}).get("passed"), confirmed["checks"]
        assert confirmed["rig_validation"]["mean_absolute_error_deg"] == pytest.approx(0.2, abs=0.03)
        calibrated = expect(client.post("/api/preflight", json={**profile_request, "rig_id": rig}))["active"]
        assert calibrated["scope"] == "angles_and_timing"
        saved_axes = calibrated["calibration"]
        assert saved_axes["thigh"] == AXES and saved_axes["shank"] == AXES
        assert saved_axes["estimator"] == confirmed["rig_validation"]["selected_estimator"]
        assert saved_axes["rig_selection"]["session_id"] == rig
        assert saved_axes["rig_selection"]["status"] == "pass"
        expect(client.post("/api/auth/logout", json={}))
        expect(client.get("/api/preflight"), 401)

    with TestClient(create_app(tmp_path, hub)) as client:
        assert not expect(client.get("/api/status"))["setup_required"]
        expect(client.post("/api/auth/login", json={**LOGIN, "password": "wrong-password"}), 401)
        expect(client.post("/api/auth/login", json=LOGIN))
        assert expect(client.get("/api/preflight"))["active"] == calibrated
        assert expect(client.get(f"/api/sessions/{timing_id}/inputs"))["calibration"] is None

        angle_id = new_capture(client, hub, "walk", participant_id="P02", trial=2, **common)
        with_angles = walking_report(client, angle_id, 10)
        assert with_angles["walk_speed_m_s"]["value"] == pytest.approx(1.0)
        assert with_angles["stride_knee_rom_deg"]["value"] == pytest.approx(36, abs=0.5)
        assert with_angles["late_stance_min_knee_flexion_deg"]["value"] is not None
        assert expect(client.get(f"/api/sessions/{angle_id}/inputs"))["calibration"] == calibrated["calibration"]

        expect(client.get(f"/api/sessions/{angle_id}/markers"), 403)
        expect(client.post(f"/api/sessions/{angle_id}/markers/clip", content=b"fake"), 403)
        assert not (tmp_path / "sessions" / angle_id / "camera_markers").exists()
        marker_catalog = expect(client.get(f"/api/sessions/{timing_id}/markers"))
        assert marker_catalog["clips"] == [] and marker_catalog["shank_elapsed_max_s"] == pytest.approx(29.99)

        compare = expect(client.get("/api/compare", params={"first": timing_id, "second": angle_id}))
        assert compare["kind"] == "between_participants"
        assert "cannot" in compare["note"] and "OA probability" in compare["note"]
        deltas = {row["key"]: row["delta"] for row in compare["rows"]}
        assert deltas["walk_speed_m_s"] == pytest.approx(-0.25)
        assert deltas["stride_knee_rom_deg"] is None
        for code, sid in (("P01", timing_id), ("P02", angle_id)):
            visits = expect(client.get("/api/visits", params={"participant_id": code}))
            assert len(visits) == 1 and visits[0]["session_ids"] == [sid] and visits[0]["mean_speed"] is None
        for missing in ("", "P99"):
            expect(client.get("/api/visits", params={"participant_id": missing}), 404)

        cloud_result = expect(client.post(f"/api/sessions/{timing_id}/cloud", json={}))
        expect(client.post(f"/api/sessions/{angle_id}/cloud", json={}), 422)
        assert len(cloud.commits) == 1
        document = cloud.commits[0][cloud_result["path"]]
        assert document["session_id"] == timing_id and document["participant_id"] == "P01"
        assert not {"raw", "video", "notes", "patient_summary", "risk", "oa_probability"} & document.keys()
        assert next(row["value"] for row in document["measurements"] if row["key"] == "walk_speed_m_s") == 1.25

        exported = client.get(f"/api/sessions/{angle_id}/export")
        assert exported.status_code == 200
        with ZipFile(BytesIO(exported.content)) as archive:
            assert "knee_angle.csv" in archive.namelist()
            assert not any("camera_markers" in name for name in archive.namelist())
            first = json.loads(archive.read("packets.jsonl").splitlines()[0])
            packet = wire.Decoder().decode(first["role"], bytes.fromhex(first["hex"]))
            assert len(packet) == 8 and first["received_ns"].isdigit()

        folder = tmp_path / "sessions" / timing_id
        result = reports.read(folder / "hardware_results.json")
        reports.write(folder / "hardware_results.json", dict(result, provenance="SIMULATED"))
        expect(client.post(f"/api/sessions/{timing_id}/cloud", json={}), 422)
        expect(client.get("/api/compare", params={"first": timing_id, "second": angle_id}), 422)
        assert len(cloud.commits) == 1
