"""Record one or two KneeSense pods, or replay a session as a simulated fixture."""

from __future__ import annotations

import argparse
import asyncio
import csv
from collections.abc import Mapping
from contextlib import AsyncExitStack, ExitStack
from dataclasses import dataclass
from importlib import import_module
import json
import math
from pathlib import Path
import re
import sys
import time


MOTION_FIELDS = ("ax", "ay", "az", "gx", "gy", "gz")
FSR_FIELDS = ("fsr_heel", "fsr_mt1", "fsr_mt5", "fsr_toe")
SAMPLE_FIELDS = ("seq", "t_dev_us", *MOTION_FIELDS)
RAW_FIELDS = (*SAMPLE_FIELDS[:2], "t_host_ns", *MOTION_FIELDS, *FSR_FIELDS)
DEVICES = ("KS-THIGH", "KS-SHANK")
SIMULATION_PREFIX = "SIMULATED_"
DEFAULT_DATA = Path(__file__).resolve().parents[2] / "data"
DEFAULT_PLAYBACK_DATA = DEFAULT_DATA.with_name("simulated_data")
MAX_SERIAL_LINE = 4096
SESSION_FIELDS = {
    "session_id", "participant", "age_group", "age", "sex", "height_cm",
    "weight_kg", "leg", "task", "trial", "firmware_version", "sample_rate_hz",
    "accel_range_g", "gyro_range_dps", "fsr_resistors_ohm", "mounting",
    "reference", "notes",
}
TASKS = {"walk10m", "chairstand30", "standing", "rig", "sync_bench"}


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def read_metadata(path, replay_id=None):
    with path.open(encoding="utf-8") as stream:
        metadata = json.load(stream)

    if not isinstance(metadata, dict) or metadata.keys() != SESSION_FIELDS:
        raise ValueError("session.json must have the fields listed in DATA_FORMAT.md")
    if any(type(metadata[key]) is not str for key in (
        "session_id", "participant", "age_group", "sex", "leg",
        "firmware_version", "mounting", "notes", "task",
    )):
        raise ValueError("session.json text fields must contain strings")
    source_simulated = metadata["session_id"].upper().startswith(SIMULATION_PREFIX)
    if replay_id is not None:
        if not replay_id.startswith(SIMULATION_PREFIX):
            raise ValueError(f"playback session IDs must start with {SIMULATION_PREFIX}")
        metadata["session_id"] = replay_id
        metadata["notes"] = f"SIMULATED playback. {metadata['notes']}".rstrip()
    elif source_simulated:
        raise ValueError(f"{SIMULATION_PREFIX} is reserved for simulated sessions")

    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}", metadata["session_id"]):
        raise ValueError("session_id must contain up to 96 letters, digits, underscores or hyphens")
    if metadata["task"] not in TASKS:
        raise ValueError("task must be one of the values in DATA_FORMAT.md")
    participant = metadata["participant"]
    anonymous_session = source_simulated or metadata["task"] in {"rig", "sync_bench"}
    if not re.fullmatch(r"P[0-9]{2,}", participant) and not (anonymous_session and participant == ""):
        raise ValueError("participant must be a code such as P02, or blank for bench and simulated sessions")
    if metadata["age_group"] not in {"", "18-30", "31-54", "55+"}:
        raise ValueError("age_group must use the values in DATA_FORMAT.md")
    if metadata["age"] is not None and (type(metadata["age"]) is not int or metadata["age"] < 0):
        raise ValueError("age must be a nonnegative integer or null")
    if type(metadata["trial"]) is not int or metadata["trial"] < 1:
        raise ValueError("trial must be a positive integer")
    for key in ("sample_rate_hz", "accel_range_g", "gyro_range_dps"):
        if not number(metadata[key]) or metadata[key] <= 0:
            raise ValueError(f"{key} must be a positive number")
    for key in ("height_cm", "weight_kg"):
        if metadata[key] is not None and (not number(metadata[key]) or metadata[key] <= 0):
            raise ValueError(f"{key} must be a positive number or null")

    resistors = metadata["fsr_resistors_ohm"]
    if (
        not isinstance(resistors, dict)
        or resistors.keys() != {"heel", "mt1", "mt5", "toe"}
        or any(not number(value) or value < 0 for value in resistors.values())
    ):
        raise ValueError("fsr_resistors_ohm needs four nonnegative values")
    reference = metadata["reference"]
    if (
        not isinstance(reference, dict)
        or reference.keys() != {"stopwatch_s", "video_file", "manual_count", "goniometer_deg"}
        or type(reference["video_file"]) is not str
        or any(reference[key] is not None and not number(reference[key])
               for key in ("stopwatch_s", "manual_count", "goniometer_deg"))
    ):
        raise ValueError("reference must use the fields and types listed in DATA_FORMAT.md")
    return metadata


def sample_row(device, sample, t_host_ns):
    fields = SAMPLE_FIELDS + FSR_FIELDS if device == "KS-SHANK" else SAMPLE_FIELDS
    if not isinstance(sample, Mapping) or sample.keys() != set(fields):
        raise ValueError("sample fields do not match the pod")
    if any(type(sample[field]) is not int for field in fields):
        raise ValueError("samples must contain integer values")
    if sample["seq"] < 0 or sample["t_dev_us"] < 0 or t_host_ns < 0:
        raise ValueError("sequence and timestamp values must be nonnegative")
    if device == "KS-SHANK" and any(not 0 <= sample[field] <= 4095 for field in FSR_FIELDS):
        raise ValueError("FSR values must be between 0 and 4095")
    return {**sample, "t_host_ns": t_host_ns}


@dataclass
class PodCounters:
    samples: int = 0
    previous_count: int = 0
    missing: int = 0
    discontinuities: int = 0
    invalid: int = 0
    last_seq: int | None = None

    def add(self, seq):
        if self.last_seq is not None:
            step = seq - self.last_seq
            if step > 1:
                self.missing += step - 1
            elif step <= 0:
                self.discontinuities += 1
        self.last_seq = seq
        self.samples += 1


class Capture:
    def __init__(self, files, folder, metadata, devices):
        folder.mkdir(parents=True, exist_ok=False)
        self.writers = {}
        self.streams = {}
        self.counters = {}
        for device in devices:
            stream = files.enter_context((folder / f"{device}_raw.csv").open(
                "x", encoding="utf-8", newline=""
            ))
            self.streams[device] = stream
            self.writers[device] = csv.DictWriter(stream, fieldnames=RAW_FIELDS)
            self.writers[device].writeheader()
            self.counters[device] = PodCounters()
        with (folder / "session.json").open("x", encoding="utf-8") as stream:
            json.dump(metadata, stream, indent=2, allow_nan=False)
            stream.write("\n")
        self.last_report = time.monotonic()
        self.error = None

    def record(self, device, sample, t_host_ns):
        try:
            row = sample_row(device, sample, t_host_ns)
        except ValueError:
            self.counters[device].invalid += 1
            return
        self.writers[device].writerow(row)
        self.counters[device].add(row["seq"])

    def report(self, *, final=False):
        now = time.monotonic()
        elapsed = now - self.last_report
        if not final and elapsed < 1:
            return
        for device, counts in self.counters.items():
            self.streams[device].flush()
            latest_rate = "" if final else f"{(counts.samples - counts.previous_count) / elapsed:.1f} samples/s, "
            print(
                f"{device}: {latest_rate}{counts.samples} total, {counts.missing} missing, "
                f"{counts.discontinuities} non-increasing sequences, {counts.invalid} invalid",
                file=sys.stderr,
            )
            counts.previous_count = counts.samples
        self.last_report = now

    def write_status(self, folder, status):
        summary = {
            "status": status,
            "pods": {
                device: {
                    "samples": counts.samples,
                    "estimated_missing": counts.missing,
                    "non_increasing_sequences": counts.discontinuities,
                    "invalid": counts.invalid,
                }
                for device, counts in self.counters.items()
            },
        }
        pending = folder / ".capture_status.tmp"
        with pending.open("x", encoding="utf-8") as stream:
            json.dump(summary, stream, indent=2)
            stream.write("\n")
        pending.replace(folder / "capture_status.json")


def parse_devices(specifications, *, allow_name):
    devices = {}
    for specification in specifications:
        device, separator, target = specification.partition("=")
        if device not in DEVICES or device in devices:
            raise ValueError("use each of KS-THIGH and KS-SHANK at most once")
        if (separator and not target.strip()) or (not separator and not allow_name):
            raise ValueError("use one DEVICE=TARGET assignment per pod")
        devices[device] = target.strip() or None
    targets = [target.casefold() for target in devices.values() if target is not None]
    if len(set(targets)) != len(targets):
        raise ValueError("each pod needs a distinct device target")
    return devices


async def discover_pods(bleak, devices):
    discovered = await bleak.BleakScanner.discover(timeout=10, return_adv=True)
    found = {address.casefold(): (pod, adv.local_name) for address, (pod, adv) in discovered.items()}
    selected = {}
    for device, target in devices.items():
        if target is None:
            matches = [pod for pod, name in found.values() if name == device]
            if len(matches) > 1:
                raise RuntimeError(f"multiple pods advertise {device}; select one using DEVICE=ADDRESS")
            if not matches:
                raise RuntimeError(f"BLE discovery found no pod advertising {device}")
            selected[device] = matches[0]
        else:
            if target.casefold() not in found:
                raise RuntimeError(f"BLE discovery did not find the assigned address for {device}")
            pod, advertised_name = found[target.casefold()]
            if advertised_name is not None and advertised_name != device:
                raise RuntimeError(f"the assigned address for {device} advertises a different name")
            selected[device] = pod
    if len({pod.address.casefold() for pod in selected.values()}) != len(selected):
        raise RuntimeError("the two device selections resolve to the same BLE pod")
    return selected


def load_ble(adapter_name, devices):
    adapter = import_module(adapter_name)
    notifications = getattr(adapter, "NOTIFY_UUIDS", None)
    if (
        not isinstance(notifications, Mapping)
        or any(not isinstance(notifications.get(device), str) or not notifications[device].strip()
               for device in devices)
        or not callable(getattr(adapter, "decode", None))
        or any(hasattr(adapter, hook) and not callable(getattr(adapter, hook))
               for hook in ("start", "stop"))
    ):
        raise ValueError("BLE adapter must supply NOTIFY_UUIDS and decode(device_name, payload)")
    return import_module("bleak"), adapter


async def record_ble(capture, devices, duration, bleak, adapter, *, on_subscribed=None, required_service=None):
    stop_requested = asyncio.Event()
    closing = False

    def disconnect_callback(device):
        def disconnected(_client):
            if not closing and capture.error is None:
                capture.error = f"{device} disconnected"
                stop_requested.set()

        return disconnected

    def notification_callback(device):
        def received(_characteristic, payload):
            if closing or stop_requested.is_set():
                return
            t_host_ns = time.time_ns()
            try:
                samples = iter(adapter.decode(device, bytes(payload)))
                while True:
                    try:
                        sample = next(samples)
                    except StopIteration:
                        break
                    try:
                        capture.record(device, sample, t_host_ns)
                    except OSError as error:
                        capture.error = f"cannot write {device} samples ({type(error).__name__})"
                        stop_requested.set()
                        break
            except Exception:
                capture.counters[device].invalid += 1

        return received

    async def stop_pod(client, device):
        if client.is_connected:
            await asyncio.wait_for(adapter.stop(client, device), timeout=10)

    async with AsyncExitStack() as connections:
        try:
            discovered = await discover_pods(bleak, devices)
            clients = {}
            for device, pod in discovered.items():
                client = bleak.BleakClient(
                    pod, disconnected_callback=disconnect_callback(device)
                )
                await connections.enter_async_context(client)
                clients[device] = client
                if capture.error:
                    return
            for device, client in clients.items():
                if required_service:
                    service = client.services.get_service(required_service)
                    characteristic = service.get_characteristic(adapter.NOTIFY_UUIDS[device]) if service else None
                    if characteristic is None or "notify" not in characteristic.properties:
                        raise RuntimeError(f"{device} lacks the required KneeSense notification characteristic")
                await client.start_notify(adapter.NOTIFY_UUIDS[device], notification_callback(device))
                if hasattr(adapter, "stop"):
                    connections.push_async_callback(stop_pod, client, device)
                if capture.error:
                    return
            if hasattr(adapter, "start"):
                for device, client in clients.items():
                    await asyncio.wait_for(adapter.start(client, device), timeout=10)
                    if capture.error:
                        return

            print("BLE recording started.", file=sys.stderr)
            capture.last_report = time.monotonic()
            deadline = time.monotonic() + duration if duration is not None else math.inf
            if on_subscribed is not None:
                on_subscribed()
            while not stop_requested.is_set() and time.monotonic() < deadline:
                timeout = min(1, max(0, deadline - time.monotonic()))
                try:
                    await asyncio.wait_for(stop_requested.wait(), timeout)
                except asyncio.TimeoutError:
                    capture.report()
        finally:
            closing = True


@dataclass
class SerialFrames:
    buffer: bytes = b""
    discarding: bool = False

    def receive(self, capture, device, chunk, t_host_ns):
        parts = chunk.split(b"\n")
        for part in parts[:-1]:
            line = self.buffer + part
            if not self.discarding:
                self.record_line(capture, device, line, t_host_ns)
            self.buffer = b""
            self.discarding = False
        if not self.discarding:
            self.buffer += parts[-1]
            if len(self.buffer) > MAX_SERIAL_LINE:
                capture.counters[device].invalid += 1
                self.buffer = b""
                self.discarding = True

    @staticmethod
    def record_line(capture, device, line, t_host_ns):
        try:
            if len(line) > MAX_SERIAL_LINE:
                raise ValueError("serial line exceeds limit")
            sample = json.loads(line.decode("utf-8"))
        except (UnicodeError, ValueError):
            capture.counters[device].invalid += 1
            return
        capture.record(device, sample, t_host_ns)


def record_serial(capture, devices, duration, serial, baudrate):
    with ExitStack() as connections:
        ports = {
            device: connections.enter_context(serial.Serial(target, baudrate=baudrate, timeout=0))
            for device, target in devices.items()
        }
        frames = {device: SerialFrames() for device in devices}
        print("Serial recording started.", file=sys.stderr)
        capture.last_report = time.monotonic()
        deadline = time.monotonic() + duration if duration is not None else math.inf
        try:
            while time.monotonic() < deadline:
                got_data = False
                for device, port in ports.items():
                    try:
                        chunk = port.read(min(port.in_waiting or 1, MAX_SERIAL_LINE))
                    except (serial.SerialException, OSError) as error:
                        raise RuntimeError(f"{device} serial read failed") from error
                    if chunk:
                        got_data = True
                        frames[device].receive(capture, device, chunk, time.time_ns())
                capture.report()
                if not got_data:
                    time.sleep(0.01)
        finally:
            for device, frame in frames.items():
                if frame.buffer:
                    capture.counters[device].invalid += 1


def playback_readers(files, source):
    readers = {}
    for device in DEVICES:
        path = source / f"{device}_raw.csv"
        if path.is_file():
            source_stream = files.enter_context(path.open(encoding="utf-8", newline=""))
            reader = csv.DictReader(source_stream, strict=True)
            if reader.fieldnames != list(RAW_FIELDS):
                raise ValueError(f"{path.name} has a different raw CSV header")
            readers[device] = reader
    if not readers:
        raise ValueError("playback needs at least one pod's raw CSV")
    return readers


def playback(capture, readers):
    for device, reader in readers.items():
        fields = SAMPLE_FIELDS + FSR_FIELDS if device == "KS-SHANK" else SAMPLE_FIELDS
        for row in reader:
            try:
                if None in row or (device == "KS-THIGH" and any(row[field] != "" for field in FSR_FIELDS)):
                    raise ValueError("invalid number of sample fields")
                sample = {field: int(row[field]) for field in fields}
                t_host_ns = int(row["t_host_ns"])
            except (TypeError, ValueError):
                capture.counters[device].invalid += 1
                continue
            capture.record(device, sample, t_host_ns)


def cli():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    ble = modes.add_parser("ble", help="record BLE notifications through a firmware adapter")
    ble.add_argument("--adapter", required=True, help="importable firmware adapter module")
    ble.add_argument("--device", action="append", required=True, metavar="DEVICE[=ADDRESS]")
    serial = modes.add_parser("serial", help="record LF-terminated UTF-8 JSON sample objects")
    serial.add_argument("--baudrate", type=int, required=True)
    serial.add_argument("--device", action="append", required=True, metavar="DEVICE=PORT")

    for mode in (ble, serial):
        mode.add_argument("--metadata", type=Path, required=True, help="session.json input")
        mode.add_argument("--duration", type=float, help="recording duration in seconds (default: Ctrl+C)")
        mode.add_argument("--data-dir", type=Path, default=DEFAULT_DATA, help="parent of output sessions")

    replay = modes.add_parser("playback", help="copy a raw session through the logger as simulated data")
    replay.add_argument("source", type=Path, help="directory containing session.json and raw pod CSVs")
    replay.add_argument("--session-id", required=True, help=f"ID beginning with {SIMULATION_PREFIX}")

    replay.add_argument("--data-dir", type=Path, default=DEFAULT_PLAYBACK_DATA, help="parent of output sessions")
    return parser, parser.parse_args()


def main():
    parser, args = cli()
    try:
        with ExitStack() as files:
            live = args.mode != "playback"
            if not live:
                if args.data_dir.resolve().is_relative_to(DEFAULT_DATA.resolve()):
                    raise ValueError("simulated playback must be stored outside the real data directory")
                metadata = read_metadata(args.source / "session.json", args.session_id)
                devices = playback_readers(files, args.source)
            else:
                metadata = read_metadata(args.metadata)
                devices = parse_devices(args.device, allow_name=args.mode == "ble")
                if args.duration is not None and (not math.isfinite(args.duration) or args.duration <= 0):
                    parser.error("--duration must be positive and finite")
                if args.mode == "ble":
                    bleak, adapter = load_ble(args.adapter, devices)
                else:
                    if args.baudrate <= 0:
                        parser.error("--baudrate must be positive")
                    serial = import_module("serial")
                    if not hasattr(serial, "Serial"):
                        raise ValueError("serial recording requires the pyserial package")

            folder = args.data_dir / metadata["session_id"]
            try:
                capture = Capture(files, folder, metadata, devices)
            except FileExistsError as error:
                raise ValueError(f"session already exists: {folder}") from error

            if live:
                capture.write_status(folder, "recording")
            status = "failed"
            try:
                try:
                    if args.mode == "ble":
                        asyncio.run(record_ble(capture, devices, args.duration, bleak, adapter))
                    elif args.mode == "serial":
                        record_serial(capture, devices, args.duration, serial, args.baudrate)
                    else:
                        playback(capture, devices)
                finally:
                    capture.report(final=True)
                if capture.error:
                    raise RuntimeError(capture.error)
                empty = [device for device, counts in capture.counters.items() if not counts.samples]
                if empty:
                    raise RuntimeError(f"no valid samples received for {', '.join(empty)}")
                if any(counts.invalid for counts in capture.counters.values()):
                    status = "invalid"
                    raise RuntimeError("invalid input was discarded; any valid samples were retained")
                status = "complete"
            except KeyboardInterrupt:
                status = "interrupted"
                raise
            finally:
                if live:
                    capture.write_status(folder, status)
    except KeyboardInterrupt:
        print("Recording interrupted. Any written samples were retained.", file=sys.stderr)
        return 130
    except Exception as error:
        print(f"Logger error: {error}", file=sys.stderr)
        return 1
    print(folder)
    return 0


if __name__ == "__main__":
    sys.exit(main())
