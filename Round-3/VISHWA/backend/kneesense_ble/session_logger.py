"""
Raw CSV storage and session metadata writer for KneeSense BLE recordings.

Storage layout:
  data/<session_id>/
    session.json
    KS-THIGH_raw.csv        (created ONLY once valid KS-THIGH samples arrive)
    KS-SHANK_raw.csv        (created ONLY once valid KS-SHANK samples arrive)
    capture_status.json
    diagnostics.json

Exact CSV header:
  seq,t_dev_us,t_host_ns,ax,ay,az,gx,gy,gz,fsr_heel,fsr_mt1,fsr_mt5,fsr_toe
"""

from __future__ import annotations

import atexit
from dataclasses import dataclass
from datetime import datetime, timezone
import json
from pathlib import Path
import re
from typing import Any, Dict, IO, List, Literal, Optional

from .protocol import (
    DecodedSample,
    NOMINAL_ACCEL_RANGE_G,
    NOMINAL_GYRO_RANGE_DPS,
    PacketDecodeResult,
    PodName,
    TARGET_SAMPLE_RATE_HZ,
)
from .sync_validator import PodSyncSamples, evaluate_two_pod_synchronization

RAW_CSV_HEADER = (
    "seq,t_dev_us,t_host_ns,ax,ay,az,gx,gy,gz,fsr_heel,fsr_mt1,fsr_mt5,fsr_toe\n"
)

SUPPORTED_TASKS = ("walk10m", "chairstand30", "standing", "rig", "sync_bench")
SESSION_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$")


@dataclass
class SessionMetadata:
    session_id: str
    participant: str
    age_group: str = ""
    age: Optional[int] = None
    sex: str = ""
    height_cm: Optional[float] = None
    weight_kg: Optional[float] = None
    leg: str = "right"
    task: Literal["walk10m", "chairstand30", "standing", "rig", "sync_bench"] = "walk10m"
    trial: int = 1
    firmware_version: str = "draft-v1"
    sample_rate_hz: float = TARGET_SAMPLE_RATE_HZ
    accel_range_g: int = NOMINAL_ACCEL_RANGE_G
    gyro_range_dps: int = NOMINAL_GYRO_RANGE_DPS
    fsr_resistors_ohm: List[int] | None = None
    mounting: str = "outer_thigh_and_outer_shank"
    reference: str = "uncalibrated_raw_counts"
    notes: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "session_id": self.session_id,
            "participant": self.participant,
            "age_group": self.age_group,
            "age": self.age,
            "sex": self.sex,
            "height_cm": self.height_cm,
            "weight_kg": self.weight_kg,
            "leg": self.leg,
            "task": self.task,
            "trial": self.trial,
            "firmware_version": self.firmware_version,
            "sample_rate_hz": self.sample_rate_hz,
            "accel_range_g": self.accel_range_g,
            "gyro_range_dps": self.gyro_range_dps,
            "fsr_resistors_ohm": self.fsr_resistors_ohm or [10000, 10000, 10000, 10000],
            "mounting": self.mounting,
            "reference": self.reference,
            "notes": self.notes,
        }


class _PodRecordingAccumulator:
    def __init__(self, pod_name: PodName, csv_path: Path) -> None:
        self.pod_name: PodName = pod_name
        self.csv_path: Path = csv_path
        self._handle: Optional[IO[str]] = None
        self.rows_written: int = 0
        self.valid_notifications: int = 0
        self.invalid_notifications: int = 0
        self.sequence_gaps: int = 0
        self.missing_samples: int = 0
        self.timestamp_gaps: int = 0
        self.flag_late_packets: int = 0
        self.flag_imu_error_packets: int = 0
        self.flag_overflow_packets: int = 0
        self.first_seq: Optional[int] = None
        self.last_seq: Optional[int] = None
        self.first_t_dev_unwrapped_us: Optional[int] = None
        self.last_t_dev_unwrapped_us: Optional[int] = None
        self.t_dev_unwrapped_history: List[int] = []
        self.t_host_ns_history: List[int] = []
        self.errors: List[str] = []

    def _ensure_open(self) -> IO[str]:
        if self._handle is None:
            # Strict non-overwrite creation; file is only created once real valid data arrives
            self._handle = open(self.csv_path, "x", encoding="utf-8", newline="")
            self._handle.write(RAW_CSV_HEADER)
            self._handle.flush()
        return self._handle

    def record_packet(self, result: PacketDecodeResult) -> None:
        if not result.valid:
            self.invalid_notifications += 1
            if result.error_reason and len(self.errors) < 50:
                self.errors.append(result.error_reason)
            return

        if not result.samples:
            return

        handle = self._ensure_open()
        self.valid_notifications += 1
        if result.sequence_gap > 0:
            self.sequence_gaps += 1
            self.missing_samples += result.sequence_gap
        self.timestamp_gaps += result.timestamp_gaps
        if result.flag_late:
            self.flag_late_packets += 1
        if result.flag_imu_error:
            self.flag_imu_error_packets += 1
        if result.flag_overflow:
            self.flag_overflow_packets += 1

        for sample in result.samples:
            if self.first_seq is None:
                self.first_seq = sample.seq
            self.last_seq = sample.seq
            if self.first_t_dev_unwrapped_us is None:
                self.first_t_dev_unwrapped_us = sample.t_dev_unwrapped_us
            self.last_t_dev_unwrapped_us = sample.t_dev_unwrapped_us

            # Preserve exact raw values; leave FSR columns empty for KS-THIGH (never zero)
            if self.pod_name == "KS-THIGH":
                line = (
                    f"{sample.seq},{sample.t_dev_us},{sample.t_host_ns},"
                    f"{sample.ax},{sample.ay},{sample.az},"
                    f"{sample.gx},{sample.gy},{sample.gz},,,,\n"
                )
            else:
                fh = "" if sample.fsr_heel is None else str(sample.fsr_heel)
                fm1 = "" if sample.fsr_mt1 is None else str(sample.fsr_mt1)
                fm5 = "" if sample.fsr_mt5 is None else str(sample.fsr_mt5)
                ft = "" if sample.fsr_toe is None else str(sample.fsr_toe)
                line = (
                    f"{sample.seq},{sample.t_dev_us},{sample.t_host_ns},"
                    f"{sample.ax},{sample.ay},{sample.az},"
                    f"{sample.gx},{sample.gy},{sample.gz},"
                    f"{fh},{fm1},{fm5},{ft}\n"
                )

            handle.write(line)
            self.rows_written += 1
            self.t_dev_unwrapped_history.append(sample.t_dev_unwrapped_us)
            self.t_host_ns_history.append(sample.t_host_ns)

        # Flush every validated notification so unexpected termination preserves captured rows
        handle.flush()

    def measured_rate_hz(self) -> Optional[float]:
        if (
            self.rows_written < 2
            or self.first_t_dev_unwrapped_us is None
            or self.last_t_dev_unwrapped_us is None
        ):
            return None
        span_us = self.last_t_dev_unwrapped_us - self.first_t_dev_unwrapped_us
        if span_us <= 0:
            return None
        return round((self.rows_written - 1) / (span_us / 1_000_000.0), 2)

    def to_sync_samples(self) -> Optional[PodSyncSamples]:
        if self.rows_written < 2:
            return None
        return PodSyncSamples(
            pod_name=self.pod_name,
            t_dev_unwrapped_us=self.t_dev_unwrapped_history,
            t_host_ns=self.t_host_ns_history,
            overflow_packets=self.flag_overflow_packets,
            late_packets=self.flag_late_packets,
            missing_samples=self.missing_samples,
            total_rate_hz=self.measured_rate_hz(),
        )

    def summary_dict(self) -> Dict[str, Any]:
        rate_hz = self.measured_rate_hz()
        duration_sec = (
            round(
                (self.last_t_dev_unwrapped_us - self.first_t_dev_unwrapped_us)
                / 1_000_000.0,
                3,
            )
            if (
                self.first_t_dev_unwrapped_us is not None
                and self.last_t_dev_unwrapped_us is not None
            )
            else 0.0
        )
        return {
            "pod_name": self.pod_name,
            "csv_created": self.csv_path.exists(),
            "csv_filename": self.csv_path.name if self.csv_path.exists() else None,
            "rows_written": self.rows_written,
            "valid_notifications": self.valid_notifications,
            "invalid_notifications": self.invalid_notifications,
            "first_seq": self.first_seq,
            "last_seq": self.last_seq,
            "sequence_gap_events": self.sequence_gaps,
            "missing_sample_count": self.missing_samples,
            "timestamp_gap_events": self.timestamp_gaps,
            "duration_sec": duration_sec,
            "measured_rate_hz": rate_hz,
            "meets_target_rate_100hz": (
                bool(95.0 <= rate_hz <= 105.0) if rate_hz is not None else False
            ),
            "firmware_flags": {
                "late_packets": self.flag_late_packets,
                "imu_error_packets": self.flag_imu_error_packets,
                "overflow_packets": self.flag_overflow_packets,
            },
            "overflow_review_required": self.flag_overflow_packets > 0,
            "recent_errors": self.errors[-10:],
        }

    def close(self) -> None:
        if self._handle is not None:
            try:
                self._handle.flush()
                self._handle.close()
            finally:
                self._handle = None


def resolve_session_dir(base_data_dir: Path, session_id: str) -> Path:
    if not SESSION_ID_RE.match(session_id):
        raise ValueError(
            "Invalid session_id. Use only letters, numbers, underscores, and hyphens (3-81 chars)."
        )
    base_resolved = base_data_dir.resolve()
    target = (base_resolved / session_id).resolve()
    if not str(target).startswith(str(base_resolved) + "/") and not str(target).startswith(
        str(base_resolved) + "\\"
    ):
        raise ValueError("Invalid session directory path.")
    return target


class SessionRecorder:
    """
    Manages one immutable capture directory under data/<session_id>/.
    """

    def __init__(self, base_data_dir: Path, metadata: SessionMetadata) -> None:
        if metadata.task not in SUPPORTED_TASKS:
            raise ValueError(
                f"Unsupported task '{metadata.task}'. Must be one of {SUPPORTED_TASKS}."
            )
        if not metadata.participant or not re.match(
            r"^[A-Za-z0-9_-]{1,32}$", metadata.participant
        ):
            raise ValueError(
                "Participant must be a non-empty anonymized code (letters, numbers, _ or -; never a patient name)."
            )

        self.base_data_dir = base_data_dir.resolve()
        self.base_data_dir.mkdir(parents=True, exist_ok=True)
        self.session_dir = resolve_session_dir(self.base_data_dir, metadata.session_id)

        if self.session_dir.exists():
            raise FileExistsError(
                f"Session directory '{metadata.session_id}' already exists. Existing recordings are never overwritten."
            )

        self.session_dir.mkdir(parents=False, exist_ok=False)
        self.metadata = metadata
        self.started_at = datetime.now(timezone.utc).isoformat()
        self.stopped_at: Optional[str] = None
        self.active = True

        self.pods: Dict[PodName, _PodRecordingAccumulator] = {
            "KS-THIGH": _PodRecordingAccumulator(
                "KS-THIGH", self.session_dir / "KS-THIGH_raw.csv"
            ),
            "KS-SHANK": _PodRecordingAccumulator(
                "KS-SHANK", self.session_dir / "KS-SHANK_raw.csv"
            ),
        }

        self._write_json(self.session_dir / "session.json", self.metadata.to_dict())
        self.write_status_files()
        atexit.register(self._safe_atexit_close)

    def _safe_atexit_close(self) -> None:
        if self.active:
            try:
                self.stop(interrupted=True)
            except Exception:
                pass

    @staticmethod
    def _write_json(path: Path, payload: Dict[str, Any]) -> None:
        tmp = path.with_suffix(".json.tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)
            fh.flush()
        tmp.replace(path)

    def record_packet(self, pod_name: PodName, result: PacketDecodeResult) -> None:
        if not self.active:
            return
        self.pods[pod_name].record_packet(result)

    def build_capture_status(self, interrupted: bool = False) -> Dict[str, Any]:
        files_present: List[str] = ["session.json", "capture_status.json", "diagnostics.json"]
        for pod in self.pods.values():
            if pod.csv_path.exists():
                files_present.append(pod.csv_path.name)

        thigh_rows = self.pods["KS-THIGH"].rows_written
        shank_rows = self.pods["KS-SHANK"].rows_written
        overflow_flagged = any(
            p.flag_overflow_packets > 0 for p in self.pods.values()
        )
        invalid_flagged = any(
            p.invalid_notifications > 0 for p in self.pods.values()
        )

        if self.active:
            state = "RECORDING"
        elif interrupted:
            state = "INTERRUPTED"
        elif thigh_rows == 0 and shank_rows == 0:
            state = "NO_VALID_DATA_RECORDED"
        elif overflow_flagged:
            state = "COMPLETED_REVIEW_REQUIRED_OVERFLOW"
        elif invalid_flagged:
            state = "COMPLETED_WITH_DIAGNOSTIC_WARNINGS"
        else:
            state = "COMPLETED"

        return {
            "session_id": self.metadata.session_id,
            "session_dir": str(self.session_dir),
            "status": state,
            "active": self.active,
            "started_at": self.started_at,
            "stopped_at": self.stopped_at,
            "files_recorded": sorted(files_present),
            "total_samples": {
                "KS-THIGH": thigh_rows,
                "KS-SHANK": shank_rows,
            },
            "overflow_review_required": overflow_flagged,
        }

    def build_diagnostics(self) -> Dict[str, Any]:
        thigh_sync = self.pods["KS-THIGH"].to_sync_samples()
        shank_sync = self.pods["KS-SHANK"].to_sync_samples()
        sync_eval = evaluate_two_pod_synchronization(thigh_sync, shank_sync)

        return {
            "session_id": self.metadata.session_id,
            "protocol_status": "DRAFT_PENDING_PHYSICAL_VALIDATION",
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "pods": {
                "KS-THIGH": self.pods["KS-THIGH"].summary_dict(),
                "KS-SHANK": self.pods["KS-SHANK"].summary_dict(),
            },
            "synchronization": sync_eval,
            "pending_physical_validations": [
                "Actual BLE connection on target Windows laptop",
                "Real binary notification payload verification",
                "Actual measured sampling rate vs 100 Hz target",
                "Inter-pod timestamp synchronization",
                "IMU calibration and mounting orientation",
                "FSR ADC-to-force calibration",
                "Firmware ring-buffer overflow mitigation",
            ],
        }

    def write_status_files(self, interrupted: bool = False) -> None:
        self._write_json(
            self.session_dir / "capture_status.json",
            self.build_capture_status(interrupted=interrupted),
        )
        self._write_json(
            self.session_dir / "diagnostics.json",
            self.build_diagnostics(),
        )

    def stop(self, interrupted: bool = False) -> Dict[str, Any]:
        if self.active:
            self.active = False
            self.stopped_at = datetime.now(timezone.utc).isoformat()
            for acc in self.pods.values():
                acc.close()
            self.write_status_files(interrupted=interrupted)
        return {
            "capture_status": self.build_capture_status(interrupted=interrupted),
            "diagnostics": self.build_diagnostics(),
        }


def load_session_summary(base_data_dir: Path, session_id: str) -> Dict[str, Any]:
    session_dir = resolve_session_dir(base_data_dir, session_id)
    if not session_dir.exists():
        raise FileNotFoundError(f"Session '{session_id}' not found.")
    session_json = json.loads((session_dir / "session.json").read_text(encoding="utf-8"))
    capture_status = json.loads(
        (session_dir / "capture_status.json").read_text(encoding="utf-8")
    )
    return {
        "session": session_json,
        "capture_status": capture_status,
    }


def load_session_diagnostics(base_data_dir: Path, session_id: str) -> Dict[str, Any]:
    session_dir = resolve_session_dir(base_data_dir, session_id)
    if not session_dir.exists():
        raise FileNotFoundError(f"Session '{session_id}' not found.")
    return json.loads((session_dir / "diagnostics.json").read_text(encoding="utf-8"))
