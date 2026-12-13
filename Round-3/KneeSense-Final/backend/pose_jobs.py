"""Keep local pose processing off the capture loop. One recorded clip is processed at a time."""

import logging
from concurrent.futures import ThreadPoolExecutor
from threading import Lock

from .reports import read, write


class PoseJobs:
    def __init__(self, on_ready):
        self._pool = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="camera-analysis"
        )
        self._lock = Lock()
        self._pending = {}
        self._live_lock = Lock()
        self._detector = None
        self._on_ready = on_ready
        self._closed = False

    def status(self, path):
        if (path / "pose_report.json").is_file():
            return {"state": "ready"}
        with self._lock:
            state = self._pending.get(path)
        return (
            {"state": state}
            if state
            else read(path / "pose_error.json", {"state": "not_started"})
        )

    def schedule(self, path, clip, *, retry=False):
        with self._lock:
            if (
                path in self._pending
                or (path / "pose_report.json").is_file()
                or self._closed
            ):
                return
            if (path / "pose_error.json").is_file() and not retry:
                return
            if len(self._pending) >= 12:
                return
            (path / "pose_error.json").unlink(missing_ok=True)
            self._pending[path] = "queued"
            self._pool.submit(self._analyze, path, clip)

    def _analyze(self, path, clip):
        try:
            with self._lock:
                self._pending[path] = "processing"
            from .pose_gait import analyze_clip

            result = analyze_clip(path, clip)
            self._on_ready(clip, result)
        except (ImportError, FileNotFoundError):
            write(
                path / "pose_error.json",
                {
                    "state": "error",
                    "reason": "The local pose model or one of its dependencies is missing. Run ./run.sh from the complete release, then retry.",
                },
            )
        except Exception:
            logging.getLogger(__name__).exception("Local pose processing failed")
            write(
                path / "pose_error.json",
                {
                    "state": "error",
                    "reason": "The pose engine could not finish this clip. The video is saved. Retry or add a shorter side-view recording.",
                },
            )
        finally:
            with self._lock:
                self._pending.pop(path, None)

    def live(self, data):
        if not self._live_lock.acquire(blocking=False):
            return {"status": "busy", "sides": {}}
        try:
            if self._detector is None:
                from .pose_gait import LivePoseDetector

                self._detector = LivePoseDetector()
            return {"status": "ready", "sides": self._detector.detect_jpeg(data)}
        finally:
            self._live_lock.release()

    def close(self):
        with self._lock:
            self._closed = True
        self._pool.shutdown(wait=True, cancel_futures=True)
        with self._live_lock:
            if self._detector is not None:
                self._detector.close()
