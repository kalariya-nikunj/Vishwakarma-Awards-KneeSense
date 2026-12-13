"""Synthetic checks for the combined recorder and physical video cue picker."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.camera_clock import recording_window, shank_cue_candidates
from backend.capture import CaptureHub, Run
from backend import markers


class CameraGateTests(unittest.IsolatedAsyncioTestCase):
    async def test_acknowledged_timeout_and_unrelated_sessions(self):
        with TemporaryDirectory() as tmp:
            hub = CaptureHub()
            run = Run(Path(tmp), {}, {}, camera_gate=asyncio.Event())
            hub._runs["A"] = run
            waiter = asyncio.create_task(hub._await_camera(run, timeout=.5))
            await asyncio.sleep(0)
            self.assertTrue(hub.snapshot("A")["camera_waiting"])
            self.assertFalse(run.accepting)
            with self.assertRaises(ValueError):
                hub.camera_ready("B")
            self.assertTrue(hub.camera_ready("A")["accepted"])
            await waiter
            self.assertEqual(run.camera_status, "camera_started")
            self.assertFalse(run.camera_waiting)
            self.assertTrue(hub.camera_ready("A")["accepted"])  # a retried HTTP acknowledgment
            run.camera_gate = asyncio.Event()
            await hub._await_camera(run, timeout=.01)
            self.assertEqual(run.camera_status, "camera_timeout_wearables_started")
            with self.assertRaises(ValueError):
                hub.camera_ready("A")


class CameraCueTests(unittest.TestCase):
    def test_actual_cues_keep_device_seconds_and_only_hint_at_webcam_frames(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            impacts = [3.0, 4.0, 5.0, 20.0, 21.0, 22.0]
            (folder / "quality.json").write_text(json.dumps({
                "sync": {"stomp_times_since_first_sample_s": {"KS-SHANK": impacts}}
            }))
            raw = "t_dev_us,t_host_ns\n" + "".join(
                f"{int((100+t)*1e6)},{int((700+t+.025)*1e9)}\n" for t in [0, *impacts])
            (folder / "KS-SHANK_raw.csv").write_text(raw)
            cues = shank_cue_candidates(folder)
            self.assertEqual([c["shank_elapsed_s"] for c in cues], impacts)
            self.assertEqual(cues[-1]["label"], "End impact 3")
            self.assertAlmostEqual(cues[0]["received_host_ms"], 703025)
            (folder / "quality.json").write_text('{"sync": {}}')
            self.assertEqual(shank_cue_candidates(folder), [])
        headers = {"x-kneesense-camera-start-ms": "700000", "x-kneesense-camera-stop-ms": "730000"}
        rec = recording_window(headers, {"last_frame_s": 29.93})
        self.assertFalse(rec["verified_alignment"])
        self.assertIsNone(recording_window(headers, {"last_frame_s": 12}))
        self.assertIsNone(recording_window({}, {"last_frame_s": 30}))

    def test_concurrent_and_retried_uploads_preserve_the_selected_clip(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            session = {"id": "fixture", "leg": "right", "consent_video": True, "simulated": True}
            app = FastAPI()
            app.include_router(markers.create_router(lambda sid: (session, folder)))
            client = TestClient(app)
            endpoint = "/api/sessions/fixture/markers/clip"
            first, second = uuid4().hex, uuid4().hex
            def upload(key, body):
                return client.post(endpoint, content=body, headers={"X-KneeSense-Upload-Id": key})
            metadata = {"width": 20, "height": 20, "frame_times_s": [0, 1],
                        "last_frame_s": 1, "frame_count": 2}
            barrier = Barrier(2)
            def simultaneous(_):
                barrier.wait(timeout=5)
                return dict(metadata)
            with patch.object(markers, "_prepare_clip", simultaneous), ThreadPoolExecutor(2) as pool:
                futures = [pool.submit(upload, first, b"SYNTHETIC A") for _ in range(2)]
                responses = [f.result() for f in futures]
                self.assertEqual([r.status_code for r in responses], [201, 201])
                self.assertEqual(responses[0].json(), responses[1].json())
            with patch.object(markers, "_prepare_clip", side_effect=lambda _: dict(metadata)):
                self.assertEqual(upload(second, b"SYNTHETIC B").status_code, 201)
            with patch.object(markers, "MAX_CLIPS", 2):
                self.assertEqual(upload(first, b"SYNTHETIC A").json()["id"], first)
                self.assertEqual(markers.report_clip(folder).name, second)
                self.assertEqual(upload(first, b"different contents").status_code, 409)
                self.assertEqual(upload("invalid-id", b"invalid").status_code, 422)
            self.assertEqual(len(list((folder / "camera_markers").glob("*/clip.json"))), 2)
