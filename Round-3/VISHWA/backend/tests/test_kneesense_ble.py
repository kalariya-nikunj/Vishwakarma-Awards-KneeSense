"""
Automated verification tests for KneeSense BLE binary protocol, timestamp unwrapping,
firmware flags, CSV session recording, and two-pod synchronization diagnostics.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from kneesense_ble.ble_manager import ConnectionState, PodController
from kneesense_ble.protocol import (
    DEVICE_ID_SHANK,
    DEVICE_ID_THIGH,
    FLAG_HAS_FSR,
    FLAG_IMU_ERROR,
    FLAG_LATE,
    FLAG_OVERFLOW,
    HEADER_STRUCT,
    PROTOCOL_VERSION,
    PodPacketDecoder,
    SHANK_SAMPLE_STRUCT,
    THIGH_SAMPLE_STRUCT,
    UINT32_MOD,
)
from kneesense_ble.session_logger import (
    RAW_CSV_HEADER,
    SessionMetadata,
    SessionRecorder,
    load_session_diagnostics,
    load_session_summary,
)


def build_thigh_packet(
    seq0: int,
    samples: list[tuple[int, int, int, int, int, int, int]],
    *,
    version: int = PROTOCOL_VERSION,
    device_id: int = DEVICE_ID_THIGH,
    flags: int = 0x00,
    count_override: int | None = None,
) -> bytes:
    count = len(samples) if count_override is None else count_override
    header = HEADER_STRUCT.pack(version, device_id, count, flags, seq0)
    body = b"".join(THIGH_SAMPLE_STRUCT.pack(*s) for s in samples)
    return header + body


def build_shank_packet(
    seq0: int,
    samples: list[tuple[int, int, int, int, int, int, int, int, int, int, int]],
    *,
    version: int = PROTOCOL_VERSION,
    device_id: int = DEVICE_ID_SHANK,
    flags: int = FLAG_HAS_FSR,
) -> bytes:
    header = HEADER_STRUCT.pack(version, device_id, len(samples), flags, seq0)
    body = b"".join(SHANK_SAMPLE_STRUCT.pack(*s) for s in samples)
    return header + body


class TestBinaryProtocolDecoder(unittest.TestCase):
    def test_thigh_valid_multi_sample_packet_and_rate(self) -> None:
        decoder = PodPacketDecoder("KS-THIGH")
        samples = [
            (1_000_000 + i * 10_000, 100 + i, -200, 4096, 10, -20, 30)
            for i in range(4)
        ]
        pkt = build_thigh_packet(seq0=10, samples=samples)
        self.assertEqual(len(pkt), 8 + 4 * 16)

        res = decoder.decode_notification(pkt, t_host_ns=1_700_000_000_000_000_000)
        self.assertTrue(res.valid)
        self.assertEqual(res.count, 4)
        self.assertEqual([s.seq for s in res.samples], [10, 11, 12, 13])
        self.assertIsNone(res.samples[0].fsr_heel)
        self.assertEqual(decoder.total_valid_samples, 4)
        self.assertEqual(decoder.get_rolling_rate_hz(), 100.0)
        self.assertEqual(decoder.get_total_rate_hz(), 100.0)

    def test_shank_valid_packet_and_fsr_bounds(self) -> None:
        decoder = PodPacketDecoder("KS-SHANK")
        samples = [
            (2_000_000, 50, -60, 4080, 1, 2, 3, 120, 845, 510, 4095),
            (2_010_000, 55, -58, 4075, 4, 5, 6, 130, 850, 505, 0),
        ]
        pkt = build_shank_packet(seq0=0, samples=samples)
        self.assertEqual(len(pkt), 8 + 2 * 24)

        res = decoder.decode_notification(pkt, t_host_ns=1_700_000_000_010_000_000)
        self.assertTrue(res.valid)
        self.assertEqual(res.samples[0].fsr_heel, 120)
        self.assertEqual(res.samples[0].fsr_mt1, 845)
        self.assertEqual(res.samples[0].fsr_mt5, 510)
        self.assertEqual(res.samples[0].fsr_toe, 4095)

        # Reject FSR > 4095 atomically (neither sample saved)
        bad_pkt = build_shank_packet(
            seq0=2,
            samples=[
                (2_020_000, 1, 2, 3, 4, 5, 6, 100, 100, 100, 100),
                (2_030_000, 1, 2, 3, 4, 5, 6, 100, 4096, 100, 100),
            ],
        )
        bad_res = decoder.decode_notification(bad_pkt, t_host_ns=1_700_000_000_020_000_000)
        self.assertFalse(bad_res.valid)
        self.assertEqual(decoder.total_valid_samples, 2)
        self.assertEqual(decoder.total_invalid_notifications, 1)

    def test_rejections_short_version_device_count_flags_length(self) -> None:
        decoder = PodPacketDecoder("KS-THIGH")
        host_ns = 1_700_000_000_000_000_000

        # Short header
        self.assertFalse(decoder.decode_notification(b"\x01\x01\x01", host_ns).valid)

        # Wrong version
        self.assertFalse(
            decoder.decode_notification(
                build_thigh_packet(0, [(1000, 0, 0, 0, 0, 0, 0)], version=2), host_ns
            ).valid
        )

        # Wrong device ID
        self.assertFalse(
            decoder.decode_notification(
                build_thigh_packet(0, [(1000, 0, 0, 0, 0, 0, 0)], device_id=2), host_ns
            ).valid
        )

        # Count outside 1..8
        self.assertFalse(
            decoder.decode_notification(
                build_thigh_packet(0, [], count_override=0), host_ns
            ).valid
        )
        self.assertFalse(
            decoder.decode_notification(
                build_thigh_packet(0, [(1000 + i * 10000, 0, 0, 0, 0, 0, 0) for i in range(9)]),
                host_ns,
            ).valid
        )

        # HAS_FSR set on KS-THIGH
        self.assertFalse(
            decoder.decode_notification(
                build_thigh_packet(0, [(1000, 0, 0, 0, 0, 0, 0)], flags=FLAG_HAS_FSR),
                host_ns,
            ).valid
        )

        # Reserved upper flag bits set
        self.assertFalse(
            decoder.decode_notification(
                build_thigh_packet(0, [(1000, 0, 0, 0, 0, 0, 0)], flags=0x10),
                host_ns,
            ).valid
        )

        # Length mismatch (count=2 but only 1 sample payload)
        self.assertFalse(
            decoder.decode_notification(
                build_thigh_packet(0, [(1000, 0, 0, 0, 0, 0, 0)], count_override=2),
                host_ns,
            ).valid
        )

    def test_32bit_timestamp_wrap_and_backward_rejection(self) -> None:
        decoder = PodPacketDecoder("KS-THIGH")
        near_max = UINT32_MOD - 15_000
        pkt1 = build_thigh_packet(
            seq0=100,
            samples=[
                (near_max, 1, 2, 3, 4, 5, 6),
                ((near_max + 10_000) % UINT32_MOD, 1, 2, 3, 4, 5, 6),
            ],
        )
        r1 = decoder.decode_notification(pkt1, 1000)
        self.assertTrue(r1.valid)

        # Legitimate wrap across 2^32
        pkt2 = build_thigh_packet(
            seq0=102,
            samples=[
                (5_000, 1, 2, 3, 4, 5, 6),
                (15_000, 1, 2, 3, 4, 5, 6),
            ],
        )
        r2 = decoder.decode_notification(pkt2, 2000)
        self.assertTrue(r2.valid)
        self.assertEqual(r2.samples[0].t_dev_unwrapped_us, UINT32_MOD + 5_000)
        self.assertEqual(decoder.get_total_rate_hz(), 100.0)

        # Unexpected backward jump must be rejected
        pkt3 = build_thigh_packet(seq0=104, samples=[(12_000, 1, 2, 3, 4, 5, 6)])
        r3 = decoder.decode_notification(pkt3, 3000)
        self.assertFalse(r3.valid)
        self.assertIn("backwards", (r3.error_reason or "").lower())

    def test_sequence_gap_reboot_and_firmware_flags(self) -> None:
        decoder = PodPacketDecoder("KS-THIGH")
        r1 = decoder.decode_notification(
            build_thigh_packet(seq0=50, samples=[(100_000, 1, 2, 3, 4, 5, 6)]),
            1_000_000,
        )
        self.assertTrue(r1.valid)

        # Sequence gap of 3 missing samples + LATE + IMU_ERROR + OVERFLOW flags
        r2 = decoder.decode_notification(
            build_thigh_packet(
                seq0=54,
                samples=[(140_000, 1, 2, 3, 4, 5, 6)],
                flags=FLAG_LATE | FLAG_IMU_ERROR | FLAG_OVERFLOW,
            ),
            1_040_000,
        )
        self.assertTrue(r2.valid)
        self.assertEqual(r2.sequence_gap, 3)
        self.assertTrue(r2.flag_late)
        self.assertTrue(r2.flag_imu_error)
        self.assertTrue(r2.flag_overflow)
        self.assertEqual(decoder.missing_sample_count, 3)
        self.assertEqual(decoder.flag_overflow_packets, 1)

        # Pod reboot (seq resets to 0) must be rejected
        r3 = decoder.decode_notification(
            build_thigh_packet(seq0=0, samples=[(10_000, 1, 2, 3, 4, 5, 6)]),
            1_080_000,
        )
        self.assertFalse(r3.valid)
        self.assertTrue(r3.reboot_detected)
        self.assertEqual(decoder.reboot_events, 1)


class TestCsvSessionLoggerAndSync(unittest.TestCase):
    def test_lazy_csv_creation_empty_fsr_for_thigh_and_no_overwrite(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            meta = SessionMetadata(
                session_id="20261211_P02_walk1",
                participant="P02",
                age_group="25-34",
                age=29,
                sex="F",
                height_cm=168.0,
                weight_kg=62.0,
                leg="right",
                task="walk10m",
                trial=1,
            )
            recorder = SessionRecorder(data_dir, meta)

            # Before real packets arrive, raw CSV files must NOT exist
            self.assertFalse((data_dir / meta.session_id / "KS-THIGH_raw.csv").exists())
            self.assertFalse((data_dir / meta.session_id / "KS-SHANK_raw.csv").exists())

            # Preventing overwriting an existing session
            with self.assertRaises(FileExistsError):
                SessionRecorder(data_dir, meta)

            thigh_dec = PodPacketDecoder("KS-THIGH")
            shank_dec = PodPacketDecoder("KS-SHANK")

            t_pkt = build_thigh_packet(
                seq0=1,
                samples=[
                    (1_000_000 + i * 10_000, 10, -20, 4096, 5, -5, 1)
                    for i in range(5)
                ],
            )
            s_pkt = build_shank_packet(
                seq0=1,
                samples=[
                    (5_000_000 + i * 10_000, 11, -19, 4090, 4, -4, 2, 100, 200, 300, 400)
                    for i in range(5)
                ],
            )

            recorder.record_packet(
                "KS-THIGH", thigh_dec.decode_notification(t_pkt, 1_700_000_000_000_000_000)
            )
            recorder.record_packet(
                "KS-SHANK", shank_dec.decode_notification(s_pkt, 1_700_000_000_005_000_000)
            )

            # Second batch 1.2s later to establish valid overlap
            t_pkt2 = build_thigh_packet(
                seq0=6,
                samples=[
                    (2_200_000 + i * 10_000, 12, -18, 4095, 6, -6, 2)
                    for i in range(5)
                ],
            )
            s_pkt2 = build_shank_packet(
                seq0=6,
                samples=[
                    (6_200_000 + i * 10_000, 13, -17, 4091, 3, -3, 1, 110, 210, 310, 410)
                    for i in range(5)
                ],
            )
            recorder.record_packet(
                "KS-THIGH", thigh_dec.decode_notification(t_pkt2, 1_700_000_001_200_000_000)
            )
            recorder.record_packet(
                "KS-SHANK", shank_dec.decode_notification(s_pkt2, 1_700_000_001_205_000_000)
            )

            stopped = recorder.stop()
            self.assertEqual(stopped["capture_status"]["status"], "COMPLETED")

            thigh_csv = (data_dir / meta.session_id / "KS-THIGH_raw.csv").read_text(
                encoding="utf-8"
            ).splitlines()
            self.assertEqual(thigh_csv[0] + "\n", RAW_CSV_HEADER)
            self.assertEqual(len(thigh_csv), 11)  # header + 10 rows
            # KS-THIGH FSR columns MUST be empty (trailing ,,,,)
            self.assertTrue(thigh_csv[1].endswith(",,,,"))

            shank_csv = (data_dir / meta.session_id / "KS-SHANK_raw.csv").read_text(
                encoding="utf-8"
            ).splitlines()
            self.assertEqual(shank_csv[0] + "\n", RAW_CSV_HEADER)
            self.assertTrue(shank_csv[1].endswith(",100,200,300,400"))

            summary = load_session_summary(data_dir, meta.session_id)
            diag = load_session_diagnostics(data_dir, meta.session_id)
            self.assertEqual(summary["session"]["participant"], "P02")
            self.assertEqual(diag["pods"]["KS-THIGH"]["rows_written"], 10)
            self.assertEqual(diag["pods"]["KS-SHANK"]["rows_written"], 10)
            self.assertTrue(diag["synchronization"]["dual_pod_ready"])

    def test_pod_controller_state_transitions_and_stale_watchdog(self) -> None:
        events: list[dict] = []

        async def emit(ev: dict) -> None:
            events.append(ev)

        async def run() -> None:
            ctrl = PodController("KS-THIGH", emit_event=emit, stale_timeout_ms=50)
            # Simulate notifications enabled state before any valid packet arrives
            ctrl.state = ConnectionState.WAITING_FOR_DATA
            # Invalid packet before any valid data transitions to INVALID_DATA
            await ctrl.handle_raw_notification(b"\x00\x00", 1_000_000)
            self.assertEqual(ctrl.state, ConnectionState.INVALID_DATA)

            # Valid multi-sample notification transitions to STREAMING
            pkt = build_thigh_packet(
                seq0=1,
                samples=[
                    (1_000_000, 10, 20, 4096, 1, 2, 3),
                    (1_010_000, 12, 22, 4092, 2, 3, 4),
                ],
            )
            await ctrl.handle_raw_notification(pkt, 2_000_000)
            self.assertEqual(ctrl.state, ConnectionState.STREAMING)

            # After stale timeout elapses with no data, watchdog transitions to STALE
            await asyncio.sleep(0.07)
            await ctrl.check_stale()
            self.assertEqual(ctrl.state, ConnectionState.STALE)

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main(verbosity=2)
