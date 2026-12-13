"""Live two-pod capture and evidence-gated processing for KneeSense v1.2.

Start one CaptureHub per local recorder process. A terminal snapshot means the
CSV handles have closed and hardware_results.json was written (or error names a
storage failure). Real sample clocks remain independent until an offline sync fit.
"""
from __future__ import annotations

import asyncio
from bisect import bisect_left
from collections import deque
from contextlib import AsyncExitStack, ExitStack
import csv
from dataclasses import dataclass, field
from functools import wraps
import itertools
import json
from pathlib import Path
import re
import threading
import time

from .engine import align, bench_response, dual_bench, hardware_check, knee_angle, logger, orientation, walking_pass
from .engine import kneesense_ble_adapter as wire


ROLES = logger.DEVICES
PROTOCOL_TASK = {"bench": "sync_bench", "sync": "sync_bench", "walk": "walk10m",
                 "chair": "chairstand30", "flexion": "standing", "rig": "rig"}
DEFAULT_DURATIONS = {"bench": 60, "sync": 140, "walk": 60, "chair": 30, "flexion": 40, "rig": 200}
MOUNT = {"bench": "Separate pods on the bench beside the unloaded insole",
         "sync": "Both pods secured to the same rigid object",
         "walk": "Same-side thigh, shank and four-site insole",
         "chair": "Same-side thigh, shank and four-site insole during chair stands",
         "rig": "Pods secured to a hinged rig with the goniometer at the hinge",
         "flexion": "Thigh and shank pods during a flexion trial; record the reference pose separately"}
PACKET_HISTORY = 32
TRACE_WINDOW_US = 10_000_000
TRACE_STEP_US = 50_000
SILENCE_S = 5
ACTIVE = {"connecting", "recording"}
_ANALYSIS_LOCK = threading.Lock()


def _one_analysis(function):
    # These local-file operations can share derived outputs on an API retry.
    # Acquisition remains independent even when a report is being regenerated.
    @wraps(function)
    def guarded(*args, **kwargs):
        with _ANALYSIS_LOCK:
            return function(*args, **kwargs)
    return guarded


def template():
    """Blank walking inputs; reviewers supply the actual trial-specific observations."""
    return {"visit_id": None, "visit_date": None, "walking_interval_s": None,
            "fsr_thresholds": {site: {"on": None, "off": None} for site in bench_response.SITES},
            "persistence_samples": 3, "calibration_file": None,
            "zero_interval_aligned_s": None, "goniometer_same_zero_pose": False,
            "standing_goniometer_deg": None,
            "course": {"distance_m": 10, "pace": "comfortable",
                       "timing_source": "course_stopwatch", "elapsed_s": None}}


def _save_result(folder, mode, outcome, summary):
    meta = hardware_check.read_json(folder / "session.json")
    simulated = knee_angle.is_simulated(folder, meta, summary, {"thigh": {}, "shank": {}})
    result = dict(outcome, session_id=meta["session_id"], mode=mode,
                  provenance="SIMULATED" if simulated or outcome.get("provenance") == "SIMULATED" else "RECORDED",
                  checks=hardware_check.transport_checks(summary) + list(outcome.get("checks", [])))
    if result["status"] == "pass" and summary.get("acquisition_status") != "pass":
        result["status"] = "review"
    hardware_check.write_json(folder / "hardware_results.json", result)
    return result


@_one_analysis
def analyze(folder: Path, config: dict) -> dict:
    """Process a recorded walking pass independently of the realtime BLE task."""
    folder = Path(folder)
    session = hardware_check.read_json(folder / "session.json")
    if session.get("task") != "walk10m":
        raise ValueError("Walking variables require a walk10m recording.")
    state = hardware_check.read_json(folder / "capture_status.json").get("status")
    if state not in {"complete", "invalid", "failed", "interrupted"}:
        raise ValueError("Wait until capture and transport checks finish.")
    if not isinstance(config, dict) or config.get("course") is not None and not isinstance(config["course"], dict):
        raise ValueError("Provide a walking configuration with a course object.")
    cfg = dict(config)
    inline = cfg.pop("calibration", None)
    filename = cfg.get("calibration_file")
    if filename is not None:
        if not isinstance(filename, str) or not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]*\.json", filename, re.I):
            raise ValueError("Use a calibration JSON filename in the session directory, or supply inline calibration.")
        if (folder / filename).resolve().parent != folder.resolve():
            raise ValueError("Calibration must belong to this session directory.")
    if inline is not None:
        if filename:
            raise ValueError("Select one calibration source: a session file or inline calibration settings.")
        if not isinstance(inline, dict) or not all(isinstance(inline.get(p), dict) for p in knee_angle.PODS):
            raise ValueError("Inline calibration needs measured thigh and shank settings.")
        cfg["calibration_file"] = "walking_calibration.json"
        hardware_check.write_json(folder / cfg["calibration_file"], inline)
    outcome = walking_pass.analyze(folder, cfg)
    angles = folder / "knee_angle.csv"
    outcome["angle_estimator"] = None
    if angles.is_file():
        with angles.open(encoding="utf-8", newline="") as f:
            outcome["angle_estimator"] = (next(csv.DictReader(f), {}) or {}).get("estimator")
    hardware_check.write_json(folder / "walking_analysis_inputs.json", cfg)
    return _save_result(folder, "walk", outcome, hardware_check.read_json(folder / "bench_summary.json"))


def _metadata(session):
    protocol = session.get("protocol")
    if protocol not in PROTOCOL_TASK:
        raise ValueError("Choose bench, sync, rig, walk, chair or flexion.")
    sid = session.get("id")
    if not isinstance(sid, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}", sid):
        raise ValueError("Use a new session ID of at most 96 letters, digits, underscores or hyphens.")
    if sid.upper().startswith("SIMULATED"):
        raise ValueError("Live captures require a new recorded-session ID.")
    participant, leg = session.get("participant_id") or "", session.get("leg") or ""
    if participant and not re.fullmatch(r"P[0-9]{2,}", participant):
        raise ValueError("Use a coded participant ID such as P01.")
    if leg and leg not in {"left", "right"}:
        raise ValueError("The instrumented leg must be left or right.")
    if protocol in ("walk", "chair", "flexion") and (not participant or not leg):
        raise ValueError("Supply a coded participant and instrumented leg for a worn trial.")
    duration = session.get("duration_s", DEFAULT_DURATIONS[protocol])
    if not logger.number(duration) or not 1 <= duration <= 3600:
        raise ValueError("duration_s must be 1 to 3600 seconds.")
    if protocol == "bench" and duration != 60:
        raise ValueError("The 13-phase guided bench check takes 60 seconds.")
    if protocol == "rig" and duration != 200:
        raise ValueError("Use 200 seconds for the fifteen-hold rig protocol.")
    if protocol == "sync" and duration < 140:
        raise ValueError("Use at least 140 seconds for the rigid-mount sync protocol.")
    if protocol in ("walk", "flexion") and duration < 25:
        raise ValueError("Use at least 25 seconds for quiet start and end tap groups around the movement.")
    if protocol == "chair" and duration != 30:
        raise ValueError("The 30-second chair-stand protocol takes 30 seconds.")
    trial = session.get("trial", 1)
    if type(trial) is not int or trial < 1:
        raise ValueError("trial must be a positive integer.")
    refs = session.get("reference") or {}
    if not isinstance(refs, dict):
        raise ValueError("Provide reference as an object.")
    reference = {k: refs.get(k) for k in ("stopwatch_s", "manual_count", "goniometer_deg")}
    if refs.get("standing_goniometer_deg") is not None:
        if refs.get("goniometer_same_zero_pose") is False or refs.get("relative_only") is True:
            raise ValueError("A signed standing angle needs the same quiet zero pose.")
        reference["standing_goniometer_deg"] = refs["standing_goniometer_deg"]
        reference["goniometer_deg"] = walking_pass.unique_reference(
            refs.get("goniometer_deg"), refs["standing_goniometer_deg"], "signed standing angle")
    reference["video_file"] = refs.get("video_file") or ""
    count = reference["manual_count"]
    if count is not None and (type(count) is not int or count < 0):
        raise ValueError("Manual chair-stand count must be a nonnegative integer.")
    for key in ("stopwatch_s", "goniometer_deg"):
        if reference[key] is not None and not logger.number(reference[key]):
            raise ValueError(f"{key} must be a finite measurement.")
    if reference["stopwatch_s"] is not None and reference["stopwatch_s"] <= 0:
        raise ValueError("Stopwatch duration must be positive.")
    resistors = session.get("fsr_resistors_ohm")
    if resistors is None:
        resistors = dict.fromkeys(bench_response.SITES, 0)
    elif (not isinstance(resistors, dict) or set(resistors) != set(bench_response.SITES)
          or any(not logger.number(v) or v <= 0 for v in resistors.values())):
        raise ValueError("Enter the four measured positive FSR divider resistances or omit them.")
    return {"session_id": sid, "participant": participant, "leg": leg, "trial": trial,
            "age_group": "", "age": None, "sex": "", "height_cm": None, "weight_kg": None,
            "task": PROTOCOL_TASK[protocol], "protocol": protocol, "duration_s": duration,
            "firmware_version": "v1.2", "sample_rate_hz": 100, "accel_range_g": 8, "gyro_range_dps": 2000,
            "fsr_resistors_ohm": resistors, "mounting": MOUNT[protocol], "reference": reference,
            "notes": "BLE packet layout v1. IMU and FSR channels are raw counts. Zero ohms in metadata means unrecorded."}


def _phases(protocol, duration):
    if protocol in ("bench", "sync", "walk"):
        return hardware_check.timed_phases(protocol, duration)
    if protocol == "rig":
        phases = hardware_check.timed_phases("sync", duration)
        start = [("start_still", 3, "Hold the hinged rig straight and still in the independently verified zero pose."),
                 *phases[1:5]]
        for repeat in knee_angle.RIG_REPEATS:
            for angle in knee_angle.RIG_ANGLES:
                start.extend([
                    (f"position_{angle}_{repeat}", 5, f"Move the rig to {angle} degrees, repeat {repeat}."),
                    (f"hold_{angle}_{repeat}", 7, f"Hold the rig steady at {angle} degrees. Record the actual goniometer reading for repeat {repeat}.")])
        return [*start, *phases[-5:]]
    if protocol == "chair":
        return [("chair", duration, "Begin the 30-second chair stand. Have an observer count completed stands.")]
    phases = hardware_check.timed_phases("walk", duration)
    return [("start_still", 3, "Stand still in the same quiet pose used for the signed goniometer reading."),
            *phases[1:5], ("movement", duration - 20, "Perform the planned knee bends with the mounted pods."),
            *phases[-5:]]


@dataclass
class Pod:
    counts: logger.PodCounters = field(default_factory=logger.PodCounters)
    packets: int = 0
    latest: dict | None = None
    first_us: int | None = None
    first_seq: int | None = None
    last_seen: float | None = None
    traces: deque = field(default_factory=lambda: deque(maxlen=202))
    next_trace_us: int = 0
    consecutive_pattern_samples: int = 0
    test_pattern: bool = False

    def add(self, row, now):
        self.counts.add(row["seq"])
        self.latest, self.last_seen = row, now
        dev_us = row["t_dev_us"]
        if self.first_us is None:
            self.first_us, self.first_seq = dev_us, row["seq"]
        if dev_us >= self.next_trace_us:
            self.traces.append({**row, "t_s": (dev_us - self.first_us) / 1e6})
            self.next_trace_us = dev_us + TRACE_STEP_US
        while self.traces and dev_us - self.traces[0]["t_dev_us"] > TRACE_WINDOW_US:
            self.traces.popleft()

    def values(self, flagged):
        rate = None
        if self.latest and self.latest["t_dev_us"] > self.first_us:
            rate = 1e6 * (self.latest["seq"] - self.first_seq) / (self.latest["t_dev_us"] - self.first_us)
        return {"samples": self.counts.samples, "packets": self.packets, "lost": self.counts.missing,
                "invalid": self.counts.invalid, "rate_hz": rate, "latest": self.latest,
                "firmware_flagged_packets": {name: flagged.get(name, 0) for name in dual_bench.FLAG_NAMES},
                "test_pattern_detected": self.test_pattern}


@dataclass
class Run:
    folder: Path
    meta: dict
    addresses: dict
    state: str = "connecting"
    cue: str = "Scanning for the two pods."
    started: float | None = None
    elapsed: float = 0
    error: str | None = None
    task: asyncio.Task | None = None
    stop_requested: asyncio.Event = field(default_factory=asyncio.Event)
    failure: asyncio.Event = field(default_factory=asyncio.Event)
    pods: dict = field(default_factory=lambda: {role: Pod() for role in ROLES})
    decoder: wire.Decoder = field(default_factory=wire.Decoder)
    packets: deque = field(default_factory=lambda: deque(maxlen=PACKET_HISTORY))
    packet_index: int = 0
    cues: list = field(default_factory=list)
    accepting: bool = False
    camera_gate: asyncio.Event | None = None
    camera_waiting: bool = False
    camera_status: str | None = None

    @property
    def counters(self):
        return {r: p.counts for r, p in self.pods.items()}

    def change_cue(self, phase):
        now = time.time_ns()
        if self.cues:
            self.cues[-1]["end_host_ns"] = now
        key, planned, self.cue = phase
        self.cues.append({"key": key, "planned_s": planned, "instruction": self.cue,
                          "start_host_ns": now, "end_host_ns": None})

    def end_stream(self):
        if self.accepting and self.started is not None:
            self.elapsed = time.monotonic() - self.started
            if self.cues:
                self.cues[-1]["end_host_ns"] = time.time_ns()
        self.accepting = False
        self.cue = "Saving raw data and evaluating capture quality."

    def write_status(self, status):
        hardware_check.write_json(self.folder / "capture_status.json", {
            "status": status, "camera_handshake": self.camera_status,
            "pods": {r: {"samples": c.samples, "estimated_missing": c.missing,
                         "non_increasing_sequences": c.discontinuities, "invalid": c.invalid}
                     for r, c in self.counters.items()}})


@_one_analysis
def _finish(run, terminal):
    folder, meta, protocol = run.folder, run.meta, run.meta["protocol"]
    has_pattern = any(pod.test_pattern for pod in run.pods.values())
    if has_pattern:
        meta.update(firmware_version="v1.2 TEST_PATTERN=1 observed", simulated=True)
        hardware_check.write_json(folder / "session.json", meta)
    hardware_check.write_json(folder / "cues.json", run.cues)
    ok = dual_bench.finish(folder, run, run.decoder, meta["session_id"], meta["duration_s"], run.error)
    summary = hardware_check.read_json(folder / "bench_summary.json")
    if has_pattern:
        summary["acquisition_status"] = "review"
        for role, pod in run.pods.items():
            if pod.test_pattern:
                summary["pods"][role]["flags"].append("firmware_test_pattern")
        hardware_check.write_json(folder / "bench_summary.json", summary)
        ok = False
    run.write_status("interrupted" if terminal == "stopped" else "failed" if terminal == "failed" else "complete" if ok else "invalid")
    if protocol == "sync":
        outcome = hardware_check.sync_results(folder, ok)
    elif protocol == "bench":
        align.process(folder, check_only=True)
        outcome = bench_response.analyze(folder, run.cues, ok)
    elif protocol == "rig":
        quality = align.process(folder)
        form = _rig_form(folder, quality, run.cues)
        hardware_check.write_json(folder / "rig_form.json", form)
        outcome = {"status": "review", "checks": [
            {"name": "Rig clock alignment", "status": "pass" if quality["knee_angle_usable"] else "review",
             "detail": quality["sync"].get("reason", quality["sync"]["status"])},
            {"name": "Fifteen angle holds", "status": "pending",
             "detail": "Review aligned hold windows and enter each observed goniometer reading and the signed pod calibration."}]}
    elif protocol == "flexion":
        quality = align.process(folder)
        outcome = {"status": "review", "wearable_value": None,
                   "reference": {"source": "manual_goniometer", "value": meta["reference"].get("goniometer_deg"), "unit": "degrees"},
                   "checks": [
            {"name": "Flexion clock alignment", "status": "pass" if quality["knee_angle_usable"] else "review",
             "detail": quality["sync"].get("reason", quality["sync"]["status"])},
            {"name": "Flexion angle trace", "status": "pending",
             "detail": "Review the aligned quiet zero interval and apply the verified pod calibration."}]}
    elif protocol == "walk":
        quality = align.process(folder)
        sync = quality["sync"]
        residual = sync.get("max_residual_ms")
        clock = (f"Worst tap-fit residual {residual:.2f} ms." if residual is not None
                 else sync.get("reason", "Pod alignment unavailable."))
        outcome = {"status": "review", "checks": [
            {"name": "Walking clock alignment", "status": "pass" if sync["status"] == "passed" else "review", "detail": clock},
            {"name": "Walking measurements", "status": "pending",
             "detail": "Review the walk window, four contact thresholds, course timing and any measured angle calibration."}]}
    else:
        align.process(folder, check_only=True)
        ref = meta["reference"]["manual_count"]
        outcome = {"status": "review", "reference": {"source": "observer_count", "value": ref, "unit": "stands"},
                   "wearable_value": None, "checks": [
            {"name": "Observer chair-stand count", "status": "pending" if ref is None else "recorded",
             "detail": "No independent count supplied." if ref is None else f"Observer counted {ref} stands."},
            {"name": "Wearable chair-stand count", "status": "pending",
             "detail": "An automatic count has not been validated."}]}
    return _save_result(folder, protocol, outcome, summary)


class CaptureHub:
    """One recorder and one BLE subscription per role; terminal runs remain inspectable."""
    def __init__(self, bleak_module=None):
        self._bleak_module = bleak_module
        self._runs = {}
        self._active_id = None
        self._packet_indexes = itertools.count(1)
        self._radio = asyncio.Lock()

    def _bleak(self):
        if self._bleak_module is not None:
            return self._bleak_module
        try:
            import bleak
        except ImportError as exc:
            raise RuntimeError("Install the app's Bluetooth dependency Bleak and restart the recorder.") from exc
        return bleak

    async def scan(self) -> list[dict]:
        if self._active_id:
            raise ValueError("A recording already owns the Bluetooth adapter.")
        async with self._radio:
            found = await self._bleak().BleakScanner.discover(timeout=8, return_adv=True)
            return sorted(
                ({"role": adv.local_name, "address": pod.address, "name": adv.local_name}
                 for pod, adv in found.values() if adv.local_name in ROLES),
                key=lambda value: (value["role"], value["address"]))

    async def start(self, folder: Path, session: dict, addresses: dict | None = None) -> None:
        if self._active_id:
            raise ValueError(f"Recording {self._active_id} already owns the Bluetooth adapter.")
        meta = _metadata(session)
        sid = meta["session_id"]
        if sid in self._runs:
            raise ValueError("This session ID has already been used for a capture.")
        addresses = {} if addresses is None else addresses
        if not isinstance(addresses, dict) or set(addresses) - set(ROLES):
            raise ValueError("addresses must map KS-THIGH and KS-SHANK to Bluetooth addresses.")
        selected = {role: addresses.get(role) for role in ROLES}
        if any(value is not None and (not isinstance(value, str) or not value.strip()) for value in selected.values()):
            raise ValueError("Specify a nonempty address per pod or omit it for automatic discovery.")
        unique = [val.casefold() for val in selected.values() if val]
        if len(unique) != len(set(unique)):
            raise ValueError("Select two distinct pod addresses.")
        folder = Path(folder)
        folder.mkdir(parents=True, exist_ok=True)
        outputs = ["session.json", "capture_status.json", "hardware_results.json", "bench_summary.json",
                   "packets.jsonl", "cues.json", "devices.json", *(f"{r}_raw.csv" for r in ROLES)]
        if any((folder / name).exists() for name in outputs):
            raise ValueError("This folder already contains a capture. Choose a new session.")
        # Reserve before scheduling so concurrent starts cannot truncate another run.
        with (folder / "session.json").open("x", encoding="utf-8") as file:
            json.dump(meta, file, indent=2, allow_nan=False)
        run = Run(folder, meta, selected)
        if session.get("camera_handshake") is True:
            run.camera_gate = asyncio.Event()
            run.camera_status = "connecting_pods"
        run.write_status("connecting")
        self._runs[sid], self._active_id = run, sid
        if len(self._runs) > 8:
            oldest = next(iter(self._runs))
            del self._runs[oldest]
        run.task = asyncio.create_task(self._run(run), name=f"KneeSense-{sid}")

    async def stop(self, session_id: str) -> None:
        run = self._runs.get(session_id)
        if run is not None and run.state in ACTIVE:
            run.stop_requested.set()
            await asyncio.shield(run.task)

    def camera_ready(self, session_id: str) -> dict:
        run = self._runs.get(session_id)
        if run and run.camera_gate and run.camera_gate.is_set():
            return {"accepted": True}
        if not run or not run.camera_waiting or run.camera_gate is None or run.stop_requested.is_set():
            raise ValueError("This session is not waiting for its camera.")
        run.camera_gate.set()
        return {"accepted": True}

    def snapshot(self, session_id: str) -> dict:
        run = self._runs.get(session_id)
        if run is None:
            return {"session_id": session_id, "state": "idle", "cue": "", "elapsed_s": 0, "error": None,
                    "cue_key": None, "cue_start_host_ns": None, "capture_start_host_ns": None,
                    "pods": {r: Pod().values({}) for r in ROLES}, "packets": [], "packet_index": 0,
                    "traces": {r: [] for r in ROLES}}
        elapsed = time.monotonic() - run.started if run.accepting and run.started is not None else run.elapsed
        cue = run.cues[-1] if run.cues else {}
        return {"session_id": session_id, "state": run.state, "cue": run.cue, "elapsed_s": elapsed,
                "camera_waiting": run.camera_waiting, "camera_handshake": run.camera_status,
                "cue_key": cue.get("key"), "cue_start_host_ns": str(cue["start_host_ns"]) if cue else None,
                "capture_start_host_ns": str(run.cues[0]["start_host_ns"]) if run.cues else None,
                "error": run.error, "pods": {r: p.values(run.decoder.FLAG_COUNTS.get(r, {})) for r, p in run.pods.items()},
                "packets": list(run.packets), "packet_index": run.packet_index,
                "traces": {role: list(pod.traces) for role, pod in run.pods.items()}}

    def _receive(self, run, role, payload, writers, journal):
        if not run.accepting or run.stop_requested.is_set() or run.failure.is_set():
            return
        pod = run.pods[role]
        now, received = time.monotonic(), time.time_ns()
        packet = bytes(payload)
        index = next(self._packet_indexes)
        run.packet_index = index
        item = {"index": index, "role": role, "hex": packet.hex(), "received_ns": str(received)}
        pod.packets += 1
        try:
            rows = run.decoder.decode(role, packet)
        except (ValueError, TypeError) as exc:
            rows = []
            item["error"] = str(exc)
            pod.counts.invalid += 1
        try:
            journal.write(json.dumps({**item, "sample_count": len(rows)}, separators=(",", ":")) + "\n")
            for row in rows:
                writers[role].writerow({**row, "t_host_ns": received})
                pod.add(row, now)
                if not pod.test_pattern:
                    pattern = wire.test_pattern(role, row["seq"])
                    if all(row[k] == v for k, v in pattern.items()):
                        pod.consecutive_pattern_samples += 1
                        if pod.consecutive_pattern_samples >= wire.MAX_SAMPLES:
                            pod.test_pattern = True
                    else:
                        pod.consecutive_pattern_samples = 0
        except (OSError, ValueError, csv.Error) as exc:
            run.error = f"Cannot save {role} notification: {exc}"
            run.failure.set()
        run.packets.append(dict(item, samples=rows))

    async def _connect_and_record(self, run, files):
        streams, writers = {}, {}
        for role in ROLES:
            stream = files.enter_context((run.folder / f"{role}_raw.csv").open("x", encoding="utf-8", newline=""))
            streams[role] = stream
            writers[role] = csv.DictWriter(stream, fieldnames=logger.RAW_FIELDS)
            writers[role].writeheader()
            stream.flush()
        journal = files.enter_context((run.folder / "packets.jsonl").open("x", encoding="utf-8", newline="\n"))
        bleak = self._bleak()
        async with self._radio:
            discovered = await logger.discover_pods(bleak, run.addresses)
            hardware_check.write_json(run.folder / "devices.json", {
                "roles": {role: {"role": role, "address": pod.address,
                                 "name": getattr(pod, "name", None) or role} for role, pod in discovered.items()},
                "service_uuid": wire.SERVICE_UUID, "characteristic_uuid": wire.DATA_UUID})
            async with AsyncExitStack() as connections:
                closing = False

                def disconnected(role):
                    def handler(_client):
                        if not closing and not run.stop_requested.is_set():
                            run.error = f"{role} disconnected"
                            run.failure.set()
                    return handler

                try:
                    clients = {}
                    for role, pod in discovered.items():
                        client = bleak.BleakClient(pod, disconnected_callback=disconnected(role), timeout=15)
                        await connections.enter_async_context(client)
                        clients[role] = client
                        service = client.services.get_service(wire.SERVICE_UUID)
                        char = service.get_characteristic(wire.DATA_UUID) if service else None
                        if char is None or "notify" not in char.properties:
                            raise RuntimeError(f"{role} lacks the KneeSense v1.2 notification characteristic.")
                    for role, client in clients.items():
                        def notify(_char, payload, role=role):
                            self._receive(run, role, payload, writers, journal)
                        await client.start_notify(wire.NOTIFY_UUIDS[role], notify)
                    if run.failure.is_set():
                        raise RuntimeError(run.error)
                    if run.camera_gate is not None:
                        await self._await_camera(run)
                    await self._record_phases(run, (*streams.values(), journal))
                finally:
                    # Pin the final operator cue to the recording boundary, before either Bleak disconnect.
                    closing = True
                    run.end_stream()

    async def _await_camera(self, run, timeout=12):
        # Both subscriptions are ready. Begin the clocks and cues after the browser
        # starts its recorder, or continue with wearable data if the camera is lost.
        run.camera_waiting = True
        run.camera_status = "waiting_for_camera"
        run.cue = "Both pods are connected. Starting the side-view camera."
        run.write_status("connecting")
        try:
            await asyncio.wait_for(run.camera_gate.wait(), timeout=timeout)
            run.camera_status = "camera_started"
        except asyncio.TimeoutError:
            run.camera_status = "camera_timeout_wearables_started"
        finally:
            run.camera_waiting = False

    async def _record_phases(self, run, streams):
        run.started = time.monotonic()
        run.accepting = True
        run.state = "recording"
        run.write_status("recording")
        now = run.started
        next_flush = now + 1
        for phase in _phases(run.meta["protocol"], run.meta["duration_s"]):
            run.change_cue(phase)
            deadline = now + phase[1]
            while not run.failure.is_set() and not run.stop_requested.is_set():
                clock = time.monotonic()
                if clock >= deadline:
                    break
                for role, pod in run.pods.items():
                    if clock - (pod.last_seen or run.started) >= SILENCE_S:
                        raise RuntimeError(f"{role} sent no valid samples for {SILENCE_S:g} seconds. Check power, firmware role and notification MTU.")
                if clock >= next_flush:
                    for stream in streams:
                        stream.flush()
                    next_flush = clock + 1
                try:
                    await asyncio.wait_for(run.failure.wait(), timeout=min(.25, deadline - clock))
                except asyncio.TimeoutError:
                    pass
            if run.failure.is_set() or run.stop_requested.is_set():
                break
            now = deadline
        if run.failure.is_set():
            raise RuntimeError(run.error)
        if not run.stop_requested.is_set():
            for role, pod in run.pods.items():
                if pod.counts.samples == 0:
                    raise RuntimeError(f"{role} delivered no decodable samples.")

    async def _run(self, run):
        terminal = "complete"
        try:
            with ExitStack() as files:
                recording = asyncio.create_task(self._connect_and_record(run, files))
                stop = asyncio.create_task(run.stop_requested.wait())
                try:
                    done, _ = await asyncio.wait((recording, stop), return_when=asyncio.FIRST_COMPLETED)
                    if recording not in done:
                        recording.cancel()
                    try:
                        await recording
                    except asyncio.CancelledError:
                        if not run.stop_requested.is_set():
                            raise
                    if run.stop_requested.is_set():
                        terminal, run.error = "stopped", "Stopped by operator."
                finally:
                    for child in (recording, stop):
                        if not child.done():
                            child.cancel()
                    await asyncio.gather(recording, stop, return_exceptions=True)
        except asyncio.CancelledError:
            terminal, run.error = "stopped", "Recorder shutdown interrupted the session."
        except Exception as exc:
            terminal, run.error = "failed", str(exc) or type(exc).__name__
        finally:
            run.end_stream()
        try:
            await asyncio.to_thread(_finish, run, terminal)
        except Exception as exc:
            terminal = "failed"
            run.error = f"{run.error + ' ' if run.error else ''}Capture finalization: {str(exc) or type(exc).__name__}"
            try:
                run.write_status("failed")
                _save_result(run.folder, run.meta["protocol"], {"status": "review", "checks": [
                    {"name": "Capture finalization", "status": "review", "detail": run.error}]}, {})
            except OSError:
                pass
        finally:
            run.state = terminal
            run.cue = {"complete": "Capture complete. Review the saved checks.",
                       "stopped": "Recording stopped. Partial data and checks are saved.",
                       "failed": "Capture needs attention. Review the recorded error."}[terminal]
            self._active_id = None


def _rig_form(folder, quality, cues, hold_guard_s=.8):
    """Suggest interior hold windows from actual receipt windows on the aligned shank clock.

    Recorded arrival times label long stationary holds only. The proposed windows
    require operator review. The goniometer reading is never filled from the target.
    """
    windows = [{"start_s": None, "end_s": None, "nominal_deg": angle, "reference_deg": None,
                "repeat": repeat} for repeat in knee_angle.RIG_REPEATS for angle in knee_angle.RIG_ANGLES]
    form = {"zero_interval": None, "windows": windows}
    if not quality["knee_angle_usable"]:
        return form
    rows = bench_response.read_rows(folder / "KS-SHANK_raw.csv", "KS-SHANK")
    if not rows:
        return form
    shift = quality["sync"]["aligned_start_since_first_shank_sample_s"]
    host = [r.host_ns for r in rows]
    by_key = {c["key"]: c for c in cues}

    def interval(key, minimum_s, guard_s):
        cue = by_key.get(key)
        if not cue or cue.get("end_host_ns") is None:
            return None
        ns = round(1e9 * guard_s)
        first = bisect_left(host, cue["start_host_ns"] + ns)
        last = bisect_left(host, cue["end_host_ns"] - ns) - 1
        if first >= last:
            return None
        start = max(0, (rows[first].dev_us - rows[0].dev_us) / 1e6 - shift)
        end = (rows[last].dev_us - rows[0].dev_us) / 1e6 - shift
        if end - start < minimum_s:
            return None
        return [round(start, 5), round(end, 5)]
    form["zero_interval"] = interval("start_still", 1, .55)
    for row in windows:
        bounds = interval(f"hold_{row['nominal_deg']}_{row['repeat']}", knee_angle.RIG_HOLD_S, hold_guard_s)
        if bounds:
            row["start_s"], row["end_s"] = bounds
    return form


def _choose_estimator(candidates):
    simple, vqf = (candidates[m] for m in (orientation.COMPLEMENTARY, orientation.VQF_6D))
    def eligible(row):
        return row.get("source") == "RECORDED" and row.get("passed") is True
    baseline = simple.get("mean_absolute_error_deg")
    if (eligible(vqf) and simple.get("source") == "RECORDED" and logger.number(baseline)
            and vqf["mean_absolute_error_deg"] < baseline):
        return orientation.VQF_6D
    return orientation.COMPLEMENTARY if eligible(simple) else None


@_one_analysis
def analyze_rig(folder: Path, calibration: dict, zero_interval, windows: list) -> dict:
    """Validate the fifteen independently measured rig positions against synchronized pod data."""
    folder = Path(folder)
    meta = hardware_check.read_json(folder / "session.json")
    if meta.get("protocol") != "rig" or meta.get("task") != "rig":
        raise ValueError("Choose a completed fifteen-hold rig protocol.")
    status = hardware_check.read_json(folder / "capture_status.json")
    if status.get("status") in {"connecting", "recording"}:
        raise ValueError("Wait until the rig recording finishes.")
    summary = hardware_check.read_json(folder / "bench_summary.json")
    for name in ("rig_validation.json", "rig_calibration.json", "knee_angle.csv"):
        (folder / name).unlink(missing_ok=True)
    outcome = {"status": "review", "checks": [], "rig_validation": None}
    try:
        if status.get("status") != "complete" or summary.get("acquisition_status") != "pass":
            raise ValueError("Rig validation requires complete, passing acquisition from both pods.")
        if not isinstance(calibration, dict) or not all(isinstance(calibration.get(p), dict) for p in knee_angle.PODS):
            raise ValueError("Supply measured thigh and shank signed axes and sensitivities.")
        simulated = knee_angle.is_simulated(folder, meta, summary, calibration)
        if simulated and not knee_angle.is_simulated(folder, meta, summary, {"thigh": {}, "shank": {}}):
            raise ValueError("A simulated calibration cannot validate a recorded rig session.")
        zero = walking_pass.bounds(zero_interval, "reviewed straight, still zero_interval on the aligned clock")
        if not isinstance(windows, list) or len(windows) != len(knee_angle.RIG_ANGLES) * len(knee_angle.RIG_REPEATS):
            raise ValueError("Review all five positions and three repeats and enter 15 observed goniometer readings.")
        fields = ("start_s", "end_s", "nominal_deg", "reference_deg", "repeat")
        for w in windows:
            if not isinstance(w, dict) or not all(logger.number(w.get(k)) for k in fields):
                raise ValueError("Each hold needs aligned start_s/end_s, nominal_deg, repeat and the observed reference_deg.")
        quality = align.process(folder)
        if not quality["knee_angle_usable"] or any(q.get("flags") for q in quality["devices"].values()):
            raise ValueError("Rig comparison requires passing sync and two clean pod streams: "
                             + str(quality["sync"].get("reason") or quality["flags"] or "sensor flags"))
        cues = json.loads((folder / "cues.json").read_text(encoding="utf-8"))
        available = _rig_form(folder, quality, cues, hold_guard_s=.10)["windows"]
        limits = {(w["nominal_deg"], w["repeat"]): (w["start_s"], w["end_s"]) for w in available}
        for w in windows:
            start, end = limits.get((w["nominal_deg"], w["repeat"]), (None, None))
            if (start is None or w["start_s"] < start-knee_angle.TIME_TOLERANCE_S
                    or w["end_s"] > end+knee_angle.TIME_TOLERANCE_S):
                raise ValueError(f"Hold {w['nominal_deg']}°, repeat {w['repeat']}: review the window inside its recorded cue.")
        hardware_check.write_json(folder / "rig_analysis_inputs.json",
                                  {"zero_interval": list(zero), "windows": windows, "calibration": calibration})
        def write_windows(file):
            writer = csv.DictWriter(file, fieldnames=fields, extrasaction="ignore")
            writer.writeheader()
            writer.writerows(windows)
        align.write_atomic(folder / "rig_windows.csv", write_windows)
        clean = {k:v for k,v in calibration.items() if k not in ("estimator", "estimator_version", "rig_selection")}
        angles, candidates = {}, {}
        source = "SIMULATED" if simulated else "RECORDED"
        for method, label in orientation.LABELS.items():
            try:
                series = knee_angle.angle_series(folder, dict(clean, estimator=method), zero, .49)
                measured = knee_angle.rig_validation(folder/"rig_windows.csv", series[0], series[3], series[4])
                candidates[method] = dict(measured, estimator=method, label=label, version=orientation.method_version(method))
                angles[method] = series
            except (ValueError, OSError, ArithmeticError) as error:
                candidates[method] = {"status": "unavailable", "passed": False, "source": source, "estimator": method,
                                      "label": label, "mean_absolute_error_deg": None, "reason": str(error), "holds": []}
        winner = _choose_estimator(candidates)
        display = winner or next(iter(angles), None)
        base = candidates[display] if display else {"test_id":"B4", "holds":[], "mean_absolute_error_deg":None}
        report = dict(base, selected_estimator=winner, trace_estimator=display, estimators=candidates, source=source,
                      status="pass" if winner else "SIMULATED" if simulated else "fail", passed=bool(winner),
                      selection_note="VQF requires a recorded 15-hold pass and lower mean absolute error than complementary tilt. A tie retains complementary tilt.")
        if display:
            knee_angle.write_series(folder, angles[display])
        if winner:
            gate = {"session_id": meta["session_id"], "source": "RECORDED", "status":"pass",
                    "complementary_mae_deg": candidates[orientation.COMPLEMENTARY].get("mean_absolute_error_deg"),
                    "vqf_6d_mae_deg": candidates[orientation.VQF_6D].get("mean_absolute_error_deg")}
            hardware_check.write_json(folder / "rig_calibration.json",
                dict(clean, estimator=winner, estimator_version=orientation.method_version(winner), rig_selection=gate))
        hardware_check.write_json(folder / "rig_validation.json", report)
        outcome.update(status="pass" if winner else "review", rig_validation=report, provenance=source,
                       selected_estimator=winner)
        for candidate in candidates.values():
            error = candidate["mean_absolute_error_deg"]
            detail = (f"{len(candidate['holds'])} holds, mean absolute error {error:.3f}°, target ≤{knee_angle.RIG_TARGET_DEG}°."
                      if error is not None else candidate.get("reason", "Comparison unavailable."))
            outcome["checks"].append({"name": candidate["label"], "status": "pass" if candidate["passed"] else "review",
                                      "detail": detail})
        outcome["checks"].append({"name": "Rig estimator selection", "status": outcome["status"],
            "detail": f"Selected {orientation.LABELS[winner]}." if winner else "A comparable recorded rig pass is required."})
    except (OSError, ValueError, TypeError, KeyError, csv.Error) as exc:
        outcome["checks"].append({"name": "Rig validation", "status": "review", "detail": str(exc)})
    return _save_result(folder, "rig", outcome, summary)


def _flexion_files(folder, standing, source):
    """Export an unwrapped relative curve plus the independently referenced anatomical curve."""
    columns = ("t_s", "knee_angle_deg")
    times, wrapped = map(list, zip(*knee_angle.read_csv(folder / "knee_angle.csv", columns)))
    inputs = hardware_check.read_json(folder / "flexion_analysis_inputs.json")
    estimator = inputs["calibration"].get("estimator", orientation.COMPLEMENTARY)
    anchor = next(i for i, t in enumerate(times) if t >= inputs["zero_interval"][0] - knee_angle.TIME_TOLERANCE_S)
    relative = walking_pass.unwrap_angles(wrapped, anchor)
    anatomical = [v + standing for v in relative] if standing is not None else None
    def write_rows(stream):
        writer = csv.writer(stream)
        writer.writerow(["t_s", "standing_relative_deg", "anatomical_deg", "provenance", "estimator"])
        for i, t in enumerate(times):
            writer.writerow([t, relative[i], anatomical[i] if anatomical is not None else None, source, estimator])
    align.write_atomic(folder / "flexion_angles.csv", write_rows)
    values = anatomical if anatomical is not None else relative
    label = "Anatomical knee flexion" if anatomical is not None else "Standing-relative knee flexion"
    trace = align.Capture(0, times, list(range(len(times))), [(v,) for v in values])
    low, high = min(values)-1, max(values)+1
    path = dual_bench.path_data(trace, 0, times[0], times[-1], low, high, 76, 75, 770, 180)
    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 310"><title>{label} against aligned time</title>',
           '<rect width="100%" height="100%" fill="white"/><g font-family="sans-serif" fill="#15313f">',
           f'<text x="24" y="31" font-size="21">{label} (degrees)</text>',
           f'<text x="24" y="55">{source} · {orientation.LABELS[estimator]} · Signed pod axes.</text>']
    for fraction in (0, .5, 1):
        y, x = 255-180*fraction, 76+770*fraction
        svg.append(f'<path d="M76 {y}h770" stroke="#d6e0e6"/><text x="67" y="{y+4}" text-anchor="end">{low+(high-low)*fraction:.1f}°</text>'
                   f'<text x="{x}" y="277" text-anchor="middle">{times[0]+(times[-1]-times[0])*fraction:.1f}</text>')
    svg += [f'<path d="{path}" fill="none" stroke="#086858" stroke-width="1.6"/>',
            '<text x="455" y="302" text-anchor="middle">Aligned time (s)</text></g></svg>']
    align.write_atomic(folder / "flexion_angle.svg", lambda f: f.write("".join(svg)))
    return {"frame": "anatomical" if anatomical is not None else "standing_relative",
            "sample_count": len(times), "standing_goniometer_deg": standing, "estimator": estimator,
            "angle_file": "flexion_angles.csv", "plot": "flexion_angle.svg"}


@_one_analysis
def analyze_flexion(folder: Path, calibration: dict, zero_interval, standing_goniometer_deg=None) -> dict:
    """Produce signed flexion versus time. A goniometer offset must come from the same zero pose."""
    folder = Path(folder)
    meta = hardware_check.read_json(folder / "session.json")
    if meta.get("protocol") != "flexion":
        raise ValueError("Choose a flexion protocol recording.")
    status = hardware_check.read_json(folder / "capture_status.json")
    if status.get("status") in {"connecting", "recording"}:
        raise ValueError("Wait until the flexion recording finishes.")
    summary = hardware_check.read_json(folder / "bench_summary.json")
    for name in ("knee_angle.csv", "flexion_angles.csv", "flexion_angle.svg"):
        (folder / name).unlink(missing_ok=True)
    outcome = {"status": "review", "checks": [], "flexion": None}
    try:
        if status.get("status") != "complete" or summary.get("acquisition_status") != "pass":
            raise ValueError("Use a complete flexion capture with passing two-pod quality.")
        if not isinstance(calibration, dict) or not all(isinstance(calibration.get(p), dict) for p in knee_angle.PODS):
            raise ValueError("Supply the signed axes and sensitivities from the verified rig profile.")
        if (knee_angle.is_simulated(folder, meta, summary, calibration)
                and not knee_angle.is_simulated(folder, meta, summary, {"thigh": {}, "shank": {}})):
            raise ValueError("A simulated calibration cannot calibrate a recorded flexion trial.")
        zero = walking_pass.bounds(zero_interval, "aligned, quiet standing-zero interval")
        existing = (meta.get("reference") or {}).get("standing_goniometer_deg")
        standing = (walking_pass.unique_reference(existing, standing_goniometer_deg, "signed angle in the same zero pose")
                    if existing is not None or standing_goniometer_deg is not None else None)
        qc = align.process(folder)
        if not qc["knee_angle_usable"]:
            raise ValueError(f"Pod alignment prevents a flexion trace: {qc['sync'].get('reason',qc['sync']['status'])}.")
        hardware_check.write_json(folder / "flexion_calibration.json", calibration)
        hardware_check.write_json(folder / "flexion_analysis_inputs.json",
                                  {"zero_interval": list(zero), "standing_goniometer_deg": standing, "calibration": calibration})
        _, source, _ = knee_angle.process_session(folder, folder / "flexion_calibration.json", zero, .49, None)
        details = _flexion_files(folder, standing, source)
        outcome.update(status="pass" if source == "RECORDED" else "review", flexion=details, provenance=source)
        outcome["checks"].append({"name": "Calibrated flexion time course", "status": outcome["status"],
             "detail": f"{details['sample_count']} aligned samples. Angle frame: {details['frame']}. See flexion_angle.svg."})
    except (OSError, ValueError, TypeError, KeyError, csv.Error) as exc:
        outcome["checks"].append({"name": "Flexion time course", "status": "review", "detail": str(exc)})
    return _save_result(folder, "flexion", outcome, summary)
