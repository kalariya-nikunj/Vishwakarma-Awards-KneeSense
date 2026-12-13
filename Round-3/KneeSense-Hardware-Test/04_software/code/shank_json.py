"""Stream live KS-SHANK samples as newline-delimited JSON. Diagnostics go to stderr."""

import argparse
import asyncio
from contextlib import ExitStack
import json
import math
from pathlib import Path
import sys
import time

import logger


DEVICE = "KS-SHANK"
IDLE_TIMEOUT_S = 5.0


class JsonLines:
    """Sample sink for the same BLE capture loop used by the CSV logger."""

    def __init__(self):
        self.output = sys.stdout
        self.counters = {DEVICE: logger.PodCounters()}
        self.error = None
        self.last_sample_at = None
        self.last_report = time.monotonic()

    def record(self, device, sample, t_host_ns):
        # The v1 decoder has checked all sample fields. Keep its exact JSON shape.
        print(json.dumps(sample, separators=(",", ":")), file=self.output, flush=True)
        self.counters[device].add(sample["seq"])
        self.last_sample_at = time.monotonic()

    def report(self):
        # record_ble sets last_report when the connection has subscribed.
        since = self.last_sample_at if self.last_sample_at is not None else self.last_report
        if time.monotonic() - since >= IDLE_TIMEOUT_S:
            raise RuntimeError("No valid samples for 5 seconds. Check power, the KS-SHANK firmware and ATT MTU (minimum 35).")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--address", help="Select a specific shank pod by BLE address or OS identifier.")
    parser.add_argument("--duration", type=float, help="Seconds after subscription (default: until Ctrl+C).")
    parser.add_argument("--output", type=Path, metavar="FILE", help="Write UTF-8 JSON lines to a new file (default: stdout).")
    args = parser.parse_args()
    if args.duration is not None and (not math.isfinite(args.duration) or args.duration <= 0):
        parser.error("--duration must be positive and finite")

    capture = JsonLines()
    devices = {DEVICE: args.address}
    adapter_path = Path(__file__).resolve().parents[2] / "01_hardware" / "firmware"
    sys.path.insert(0, str(adapter_path))
    try:
        with ExitStack() as files:
            if args.output is not None:
                capture.output = files.enter_context(args.output.open("x", encoding="utf-8", newline="\n"))
            bleak, adapter = logger.load_ble("kneesense_ble_adapter", devices)
            adapter.reset()
            asyncio.run(logger.record_ble(capture, devices, args.duration, bleak, adapter))
        if capture.error:
            raise RuntimeError(capture.error)
        counts = capture.counters[DEVICE]
        if not counts.samples:
            raise RuntimeError("Received no valid KS-SHANK samples. Check power, firmware and ATT MTU (minimum 35).")
        flags = adapter.FLAG_COUNTS.get(DEVICE, {})
        if counts.invalid or counts.missing or any(flags.values()):
            raise RuntimeError(f"Stream quality check failed. Flagged packet counts: {flags}. Valid JSON rows were retained.")
    except KeyboardInterrupt:
        return 130
    except Exception as error:
        print(f"Shank receiver: {error}", file=sys.stderr)
        return 1
    finally:
        counts = capture.counters[DEVICE]
        print(f"KS-SHANK: {counts.samples} samples, {counts.missing} missing, {counts.invalid} invalid packets.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
