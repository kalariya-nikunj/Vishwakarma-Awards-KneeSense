"""Physical shank impacts and approximate browser timing for side-view video."""

from bisect import bisect_left
import csv
import json
import math
from pathlib import Path

from .engine import align


def recording_window(headers, clip):
    """The browser's start/stop requests help find a frame; they do not time camera exposure."""
    try:
        start = float(headers["x-kneesense-camera-start-ms"])
        stop = float(headers["x-kneesense-camera-stop-ms"])
        duration = (stop - start) / 1000
        if not (math.isfinite(start) and math.isfinite(stop) and 0 < start < stop
                and abs(duration - clip["last_frame_s"]) < 5):
            return None
    except (KeyError, TypeError, ValueError):
        return None
    return {"source": "browser_recorder_requests", "start_request_host_ms": start,
            "stop_request_host_ms": stop, "verified_alignment": False}


def shank_cue_candidates(folder):
    """Return measured shank impact times; the operator identifies matching frames."""
    folder = Path(folder)
    path = folder / "KS-SHANK_raw.csv"
    if not path.is_file():
        return []
    try:
        quality = json.loads((folder / "quality.json").read_text(encoding="utf-8"))
        impacts = quality["sync"]["stomp_times_since_first_sample_s"]["KS-SHANK"]
    except (OSError, ValueError, KeyError, TypeError):
        # A failed thigh can still leave a useful, independently recorded shank.
        try:
            status = json.loads((folder / "capture_status.json").read_text(encoding="utf-8"))
            if status.get("status") in ("connecting", "recording"):
                return []
            shank = align.read_capture(path, align.IMU_CHANNELS)
            impacts = align.find_stomps(shank)
        except (OSError, ValueError, KeyError, TypeError, csv.Error, align.UnverifiedSync):
            return []
    if (not isinstance(impacts, list) or len(impacts) != 6
            or any(type(s) not in (int, float) or not math.isfinite(s) or s < 0 for s in impacts)
            or any(b <= a for a, b in zip(impacts, impacts[1:]))):
        return []
    # Host receipt (which includes BLE latency) suggests a narrow part of a laptop
    # clip to inspect. It never enters the fit based on physical events.
    stamps, receipts = [], []
    try:
        with path.open(newline="", encoding="utf-8-sig") as source:
            for row in csv.DictReader(source):
                device_us = int(row["t_dev_us"])
                if not stamps:
                    origin_us = device_us
                seconds = (device_us - origin_us) / 1_000_000
                if stamps and seconds <= stamps[-1]:
                    return []
                stamps.append(seconds)
                receipts.append(int(row["t_host_ns"]) / 1_000_000)
    except (OSError, ValueError, KeyError, TypeError, csv.Error):
        stamps = []
    candidates = []
    for index, impact in enumerate(impacts):
        edge = "Start" if index < 3 else "End"
        candidate = {"shank_elapsed_s": impact, "label": f"{edge} impact {index % 3 + 1}"}
        if stamps and stamps[0] <= impact <= stamps[-1]:
            pos = bisect_left(stamps, impact)
            if pos and impact - stamps[pos - 1] < stamps[pos] - impact:
                pos -= 1
            candidate["received_host_ms"] = receipts[pos]
        candidates.append(candidate)
    return candidates
