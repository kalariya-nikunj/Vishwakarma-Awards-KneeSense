"""Decode KneeSense pod BLE notifications (packet layout v1) for 04_software/code/logger.py.

Layout: 04_software/DATA_FORMAT.md section 3. Owner: CLAUDE (T09).

Use with the logger:
    PYTHONPATH=../../01_hardware/firmware python3 logger.py ble \
        --metadata session-input.json --adapter kneesense_ble_adapter \
        --device KS-THIGH --device KS-SHANK

`encode()` mirrors the firmware and exists only for tests and fixtures.
"""

from __future__ import annotations

import struct
import sys

PACKET_VERSION = 1
SERVICE_UUID = "831692ae-13d6-4d1d-b4a0-5f63f3dc99c1"
DATA_UUID = "9c0c8873-4ac1-447e-930a-798d99c4b733"
NOTIFY_UUIDS = {"KS-THIGH": DATA_UUID, "KS-SHANK": DATA_UUID}

DEVICE_IDS = {"KS-THIGH": 1, "KS-SHANK": 2}
HEADER = struct.Struct("<BBBBI")
RECORDS = {
    "KS-THIGH": struct.Struct("<I6h"),
    "KS-SHANK": struct.Struct("<I6h4H"),
}
MOTION = ("ax", "ay", "az", "gx", "gy", "gz")
FSR = ("fsr_heel", "fsr_mt1", "fsr_mt5", "fsr_toe")
MAX_SAMPLES = 8

FLAG_HAS_FSR = 0x01
FLAG_LATE = 0x02
FLAG_IMU_ERROR = 0x04
FLAG_OVERFLOW = 0x08
FLAG_NAMES = {FLAG_LATE: "LATE", FLAG_IMU_ERROR: "IMU_ERROR", FLAG_OVERFLOW: "OVERFLOW"}

WRAP = 1 << 32
HALF_WRAP = 1 << 31

# Per-pod decoder state: clock unwrapping, reboot detection, flag counts.
_state: dict[str, dict] = {}
FLAG_COUNTS: dict[str, dict[str, int]] = {}


def reset() -> None:
    """Forget all per-pod state (new recording or tests)."""
    _state.clear()
    FLAG_COUNTS.clear()


def decode(device_name: str, payload: bytes) -> list[dict]:
    """Return one sample mapping per board sample, or raise ValueError for a bad packet.

    The whole packet is checked before anything is returned, so a bad packet
    never yields partial samples.
    """
    if device_name not in RECORDS:
        raise ValueError(f"unknown pod {device_name!r}")
    record = RECORDS[device_name]
    if len(payload) < HEADER.size:
        raise ValueError("packet shorter than header")
    version, device_id, count, flags, seq0 = HEADER.unpack_from(payload, 0)
    if version != PACKET_VERSION:
        raise ValueError(f"packet version {version}, expected {PACKET_VERSION}")
    if device_id != DEVICE_IDS[device_name]:
        raise ValueError(f"packet device_id {device_id} does not match {device_name}")
    if not 1 <= count <= MAX_SAMPLES:
        raise ValueError(f"sample count {count} outside 1-{MAX_SAMPLES}")
    if len(payload) != HEADER.size + count * record.size:
        raise ValueError(f"packet length {len(payload)} does not match {count} samples")
    has_fsr = device_name == "KS-SHANK"
    if bool(flags & FLAG_HAS_FSR) != has_fsr or flags & 0xF0:
        raise ValueError(f"unexpected flags 0x{flags:02x} for {device_name}")

    state = _state.setdefault(device_name, {"last_seq": None, "last_raw": None, "high": 0})
    if state["last_seq"] is not None and seq0 <= state["last_seq"]:
        raise ValueError(f"{device_name} sequence went back ({seq0} after {state['last_seq']}); pod rebooted?")

    last_raw, high = state["last_raw"], state["high"]
    samples = []
    for index in range(count):
        fields = record.unpack_from(payload, HEADER.size + index * record.size)
        raw_t = fields[0]
        if last_raw is not None and raw_t < last_raw and last_raw - raw_t > HALF_WRAP:
            high += WRAP
        elif last_raw is not None and raw_t < last_raw:
            raise ValueError(f"{device_name} timestamp went back inside the stream")
        last_raw = raw_t
        sample = {"seq": seq0 + index, "t_dev_us": high + raw_t}
        sample.update(zip(MOTION, fields[1:7]))
        if has_fsr:
            values = fields[7:11]
            if any(value > 4095 for value in values):
                raise ValueError("FSR value above 12-bit range")
            sample.update(zip(FSR, values))
        samples.append(sample)

    state.update(last_seq=seq0 + count - 1, last_raw=last_raw, high=high)
    counts = FLAG_COUNTS.setdefault(device_name, {name: 0 for name in FLAG_NAMES.values()})
    for bit, name in FLAG_NAMES.items():
        if flags & bit:
            if counts[name] == 0:
                print(f"{device_name}: firmware flag {name} seen (seq {seq0})", file=sys.stderr)
            counts[name] += 1
    return samples


def encode(device_name: str, seq0: int, samples: list[dict], flags: int = 0) -> bytes:
    """Build a v1 packet the way the firmware does. Tests and fixtures only."""
    record = RECORDS[device_name]
    has_fsr = device_name == "KS-SHANK"
    flags = (flags & ~FLAG_HAS_FSR) | (FLAG_HAS_FSR if has_fsr else 0)
    body = b"".join(
        record.pack(
            sample["t_dev_us"] % WRAP,
            *(sample[name] for name in MOTION),
            *((sample[name] for name in FSR) if has_fsr else ()),
        )
        for sample in samples
    )
    return HEADER.pack(PACKET_VERSION, DEVICE_IDS[device_name], len(samples), flags, seq0) + body


def test_pattern(device_name: str, seq: int) -> dict:
    """Values the firmware sends with TEST_PATTERN 1 (timestamps excluded)."""
    sample = {
        "ax": seq & 0x7FFF, "ay": -(seq & 0x7FFF), "az": 1000,
        "gx": seq % 360, "gy": -(seq % 360), "gz": 0,
    }
    if device_name == "KS-SHANK":
        sample.update(fsr_heel=seq % 4096, fsr_mt1=(seq + 1024) % 4096,
                      fsr_mt5=(seq + 2048) % 4096, fsr_toe=(seq + 3072) % 4096)
    return sample
