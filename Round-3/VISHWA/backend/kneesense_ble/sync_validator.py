"""
Two-pod independent clock synchronization and validation module.
Never assumes KS-THIGH and KS-SHANK device timestamps share a common zero reference.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Dict, List, Optional, Tuple


@dataclass
class PodSyncSamples:
    pod_name: str
    t_dev_unwrapped_us: List[int]
    t_host_ns: List[int]
    overflow_packets: int
    late_packets: int
    missing_samples: int
    total_rate_hz: Optional[float]


def _median(values: List[float]) -> Optional[float]:
    if not values:
        return None
    s = sorted(values)
    n = len(s)
    mid = n // 2
    if n % 2 == 1:
        return s[mid]
    return (s[mid - 1] + s[mid]) / 2.0


def _std(values: List[float]) -> Optional[float]:
    if len(values) < 2:
        return None
    mean = sum(values) / len(values)
    var = sum((v - mean) ** 2 for v in values) / (len(values) - 1)
    return math.sqrt(var)


def _estimate_host_vs_device_drift_ppm(
    t_dev_us: List[int], t_host_ns: List[int]
) -> Optional[float]:
    """
    Estimate device clock rate relative to laptop host receive clock in ppm
    using endpoint-to-endpoint elapsed ratio when >= 20 samples exist.
    Host timestamps are used strictly for reception diagnostics.
    """
    if len(t_dev_us) < 20 or len(t_host_ns) < 20:
        return None
    dev_span_us = t_dev_us[-1] - t_dev_us[0]
    host_span_us = (t_host_ns[-1] - t_host_ns[0]) / 1000.0
    if dev_span_us <= 0 or host_span_us <= 0:
        return None
    ratio = (dev_span_us - host_span_us) / host_span_us
    return round(ratio * 1_000_000.0, 1)


def evaluate_two_pod_synchronization(
    thigh: Optional[PodSyncSamples],
    shank: Optional[PodSyncSamples],
) -> Dict[str, object]:
    """
    Validate synchronization readiness between independent KS-THIGH and KS-SHANK streams.
    Flags overflow captures and single-pod sessions honestly without fabricating alignment.
    """
    warnings: List[str] = []

    if thigh is None or len(thigh.t_dev_unwrapped_us) < 2:
        return {
            "status": "SINGLE_POD_OR_NO_DATA",
            "dual_pod_ready": False,
            "overlap_duration_sec": 0.0,
            "thigh_rate_hz": thigh.total_rate_hz if thigh else None,
            "shank_rate_hz": shank.total_rate_hz if shank else None,
            "rate_difference_hz": None,
            "host_start_offset_ms": None,
            "thigh_clock_drift_vs_host_ppm": None,
            "shank_clock_drift_vs_host_ppm": None,
            "overflow_review_required": bool(
                (thigh and thigh.overflow_packets > 0)
                or (shank and shank.overflow_packets > 0)
            ),
            "warnings": [
                "KS-THIGH has insufficient samples for two-pod synchronization validation."
            ],
            "note": "Each pod maintains an independent hardware clock. Synchronization validation requires simultaneous valid streams from both KS-THIGH and KS-SHANK.",
        }

    if shank is None or len(shank.t_dev_unwrapped_us) < 2:
        return {
            "status": "SINGLE_POD_ONLY",
            "dual_pod_ready": False,
            "overlap_duration_sec": 0.0,
            "thigh_rate_hz": thigh.total_rate_hz,
            "shank_rate_hz": None,
            "rate_difference_hz": None,
            "host_start_offset_ms": None,
            "thigh_clock_drift_vs_host_ppm": _estimate_host_vs_device_drift_ppm(
                thigh.t_dev_unwrapped_us, thigh.t_host_ns
            ),
            "shank_clock_drift_vs_host_ppm": None,
            "overflow_review_required": thigh.overflow_packets > 0,
            "warnings": [
                "Only KS-THIGH recorded samples in this session. KS-SHANK was not streaming."
            ],
            "note": "Independent KS-THIGH capture valid for single-pod verification; two-pod synchronization requires KS-SHANK.",
        }

    # Both pods have valid samples: evaluate host receive overlap & clock rate consistency
    overlap_start_ns = max(thigh.t_host_ns[0], shank.t_host_ns[0])
    overlap_end_ns = min(thigh.t_host_ns[-1], shank.t_host_ns[-1])
    overlap_sec = max(0.0, (overlap_end_ns - overlap_start_ns) / 1_000_000_000.0)

    host_start_offset_ms = round(
        (shank.t_host_ns[0] - thigh.t_host_ns[0]) / 1_000_000.0, 2
    )

    thigh_drift = _estimate_host_vs_device_drift_ppm(
        thigh.t_dev_unwrapped_us, thigh.t_host_ns
    )
    shank_drift = _estimate_host_vs_device_drift_ppm(
        shank.t_dev_unwrapped_us, shank.t_host_ns
    )

    rate_diff_hz: Optional[float] = None
    if thigh.total_rate_hz is not None and shank.total_rate_hz is not None:
        rate_diff_hz = round(abs(thigh.total_rate_hz - shank.total_rate_hz), 2)

    # Inter-notification arrival jitter (host receive diagnostics only)
    thigh_rx_deltas_ms = [
        (thigh.t_host_ns[i] - thigh.t_host_ns[i - 1]) / 1_000_000.0
        for i in range(1, len(thigh.t_host_ns))
        if thigh.t_host_ns[i] > thigh.t_host_ns[i - 1]
    ]
    shank_rx_deltas_ms = [
        (shank.t_host_ns[i] - shank.t_host_ns[i - 1]) / 1_000_000.0
        for i in range(1, len(shank.t_host_ns))
        if shank.t_host_ns[i] > shank.t_host_ns[i - 1]
    ]

    overflow_review = thigh.overflow_packets > 0 or shank.overflow_packets > 0
    if overflow_review:
        warnings.append(
            "OVERFLOW flag observed on one or both pods. Capture must be reviewed and repeated before timing or synchronization validation."
        )
    if thigh.late_packets > 0 or shank.late_packets > 0:
        warnings.append(
            f"LATE firmware ticks detected (KS-THIGH: {thigh.late_packets}, KS-SHANK: {shank.late_packets}). Inspect timestamp gaps before gait analysis."
        )
    if thigh.missing_samples > 0 or shank.missing_samples > 0:
        warnings.append(
            f"Sequence gaps detected (KS-THIGH missing: {thigh.missing_samples}, KS-SHANK missing: {shank.missing_samples})."
        )
    if overlap_sec < 1.0:
        warnings.append(
            f"Simultaneous host overlap ({overlap_sec:.2f} s) is too short for synchronization validation."
        )
    if rate_diff_hz is not None and rate_diff_hz > 2.0:
        warnings.append(
            f"Measured sampling rates diverge by {rate_diff_hz} Hz between pods."
        )

    dual_ready = (
        not overflow_review
        and overlap_sec >= 1.0
        and (rate_diff_hz is None or rate_diff_hz <= 2.0)
    )

    status: str
    if overflow_review:
        status = "REVIEW_REQUIRED_OVERFLOW"
    elif dual_ready:
        status = "READY_FOR_SYNC_ALIGNMENT"
    else:
        status = "SYNC_WARNINGS_PRESENT"

    return {
        "status": status,
        "dual_pod_ready": dual_ready,
        "overlap_duration_sec": round(overlap_sec, 3),
        "thigh_rate_hz": thigh.total_rate_hz,
        "shank_rate_hz": shank.total_rate_hz,
        "rate_difference_hz": rate_diff_hz,
        "host_start_offset_ms": host_start_offset_ms,
        "thigh_clock_drift_vs_host_ppm": thigh_drift,
        "shank_clock_drift_vs_host_ppm": shank_drift,
        "thigh_rx_interval_median_ms": (
            round(m, 2) if (m := _median(thigh_rx_deltas_ms)) is not None else None
        ),
        "thigh_rx_interval_std_ms": (
            round(s, 2) if (s := _std(thigh_rx_deltas_ms)) is not None else None
        ),
        "shank_rx_interval_median_ms": (
            round(m, 2) if (m := _median(shank_rx_deltas_ms)) is not None else None
        ),
        "shank_rx_interval_std_ms": (
            round(s, 2) if (s := _std(shank_rx_deltas_ms)) is not None else None
        ),
        "overflow_review_required": overflow_review,
        "warnings": warnings,
        "note": "Clocks are tracked independently. t_host_ns is used exclusively for reception overlap diagnostics and never substituted as sensor sample time.",
    }
