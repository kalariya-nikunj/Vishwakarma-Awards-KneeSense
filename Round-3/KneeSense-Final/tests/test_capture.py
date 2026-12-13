"""Protocol-level checks. The mock radio and its generated data are simulation only."""
import asyncio
import csv
import json
import math
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from backend import capture
from backend.engine import bench_response, kneesense_ble_adapter as wire


class MockRadio:
    def __init__(self, *, fault=False, pattern=False, missing=False, silent=False, disconnect=False):
        self.pods = {r: SimpleNamespace(name=r, address=f"addr-{r}") for r in capture.ROLES}
        self.scans = 0
        self.clients = []
        self.fault, self.pattern, self.missing, self.silent = fault, pattern, missing, silent
        self.disconnect = disconnect
        self.BleakScanner = SimpleNamespace(discover=self.discover)
        self.BleakClient = self.client

    async def discover(self, *, timeout, return_adv):
        self.scans += 1
        return {p.address: (p, SimpleNamespace(local_name=r))
                for r, p in self.pods.items() if not self.missing or r != "KS-SHANK"}

    def client(self, pod, disconnected_callback, timeout):
        client = MockClient(self, pod, disconnected_callback)
        self.clients.append(client)
        return client


class MockClient:
    def __init__(self, radio, pod, disconnected):
        self.radio, self.pod, self.disconnected = radio, pod, disconnected
        self.services = SimpleNamespace(get_service=self.service)
        self.stream = None

    def service(self, uuid):
        if uuid == wire.SERVICE_UUID:
            return SimpleNamespace(get_characteristic=lambda u: SimpleNamespace(properties=["notify"]) if u == wire.DATA_UUID else None)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        if self.stream:
            self.stream.cancel()
            await asyncio.gather(self.stream, return_exceptions=True)
        await asyncio.sleep(.02)  # Bluetooth cleanup must not extend the final operator cue.
        self.disconnected(self)

    async def start_notify(self, uuid, notify):
        assert uuid == wire.DATA_UUID
        self.stream = asyncio.create_task(self.feed(notify))

    async def feed(self, notify):
        role = self.pod.name
        seq = 32 if role == "KS-THIGH" else 200
        tick = 0
        while True:
            await asyncio.sleep(.02 if tick == 0 else .08)
            if self.radio.silent:
                continue
            if self.radio.disconnect and role == "KS-THIGH" and tick == 1:
                self.disconnected(self)
                return
            if tick == 1 and role == "KS-SHANK" and self.radio.fault:
                notify(None, b"\x01")
                seq += 3
            rows = []
            for i in range(seq, seq + 8):
                values = wire.test_pattern(role, i) if self.radio.pattern else {
                    "ax": 21, "ay": -35, "az": 4085, "gx": 1, "gy": -2, "gz": 3}
                if role == "KS-SHANK" and not self.radio.pattern:
                    values.update(fsr_heel=200, fsr_mt1=182, fsr_mt5=193, fsr_toe=163)
                rows.append(dict(values, t_dev_us=(wire.WRAP - 3_000_000) + i * 10000))
            flags = wire.FLAG_LATE if self.radio.fault and role == "KS-SHANK" and tick == 1 else 0
            notify(None, wire.encode(role, seq, rows, flags))
            seq += 8
            tick += 1


def read(folder, name):
    return json.loads((folder / name).read_text(encoding="utf-8"))


class CaptureTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # Shorten the laboratory clock for radio tests while exercising production validation and reports.
        validate = capture._metadata
        def short_session(session):
            result = validate(dict(session, duration_s=40))
            return dict(result, duration_s=1)
        patches = [patch.object(capture, "_metadata", short_session),
                   patch.object(capture, "_phases", return_value=[("mock_motion", 1, "Simulated radio test.")])]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(self.sandbox.cleanup)
        self.folder = Path(self.sandbox.name) / "SIMULATED_RADIO"
        self.session = {"id": "T30_mock", "protocol": "flexion", "participant_id": "P01",
                        "leg": "left", "trial": 1, "duration_s": 1}

    async def ready(self, hub, states):
        async with asyncio.timeout(4):
            while True:
                data = hub.snapshot(self.session["id"])
                if data["state"] in states:
                    return data
                await asyncio.sleep(.01)

    async def test_two_streams_raw_files_clocks_and_reference(self):
        radio = MockRadio()
        hub = capture.CaptureHub(radio)
        found = await hub.scan()
        self.assertEqual({p["role"] for p in found}, set(capture.ROLES))
        self.session["reference"] = {"goniometer_deg": 40}
        await hub.start(self.folder, self.session, {p["role"]: p["address"] for p in found})
        await self.ready(hub, {"recording"})
        with self.assertRaises(ValueError):
            await hub.start(self.folder, self.session)
        await asyncio.sleep(.18)
        live = hub.snapshot(self.session["id"])
        self.assertTrue(live["cue"])
        self.assertTrue(live["capture_start_host_ns"].isdigit())
        self.assertEqual(radio.scans, 2)  # One explicit scan and one shared discovery for both connections.
        self.assertTrue(all(r["samples"] > 8 and r["rate_hz"] == 100 for r in live["pods"].values()))
        last = live["packets"][-1]
        self.assertTrue(last["received_ns"].isdigit())
        self.assertEqual(len(last["samples"]), 8)
        self.assertEqual(bytes.fromhex(last["hex"])[0], 1)
        self.assertEqual(sorted(p["index"] for p in live["packets"]), [p["index"] for p in live["packets"]])
        self.assertNotIn("fsr_heel", live["traces"]["KS-THIGH"][0])
        self.assertIn("fsr_mt5", live["traces"]["KS-SHANK"][0])
        final = await self.ready(hub, {"failed", "complete"})
        self.assertEqual(final["state"], "complete", final["error"])
        self.assertIsNone(final["error"])
        self.assertEqual(read(self.folder, "capture_status.json")["status"], "complete")
        self.assertEqual(read(self.folder, "devices.json")["roles"]["KS-THIGH"]["address"], "addr-KS-THIGH")
        result = read(self.folder, "hardware_results.json")
        self.assertEqual(result["provenance"], "SIMULATED")  # This test folder is explicitly marked.
        self.assertIsNone(result["wearable_value"])
        self.assertEqual(result["reference"]["value"], 40)
        self.assertTrue((self.folder / "raw_traces.svg").is_file())
        self.assertTrue((self.folder / "quality.json").is_file())
        for role in capture.ROLES:
            with (self.folder / f"{role}_raw.csv").open() as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(len(rows), final["pods"][role]["samples"])
            self.assertTrue(rows[-1]["t_host_ns"].isdigit())
        with (self.folder / "packets.jsonl").open() as f:
            journal = list(map(json.loads, f))
        self.assertEqual(len(journal), sum(p["packets"] for p in final["pods"].values()))
        with self.assertRaises(ValueError):
            await capture.CaptureHub(radio).start(self.folder, self.session)

    async def test_malformed_loss_firmware_flag_and_operator_stop(self):
        hub = capture.CaptureHub(MockRadio(fault=True))
        await hub.start(self.folder, self.session)
        await self.ready(hub, {"recording"})
        await asyncio.sleep(.24)
        await hub.stop(self.session["id"])
        snap = hub.snapshot(self.session["id"])
        self.assertEqual(snap["state"], "stopped")
        shank = snap["pods"]["KS-SHANK"]
        self.assertEqual((shank["lost"], shank["invalid"], shank["firmware_flagged_packets"]["LATE"]), (3, 1, 1))
        self.assertEqual(snap["pods"]["KS-THIGH"]["invalid"], 0)
        self.assertTrue(any(not p["samples"] and p.get("error") and p["hex"] == "01" for p in snap["packets"]))
        summary = read(self.folder, "bench_summary.json")
        self.assertEqual(summary["acquisition_status"], "review")
        self.assertIn("invalid_input", summary["pods"]["KS-SHANK"]["flags"])
        self.assertEqual(read(self.folder, "capture_status.json")["status"], "interrupted")
        # A new subscription starts with a fresh sequence decoder and an increasing packet index.
        first_end = snap["packet_index"]
        self.session["id"] = "T30_mock_second"
        await hub.start(self.folder.with_name("SIMULATED_SECOND"), self.session)
        await self.ready(hub, {"recording"})
        await asyncio.sleep(.06)
        self.assertGreater(hub.snapshot(self.session["id"])["packets"][0]["index"], first_end)
        await hub.stop(self.session["id"])

    async def test_missing_role_and_silent_pods_remain_failed(self):
        for fault in ("missing", "silent", "disconnect"):
            with self.subTest(fault=fault):
                hub = capture.CaptureHub(MockRadio(**{fault: True}))
                folder = self.folder / fault
                with patch.object(capture, "SILENCE_S", .05):
                    await hub.start(folder, self.session)
                    final = await self.ready(hub, {"complete", "failed"})
                self.assertEqual(final["state"], "failed")
                self.assertTrue(final["error"])
                if fault == "disconnect":
                    self.assertIn("KS-THIGH disconnected", final["error"])
                    self.assertGreater(final["pods"]["KS-THIGH"]["samples"], 0)
                self.assertEqual(read(folder, "capture_status.json")["status"], "failed")
                self.assertTrue((folder / "hardware_results.json").is_file())

    async def test_firmware_test_pattern_cannot_pass_as_physical(self):
        hub = capture.CaptureHub(MockRadio(pattern=True))
        await hub.start(self.folder.with_name("PATTERN"), self.session)
        await self.ready(hub, {"recording"})
        await asyncio.sleep(.13)
        await hub.stop(self.session["id"])
        folder = self.folder.with_name("PATTERN")
        self.assertTrue(read(folder, "session.json")["simulated"])
        self.assertIn("firmware_test_pattern", read(folder, "bench_summary.json")["pods"]["KS-THIGH"]["flags"])
        self.assertEqual(read(folder, "hardware_results.json")["provenance"], "SIMULATED")


class ProtocolTests(unittest.TestCase):
    def test_cues_and_bench_coverage(self):
        self.assertEqual(sum(p[1] for p in capture._phases("bench", 60)), 60)
        rig = capture._phases("rig", 200)
        self.assertEqual(sum(p[1] for p in rig), 200)
        self.assertEqual(len([p for p in rig if p[0].startswith("hold_")]), 15)
        self.assertEqual(len([p for p in rig if "_tap_" in p[0]]), 6)
        # A 200 ms BLE batch need not end on the exact phase boundary.
        rows = [bench_response.Sample(i, i*10000, (1+i//8*8)*10_000_000, (), (), ())
                for i in range(496)]
        self.assertTrue(bench_response.phase_window(rows, (0,5_000_000_000), 5)[1]["usable"])
        self.assertFalse(bench_response.phase_window(rows, (0,8_800_000_000), 5)[1]["usable"])

    def test_rig_bad_inputs_cannot_reuse_previous_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            for name, value in {
                    "session.json": {"session_id": "R", "protocol":"rig", "task":"rig"},
                    "capture_status.json": {"status":"complete"},
                    "bench_summary.json": {"acquisition_status":"pass"},
                    "rig_validation.json": {"passed": True}}.items():
                (folder / name).write_text(json.dumps(value))
            result = capture.analyze_rig(folder, {}, None, [])
            self.assertEqual(result["status"], "review")
            self.assertIsNone(result["rig_validation"])
            self.assertFalse((folder/"rig_validation.json").exists())
            self.assertEqual(read(folder, "hardware_results.json")["mode"], "rig")

    def test_simulated_rig_all_fifteen_holds_and_flexion_frames(self):
        with tempfile.TemporaryDirectory(prefix="SIMULATED_RIG_") as tmp:
            folder = Path(tmp)
            protocol = capture._phases("rig", 200)
            origin = 1_700_000_000_000_000_000
            cues, attitude = [], []
            previous, second = 0, 0
            for key, duration, _ in protocol:
                cues.append({"key": key, "start_host_ns": origin + second*10**9,
                             "end_host_ns": origin+(second+duration)*10**9})
                target = int(key.split("_")[1]) if key.startswith("position_") else previous
                for i in range(duration*100):
                    attitude.append(previous + (target-previous)*(i+1)/(duration*100))
                previous, second = target, second+duration
            taps = {325, 425, 525, 19425, 19525, 19625}
            for role in capture.ROLES:
                with (folder / f"{role}_raw.csv").open("w", newline="") as f:
                    writer = csv.DictWriter(f, fieldnames=capture.logger.RAW_FIELDS)
                    writer.writeheader()
                    for i, knee in enumerate(attitude):
                        thigh = role == "KS-THIGH"
                        magnitude = 5600 if i in taps else 4096
                        rad = math.radians(knee) if thigh else 0
                        rate = (knee-attitude[max(0,i-1)])*100 if thigh else 0
                        row = dict(seq=i, t_dev_us=(10 if thigh else 20)*10**6 + i*10000,
                                   t_host_ns=origin + (8*(i//8)+7)*10**7,
                                   ax=round(magnitude*math.sin(rad)), ay=0, az=round(magnitude*math.cos(rad)),
                                   gx=0, gy=round(-rate*16.384), gz=0)
                        if not thigh:
                            row.update(dict.fromkeys(wire.FSR, 100))
                        writer.writerow(row)
            session = {"session_id":"SIMULATED_rig", "task":"rig", "protocol":"rig",
                       "sample_rate_hz":100, "accel_range_g":8, "gyro_range_dps":2000}
            capture.hardware_check.write_json(folder/"session.json", session)
            capture.hardware_check.write_json(folder/"cues.json", cues)
            capture.hardware_check.write_json(folder/"capture_status.json", {"status":"complete"})
            pod = dict(sample_count=len(attitude), sample_rate_hz=100, lost_samples=0,
                       invalid_packets_or_rows=0, flags=[])
            capture.hardware_check.write_json(folder/"bench_summary.json",
                {"acquisition_status":"pass", "pods":{r:pod for r in capture.ROLES}})
            axes = {"accel_sin_axis":"+x","accel_cos_axis":"+z","gyro_axis":"-y",
                    "accel_range_g":8,"gyro_range_dps":2000,"accel_counts_per_g":4096,"gyro_counts_per_dps":16.384}
            calibration = {"thigh":axes, "shank":axes, "simulated":True}
            quality = capture.align.process(folder)
            self.assertTrue(quality["knee_angle_usable"], quality["sync"])
            form = capture._rig_form(folder, quality, cues)
            self.assertEqual(len(form["windows"]), 15)
            self.assertTrue(all(w["reference_deg"] is None for w in form["windows"]))
            self.assertTrue(all(w["end_s"] - w["start_s"] >= 5 for w in form["windows"]))
            for w in form["windows"]:
                w["reference_deg"] = w["nominal_deg"]+.2  # known simulated goniometer offset
            result = capture.analyze_rig(folder, calibration, form["zero_interval"], form["windows"])
            rig = result["rig_validation"]
            self.assertIsNotNone(rig, result["checks"])
            self.assertEqual(len(rig["holds"]), 15)
            self.assertAlmostEqual(rig["mean_absolute_error_deg"], .2, delta=.02)
            self.assertEqual(rig["status"], "SIMULATED")
            self.assertFalse(rig["passed"])
            self.assertIsNone(rig["selected_estimator"])
            self.assertFalse((folder/"rig_calibration.json").exists())
            try:
                import vqf  # Exercise the configured dependency when installed.
            except ImportError:
                self.assertEqual(rig["estimators"]["vqf_6d"]["status"], "unavailable")
            else:
                vqf_result = rig["estimators"]["vqf_6d"]
                self.assertEqual(len(vqf_result["holds"]), 15, vqf_result)
                self.assertAlmostEqual(vqf_result["mean_absolute_error_deg"], .2, delta=.025)
                self.assertEqual(vqf_result["status"], "SIMULATED")
            shifted = [dict(w) for w in form["windows"]]
            shifted[1]["start_s"], shifted[1]["end_s"] = shifted[0]["start_s"], shifted[0]["end_s"]
            refused = capture.analyze_rig(folder, calibration, form["zero_interval"], shifted)
            self.assertIsNone(refused["rig_validation"])
            self.assertIn("recorded cue", refused["checks"][-1]["detail"])
            self.assertFalse((folder / "rig_validation.json").exists())
            session.update(task="standing", protocol="flexion")
            capture.hardware_check.write_json(folder/"session.json", session)
            for offset, frame in [(None,"standing_relative"), (-4,"anatomical")]:
                method = "vqf_6d" if offset is not None and "vqf" in locals() else "complementary"
                cfg = dict(calibration, estimator=method)
                result = capture.analyze_flexion(folder, cfg, form["zero_interval"], offset)
                self.assertEqual(result["flexion"]["estimator"], method)
                self.assertEqual(result["flexion"]["frame"], frame)
                self.assertTrue((folder/"flexion_angle.svg").is_file())
                with (folder/"flexion_angles.csv").open() as f:
                    first = next(csv.DictReader(f))
                if offset is None:
                    self.assertEqual(first["anatomical_deg"], "")
                else:
                    self.assertAlmostEqual(float(first["anatomical_deg"]) - float(first["standing_relative_deg"]), offset)

    def test_estimator_choice_requires_real_lower_error(self):
        def choose(simple, alternate, source):
            candidates = {key: {"mean_absolute_error_deg": err, "passed": err is not None and err <= 5 and source == "RECORDED",
                                "source": source} for key,err in [("complementary",simple),("vqf_6d",alternate)]}
            return capture._choose_estimator(candidates)
        self.assertEqual(choose(3, 2, "RECORDED"), "vqf_6d")
        self.assertEqual(choose(6, 2, "RECORDED"), "vqf_6d")
        self.assertEqual(choose(2, 2, "RECORDED"), "complementary")
        self.assertEqual(choose(2, None, "RECORDED"), "complementary")
        self.assertIsNone(choose(None, 2, "RECORDED"))
        self.assertIsNone(choose(6, 7, "RECORDED"))
        self.assertIsNone(choose(2, 1, "SIMULATED"))

    def test_vqf_rejects_singular_gravity_and_discontinuous_grid(self):
        try:
            import vqf
        except ImportError:
            self.skipTest("Install the pinned VQF dependency to exercise its 6D output.")
        axes = {"accel_sin_axis":"+x","accel_cos_axis":"+z","gyro_axis":"-y",
                "accel_range_g":8,"gyro_range_dps":2000,"accel_counts_per_g":4096,"gyro_counts_per_dps":16.384}
        cfg = dict(shank=axes, thigh=axes, estimator="vqf_6d")
        meta = dict(accel_range_g=8, gyro_range_dps=2000, simulated=True)
        cal = capture.knee_angle.PodCalibration.read("shank", cfg, meta)
        rows = []
        for i in range(850):
            # Rotate about body x until gravity is entirely lateral to the calibrated x/z plane.
            degrees = min(90, max(0, (i-300)*.45))
            r = math.radians(degrees)
            rows.append((0, 4096*math.sin(r), 4096*math.cos(r), 45*16.384 if 300<i<=500 else 0, 0, 0))
        with self.assertRaisesRegex(ValueError, "projection"):
            capture.knee_angle.segment_tilt("shank", [i*.01 for i in range(len(rows))], rows, cal,
                                             slice(30,200), .49, "vqf_6d")
        with tempfile.TemporaryDirectory(prefix="SIMULATED_") as tmp:
            folder = Path(tmp)
            capture.hardware_check.write_json(folder/"quality.json", {"knee_angle_usable":True})
            capture.hardware_check.write_json(folder/"session.json", meta)
            with (folder/"aligned.csv").open("w", newline="") as f:
                writer = csv.writer(f)
                writer.writerow(["t_s", *(f"{p}_{c}" for p in ("thigh","shank") for c in wire.MOTION)])
                for i in range(200):
                    if i != 130:
                        writer.writerow([i*.01, *([0,0,4096,0,0,0]*2)])
            with self.assertRaisesRegex(ValueError, "continuous 100 Hz"):
                capture.knee_angle.angle_series(folder, cfg, (0,1), .49)

    def test_walking_independent_speed_with_unusable_streams(self):
        with tempfile.TemporaryDirectory(prefix="SIMULATED_") as tmp:
            folder = Path(tmp)
            meta = {"session_id":"SIMULATED_walk", "task":"walk10m", "leg":"left", "participant":"P01", "reference":{}}
            for name, data in (("session.json",meta), ("capture_status.json",{"status":"failed"}),
                               ("bench_summary.json",{"acquisition_status":"review"})):
                (folder / name).write_text(json.dumps(data))
            cfg = capture.template()
            cfg.update(visit_id="V01", visit_date="2026-12-13")
            cfg["course"]["elapsed_s"] = 8
            result = capture.analyze(folder, cfg)
            self.assertEqual(result["pass_values"]["walk_speed_m_s"], 1.25)
            self.assertIsNone(result["pass_values"]["stride_knee_rom_deg"])
            self.assertEqual(result["status"], "review")
            self.assertEqual(read(folder,"variables.json")["provenance"], "SIMULATED")
            cfg["calibration_file"] = "../other/rig.json"
            with self.assertRaises(ValueError):
                capture.analyze(folder, cfg)


if __name__ == "__main__":
    unittest.main()
