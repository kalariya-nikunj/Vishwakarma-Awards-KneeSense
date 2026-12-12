"""
Exact binary packet specification, validator, and 32-bit timestamp unwrapper
for KneeSense XIAO nRF52840 Sense (LSM6DS3TR-C) BLE sensor pods.

Protocol version: 1 (DRAFT — pending full physical validation)
Byte order: Little-endian
Header: <BBBBI (8 bytes)
KS-THIGH record: <I6h (16 bytes)
KS-SHANK record: <I6h4H (24 bytes)
"""

from __future__ import annotations

from dataclasses import dataclass, field
import struct
from typing import Dict, List, Literal, Optional

BLE_SERVICE_UUID = "831692ae-13d6-4d1d-b4a0-5f63f3dc99c1"
BLE_DATA_CHAR_UUID = "9c0c8873-4ac1-447e-930a-798d99c4b733"

PROTOCOL_VERSION = 1
MIN_SAMPLES_PER_PACKET = 1
MAX_SAMPLES_PER_PACKET = 8

DEVICE_ID_THIGH = 1
DEVICE_ID_SHANK = 2

PodName = Literal["KS-THIGH", "KS-SHANK"]

POD_TO_DEVICE_ID: Dict[PodName, int] = {
    "KS-THIGH": DEVICE_ID_THIGH,
    "KS-SHANK": DEVICE_ID_SHANK,
}

DEVICE_ID_TO_POD: Dict[int, PodName] = {
    DEVICE_ID_THIGH: "KS-THIGH",
    DEVICE_ID_SHANK: "KS-SHANK",
}

HEADER_STRUCT = struct.Struct("<BBBBI")  # version, device_id, count, flags, seq0
THIGH_SAMPLE_STRUCT = struct.Struct("<I6h")  # t_dev_us, ax, ay, az, gx, gy, gz
SHANK_SAMPLE_STRUCT = struct.Struct("<I6h4H")  # t_dev_us, ax..gz, fsr_heel..fsr_toe

HEADER_SIZE = HEADER_STRUCT.size  # 8 bytes
THIGH_RECORD_SIZE = THIGH_SAMPLE_STRUCT.size  # 16 bytes
SHANK_RECORD_SIZE = SHANK_SAMPLE_STRUCT.size  # 24 bytes

# Firmware flag bits
FLAG_HAS_FSR = 0x01
FLAG_LATE = 0x02
FLAG_IMU_ERROR = 0x04
FLAG_OVERFLOW = 0x08
FLAG_RESERVED_MASK = 0xF0

FSR_MAX_ADC = 4095

# 32-bit microsecond wrap constants (wraps every 2^32 us ≈ 4294.967296 s ≈ 71.58 min)
UINT32_MOD = 1 << 32
UINT32_HALF = 1 << 31

# Nominal hardware sensitivities (do NOT apply as calibrated physical units without verification)
NOMINAL_ACCEL_RANGE_G = 8
NOMINAL_GYRO_RANGE_DPS = 2000
NOMINAL_ACCEL_MG_PER_LSB = 0.244
NOMINAL_GYRO_MDPS_PER_LSB = 70.0
TARGET_SAMPLE_RATE_HZ = 100.0

# Threshold for distinguishing genuine 32-bit wrap from an unexpected backward jump / reboot
MAX_VALID_FORWARD_DELTA_US = 60_000_000  # 60 seconds max allowable gap between packets
WRAP_HIGH_THRESHOLD_US = UINT32_MOD - 120_000_000  # last 120 s before wrap
WRAP_LOW_THRESHOLD_US = 120_000_000  # first 120 s after wrap


@dataclass(frozen=True)
class DecodedSample:
    pod_name: PodName
    device_id: int
    seq: int
    t_dev_us: int
    t_dev_unwrapped_us: int
    t_host_ns: int
    ax: int
    ay: int
    az: int
    gx: int
    gy: int
    gz: int
    fsr_heel: Optional[int] = None
    fsr_mt1: Optional[int] = None
    fsr_mt5: Optional[int] = None
    fsr_toe: Optional[int] = None
    imu_error: bool = False
    late: bool = False
    overflow: bool = False

    def to_telemetry_dict(self) -> Dict[str, object]:
        return {
            "pod": self.pod_name,
            "device_id": self.device_id,
            "seq": self.seq,
            "t_dev_us": self.t_dev_us,
            "t_dev_unwrapped_us": self.t_dev_unwrapped_us,
            "t_host_ns": self.t_host_ns,
            "ax": self.ax,
            "ay": self.ay,
            "az": self.az,
            "gx": self.gx,
            "gy": self.gy,
            "gz": self.gz,
            "fsr_heel": self.fsr_heel,
            "fsr_mt1": self.fsr_mt1,
            "fsr_mt5": self.fsr_mt5,
            "fsr_toe": self.fsr_toe,
            "imu_error": self.imu_error,
            "late": self.late,
            "overflow": self.overflow,
        }


@dataclass(frozen=True)
class PacketDecodeResult:
    valid: bool
    error_reason: Optional[str] = None
    reboot_detected: bool = False
    version: Optional[int] = None
    device_id: Optional[int] = None
    count: int = 0
    flags: int = 0
    seq0: Optional[int] = None
    has_fsr: bool = False
    flag_late: bool = False
    flag_imu_error: bool = False
    flag_overflow: bool = False
    sequence_gap: int = 0
    timestamp_gaps: int = 0
    samples: List[DecodedSample] = field(default_factory=list)


class PodPacketDecoder:
    """
    Stateful per-pod binary notification decoder and stream integrity tracker.
    Validates an entire BLE notification before mutating state or emitting samples.
    """

    def __init__(self, expected_pod: PodName) -> None:
        if expected_pod not in POD_TO_DEVICE_ID:
            raise ValueError(f"Unsupported pod name: {expected_pod}")
        self.expected_pod: PodName = expected_pod
        self.expected_device_id: int = POD_TO_DEVICE_ID[expected_pod]
        self.reset()

    def reset(self) -> None:
        self.last_seq: Optional[int] = None
        self.last_raw_t_dev_us: Optional[int] = None
        self.last_unwrapped_t_dev_us: Optional[int] = None
        self.wrap_epoch: int = 0

        self.total_notifications: int = 0
        self.total_valid_notifications: int = 0
        self.total_invalid_notifications: int = 0
        self.total_valid_samples: int = 0
        self.missing_sample_count: int = 0
        self.sequence_gap_events: int = 0
        self.timestamp_gap_events: int = 0
        self.reboot_events: int = 0

        self.flag_late_packets: int = 0
        self.flag_imu_error_packets: int = 0
        self.flag_overflow_packets: int = 0

        self.first_unwrapped_t_us: Optional[int] = None
        self.last_valid_host_ns: Optional[int] = None
        self.last_error_reason: Optional[str] = None
        self._rolling_timestamps_us: List[int] = []

    def _reject(self, reason: str, reboot: bool = False) -> PacketDecodeResult:
        self.total_invalid_notifications += 1
        self.last_error_reason = reason
        if reboot:
            self.reboot_events += 1
        return PacketDecodeResult(
            valid=False,
            error_reason=reason,
            reboot_detected=reboot,
        )

    def decode_notification(
        self, payload: bytes, t_host_ns: int
    ) -> PacketDecodeResult:
        """
        Strictly validate and decode one raw BLE notification payload.
        Either all samples in the notification are accepted, or the entire
        notification is rejected without altering stream state.
        """
        self.total_notifications += 1

        if len(payload) < HEADER_SIZE:
            return self._reject(
                f"Notification too short: {len(payload)} bytes (minimum {HEADER_SIZE})."
            )

        version, device_id, count, flags, seq0 = HEADER_STRUCT.unpack_from(payload, 0)

        if version != PROTOCOL_VERSION:
            return self._reject(
                f"Unsupported protocol version {version} (expected {PROTOCOL_VERSION})."
            )

        if device_id != self.expected_device_id:
            return self._reject(
                f"Device ID mismatch: packet has {device_id}, expected {self.expected_device_id} ({self.expected_pod})."
            )

        if count < MIN_SAMPLES_PER_PACKET or count > MAX_SAMPLES_PER_PACKET:
            return self._reject(
                f"Invalid sample count {count} (must be between {MIN_SAMPLES_PER_PACKET} and {MAX_SAMPLES_PER_PACKET})."
            )

        if (flags & FLAG_RESERVED_MASK) != 0:
            return self._reject(
                f"Unexpected reserved firmware flag bits set: 0x{flags:02X}."
            )

        has_fsr = bool(flags & FLAG_HAS_FSR)
        expected_has_fsr = self.expected_device_id == DEVICE_ID_SHANK
        if has_fsr != expected_has_fsr:
            return self._reject(
                f"HAS_FSR flag mismatch for {self.expected_pod}: got {int(has_fsr)}, expected {int(expected_has_fsr)}."
            )

        record_size = SHANK_RECORD_SIZE if expected_has_fsr else THIGH_RECORD_SIZE
        expected_len = HEADER_SIZE + (count * record_size)
        if len(payload) != expected_len:
            return self._reject(
                f"Packet length mismatch: got {len(payload)} bytes, expected {expected_len} for count={count}."
            )

        flag_late = bool(flags & FLAG_LATE)
        flag_imu_error = bool(flags & FLAG_IMU_ERROR)
        flag_overflow = bool(flags & FLAG_OVERFLOW)

        # Validate sequence number against previous packet before decoding records
        seq_gap = 0
        if self.last_seq is not None:
            expected_seq0 = (self.last_seq + 1) & 0xFFFFFFFF
            if seq0 != expected_seq0:
                delta_seq = (seq0 - self.last_seq) & 0xFFFFFFFF
                # A small forward gap means dropped samples; a large jump (backward / reset to 0) means reboot
                if delta_seq == 0 or delta_seq > 100_000:
                    return self._reject(
                        f"Pod reboot or sequence regression detected: seq0={seq0}, previous seq={self.last_seq}.",
                        reboot=True,
                    )
                seq_gap = delta_seq - 1

        # Decode and validate every sample in a staging list (atomic acceptance)
        staged_samples: List[DecodedSample] = []
        sim_last_raw_t = self.last_raw_t_dev_us
        sim_last_unwrapped_t = self.last_unwrapped_t_dev_us
        sim_wrap_epoch = self.wrap_epoch
        packet_timestamp_gaps = 0

        for idx in range(count):
            offset = HEADER_SIZE + idx * record_size
            if expected_has_fsr:
                (
                    t_dev_us,
                    ax,
                    ay,
                    az,
                    gx,
                    gy,
                    gz,
                    fsr_heel,
                    fsr_mt1,
                    fsr_mt5,
                    fsr_toe,
                ) = SHANK_SAMPLE_STRUCT.unpack_from(payload, offset)
                if (
                    fsr_heel > FSR_MAX_ADC
                    or fsr_mt1 > FSR_MAX_ADC
                    or fsr_mt5 > FSR_MAX_ADC
                    or fsr_toe > FSR_MAX_ADC
                ):
                    return self._reject(
                        f"FSR reading out of range (0-{FSR_MAX_ADC}) in sample {idx}: "
                        f"({fsr_heel}, {fsr_mt1}, {fsr_mt5}, {fsr_toe})."
                    )
            else:
                t_dev_us, ax, ay, az, gx, gy, gz = THIGH_SAMPLE_STRUCT.unpack_from(
                    payload, offset
                )
                fsr_heel = fsr_mt1 = fsr_mt5 = fsr_toe = None

            # Validate and unwrap 32-bit microsecond timestamp
            if sim_last_raw_t is None:
                unwrapped_t = t_dev_us
            else:
                if t_dev_us >= sim_last_raw_t:
                    delta_us = t_dev_us - sim_last_raw_t
                    if delta_us == 0:
                        return self._reject(
                            f"Non-advancing device timestamp at sample {idx}: t_dev_us={t_dev_us}."
                        )
                    if delta_us > MAX_VALID_FORWARD_DELTA_US:
                        return self._reject(
                            f"Unreasonable forward timestamp jump ({delta_us} us) at sample {idx}."
                        )
                    unwrapped_t = sim_wrap_epoch * UINT32_MOD + t_dev_us
                else:
                    # Check whether this is a legitimate 32-bit wrap (near 2^32 -> near 0)
                    is_valid_wrap = (
                        sim_last_raw_t >= WRAP_HIGH_THRESHOLD_US
                        and t_dev_us <= WRAP_LOW_THRESHOLD_US
                    )
                    if not is_valid_wrap:
                        return self._reject(
                            f"Device timestamp moved backwards unexpectedly: {t_dev_us} < {sim_last_raw_t}."
                        )
                    sim_wrap_epoch += 1
                    unwrapped_t = sim_wrap_epoch * UINT32_MOD + t_dev_us
                    delta_us = unwrapped_t - (sim_last_unwrapped_t or 0)
                    if delta_us <= 0 or delta_us > MAX_VALID_FORWARD_DELTA_US:
                        return self._reject(
                            f"Invalid wrapped timestamp delta ({delta_us} us) at sample {idx}."
                        )

                # Flag timestamp gap if delta exceeds 1.5x nominal 10 ms tick (> 15,000 us)
                if sim_last_unwrapped_t is not None and (unwrapped_t - sim_last_unwrapped_t) > 15_000:
                    packet_timestamp_gaps += 1

            sim_last_raw_t = t_dev_us
            sim_last_unwrapped_t = unwrapped_t

            sample_seq = (seq0 + idx) & 0xFFFFFFFF
            staged_samples.append(
                DecodedSample(
                    pod_name=self.expected_pod,
                    device_id=device_id,
                    seq=sample_seq,
                    t_dev_us=t_dev_us,
                    t_dev_unwrapped_us=unwrapped_t,
                    t_host_ns=t_host_ns,
                    ax=ax,
                    ay=ay,
                    az=az,
                    gx=gx,
                    gy=gy,
                    gz=gz,
                    fsr_heel=fsr_heel,
                    fsr_mt1=fsr_mt1,
                    fsr_mt5=fsr_mt5,
                    fsr_toe=fsr_toe,
                    imu_error=flag_imu_error,
                    late=flag_late,
                    overflow=flag_overflow,
                )
            )

        # Commit validated state atomically
        self.total_valid_notifications += 1
        self.total_valid_samples += len(staged_samples)
        self.last_seq = staged_samples[-1].seq
        self.last_raw_t_dev_us = sim_last_raw_t
        self.last_unwrapped_t_dev_us = sim_last_unwrapped_t
        self.wrap_epoch = sim_wrap_epoch
        self.last_valid_host_ns = t_host_ns

        if self.first_unwrapped_t_us is None and staged_samples:
            self.first_unwrapped_t_us = staged_samples[0].t_dev_unwrapped_us

        if seq_gap > 0:
            self.missing_sample_count += seq_gap
            self.sequence_gap_events += 1
        if packet_timestamp_gaps > 0:
            self.timestamp_gap_events += packet_timestamp_gaps

        if flag_late:
            self.flag_late_packets += 1
        if flag_imu_error:
            self.flag_imu_error_packets += 1
        if flag_overflow:
            self.flag_overflow_packets += 1

        # Maintain rolling 200-sample (~2 s) timestamp window for live rate calculation
        for s in staged_samples:
            self._rolling_timestamps_us.append(s.t_dev_unwrapped_us)
        if len(self._rolling_timestamps_us) > 200:
            self._rolling_timestamps_us = self._rolling_timestamps_us[-200:]

        return PacketDecodeResult(
            valid=True,
            version=version,
            device_id=device_id,
            count=count,
            flags=flags,
            seq0=seq0,
            has_fsr=has_fsr,
            flag_late=flag_late,
            flag_imu_error=flag_imu_error,
            flag_overflow=flag_overflow,
            sequence_gap=seq_gap,
            timestamp_gaps=packet_timestamp_gaps,
            samples=staged_samples,
        )

    def get_rolling_rate_hz(self) -> Optional[float]:
        n = len(self._rolling_timestamps_us)
        if n < 2:
            return None
        span_us = self._rolling_timestamps_us[-1] - self._rolling_timestamps_us[0]
        if span_us <= 0:
            return None
        return round((n - 1) / (span_us / 1_000_000.0), 2)

    def get_total_rate_hz(self) -> Optional[float]:
        if (
            self.total_valid_samples < 2
            or self.first_unwrapped_t_us is None
            or self.last_unwrapped_t_dev_us is None
        ):
            return None
        span_us = self.last_unwrapped_t_dev_us - self.first_unwrapped_t_us
        if span_us <= 0:
            return None
        return round((self.total_valid_samples - 1) / (span_us / 1_000_000.0), 2)
