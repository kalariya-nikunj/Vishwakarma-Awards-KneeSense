"""Self-test for kneesense_ble_adapter.py, and a checker for real TEST_PATTERN captures.

    python3 check_adapter.py                          # decoder self-test, no hardware
    python3 check_adapter.py ../../data/<session_id>  # verify a TEST_PATTERN 1 recording

Owner: CLAUDE (T09).
"""

from __future__ import annotations

import csv
import sys
from pathlib import Path

import kneesense_ble_adapter as ks


def expect_error(device, payload, text):
    try:
        ks.decode(device, payload)
    except ValueError as error:
        assert text in str(error), (text, str(error))
    else:
        raise AssertionError(f"expected error containing {text!r}")


def self_test():
    for device in ("KS-THIGH", "KS-SHANK"):
        ks.reset()
        seq, t = 5000, 2**32 - 25_000  # wraps inside the second packet
        rows = []
        for packet_index in range(3):
            batch = []
            for _ in range(8):
                batch.append({"t_dev_us": t, **ks.test_pattern(device, seq + len(batch))})
                t += 10_000
            payload = ks.encode(device, seq, batch)
            assert len(payload) == 8 + 8 * ks.RECORDS[device].size
            decoded = ks.decode(device, payload)
            for offset, sample in enumerate(decoded):
                assert sample["seq"] == seq + offset
                assert all(sample[key] == value for key, value in ks.test_pattern(device, seq + offset).items())
            rows += decoded
            seq += 8
        times = [row["t_dev_us"] for row in rows]
        assert all(b - a == 10_000 for a, b in zip(times, times[1:])), "unwrap failed"
        assert times[-1] > 2**32, "expected the clock to pass the 32-bit wrap"

        good = ks.encode(device, seq, [{"t_dev_us": t, **ks.test_pattern(device, seq)}])
        expect_error(device, good[:-1], "length")
        expect_error("KS-SHANK" if device == "KS-THIGH" else "KS-THIGH", good, "device_id")
        expect_error(device, bytes([2]) + good[1:], "version")
        expect_error(device, ks.encode(device, 100, [{"t_dev_us": t, **ks.test_pattern(device, 100)}]), "went back")

    ks.reset()
    flagged = ks.encode("KS-SHANK", 1, [{"t_dev_us": 1, **ks.test_pattern("KS-SHANK", 1)}], flags=ks.FLAG_LATE)
    ks.decode("KS-SHANK", flagged)
    assert ks.FLAG_COUNTS["KS-SHANK"]["LATE"] == 1
    print("adapter self-test passed")


def check_capture(session_dir: Path):
    ok = True
    for path in sorted(session_dir.glob("KS-*_raw.csv")):
        device = path.name.removesuffix("_raw.csv")
        with path.open(encoding="utf-8", newline="") as stream:
            rows = list(csv.DictReader(stream))
        bad = [
            row["seq"] for row in rows
            if any(int(row[key]) != value for key, value in ks.test_pattern(device, int(row["seq"])).items())
        ]
        seqs = [int(row["seq"]) for row in rows]
        times = [int(row["t_dev_us"]) for row in rows]
        gaps = sum(b - a - 1 for a, b in zip(seqs, seqs[1:]) if b > a + 1)
        steps = [b - a for a, b in zip(times, times[1:])]
        rate = (len(times) - 1) / ((times[-1] - times[0]) / 1e6) if len(times) > 1 else 0
        print(f"{device}: {len(rows)} samples, {len(bad)} pattern mismatches, {gaps} missing, "
              f"rate {rate:.2f} Hz, step min/max {min(steps, default=0)}/{max(steps, default=0)} us")
        ok &= not bad
    return ok


if __name__ == "__main__":
    if len(sys.argv) > 1:
        sys.exit(0 if check_capture(Path(sys.argv[1])) else 1)
    self_test()
