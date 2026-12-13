"""Local, consent-gated video review and independent marker annotations."""

from __future__ import annotations

import csv
import json
import math
from bisect import bisect_left
from datetime import UTC, datetime
from fractions import Fraction
from itertools import pairwise
from pathlib import Path
from statistics import linear_regression, mean, median
from tempfile import TemporaryDirectory
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    FiniteFloat,
    StrictBool,
    StrictInt,
    ValidationError,
)
from starlette.concurrency import run_in_threadpool

from .reports import read, write

UPLOAD_LIMIT = 100 * 1024 * 1024
ANNOTATION_LIMIT = 4 * 1024 * 1024
MAX_FRAMES = 10_800
MAX_DURATION_S = 180
MAX_CLIPS = 6
MAX_VERSIONS = 100
VIDEO_TIME_BASE = Fraction(1, 90_000)
PRIVATE_HEADERS = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
POINT_NAMES = (
    "hip", "knee", "ankle", "left_heel", "left_toe", "right_heel", "right_toe",
    "thigh_pod_proximal", "thigh_pod_distal", "shank_pod_proximal", "shank_pod_distal",
)
VIDEO_FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi"
VIDEO_CODECS = ("h264", "hevc", "vp8", "vp9", "av1", "mpeg4", "mjpeg")
Side = Literal["left", "right"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MarkerPoint(StrictModel):
    x: FiniteFloat = Field(ge=0, lt=1)
    y: FiniteFloat = Field(ge=0, lt=1)
    source: Literal["manual", "optical_flow"]
    reviewed: StrictBool


class MarkerFrame(StrictModel):
    frame: StrictInt = Field(ge=0)
    points: dict[str, MarkerPoint | None] = Field(max_length=len(POINT_NAMES))


class VideoEvent(StrictModel):
    frame: StrictInt = Field(ge=0)
    leg: Side
    kind: Literal["heel_strike", "toe_off"]


class SyncCue(StrictModel):
    frame: StrictInt = Field(ge=0)
    shank_elapsed_s: FiniteFloat = Field(ge=0)
    label: str = Field(default="", max_length=80)


class PoseInterval(StrictModel):
    first_frame: StrictInt = Field(ge=0)
    last_frame: StrictInt = Field(ge=1)
    single_walker_confirmed: StrictBool


class Annotation(StrictModel):
    facing: Side | None = None
    frames: list[MarkerFrame] = Field(default_factory=list, max_length=MAX_FRAMES)
    events: list[VideoEvent] = Field(default_factory=list, max_length=2_000)
    cues: list[SyncCue] = Field(default_factory=list, max_length=100)


class TrackSeed(StrictModel):
    frame: StrictInt = Field(ge=0)
    marker: str
    x: FiniteFloat = Field(ge=0, lt=1)
    y: FiniteFloat = Field(ge=0, lt=1)
    frames_forward: StrictInt = Field(default=60, ge=1, le=300)


class PrivateJSONResponse(JSONResponse):
    def __init__(self, content, status_code=200, headers=None, **options):
        super().__init__(content, status_code, {**(headers or {}), **PRIVATE_HEADERS}, **options)


def _read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path, data):
    with path.open("x", encoding="utf-8") as output:
        json.dump(data, output, indent=2, allow_nan=False)
        output.write("\n")


def _dated_files(directory, pattern):
    if not directory.is_dir():
        return []
    files = [
        path for path in directory.glob(pattern)
        if all(not part.startswith(".") for part in path.relative_to(directory).parts)
    ]
    return sorted(files, key=lambda path: (path.stat().st_mtime_ns, path.name), reverse=True)


def _media():
    try:
        import av
        import cv2
        import numpy as np
    except ImportError as exc:
        raise HTTPException(503, "Install the camera dependencies from backend/requirements-markers.txt.") from exc
    return av, cv2, np


def _prepare_clip(directory):
    av, cv2, np = _media()
    times = []
    # Decode only a local, bounded upload and encode a separate review copy without audio or input metadata.
    source_options = {
        "protocol_whitelist": "file", "format_whitelist": VIDEO_FORMATS,
        "enable_drefs": "0", "use_absolute_path": "0",
    }
    try:
        with av.open(str(directory / "upload"), options=source_options) as source:
            if not source.streams.video:
                raise ValueError("The upload has no video stream.")
            stream = source.streams.video[0]
            if stream.codec_context.name not in VIDEO_CODECS:
                raise ValueError("This video codec is unsupported. Use an MP4 or WebM camera clip.")
            if source.duration and source.duration / av.time_base > MAX_DURATION_S:
                raise ValueError(f"The video must be at most {MAX_DURATION_S} seconds.")
            if stream.codec_context.width * stream.codec_context.height > 4096 * 2160:
                raise ValueError("The source is larger than 4K. Export a smaller video.")
            stream.codec_context.thread_count = 2
            with av.open(str(directory / "preview.mp4"), "w", options={"movflags": "faststart"}) as target:
                rate = stream.average_rate or Fraction(30)
                if not 1 <= rate <= 240:
                    rate = Fraction(30)
                encoder = target.add_stream("libx264", rate=rate)
                codec = encoder.codec_context
                codec.time_base = VIDEO_TIME_BASE
                codec.gop_size = 24
                codec.max_b_frames = 0
                codec.thread_count = 2
                codec.options = {"preset": "veryfast", "crf": "22", "maxrate": "5M", "bufsize": "10M"}
                codec.pix_fmt = "yuv420p"
                for frame in source.decode(stream):
                    if frame.time is None or not math.isfinite(frame.time):
                        raise ValueError("The video has missing frame timestamps.")
                    if frame.width * frame.height > 4096 * 2160:
                        raise ValueError("A video frame is larger than 4K.")
                    if not times:
                        origin = frame.time
                        rotation = round(frame.rotation / 90) % 4
                        original_w, original_h = (frame.width, frame.height) if rotation % 2 == 0 else (frame.height, frame.width)
                        scale = min(1, 1280 / max(original_w, original_h))
                        codec.width = 2 * max(1, round(original_w * scale / 2))
                        codec.height = 2 * max(1, round(original_h * scale / 2))
                    tick = round((frame.time - origin) / VIDEO_TIME_BASE)
                    seconds = float(tick * VIDEO_TIME_BASE)
                    if len(times) >= MAX_FRAMES or seconds > MAX_DURATION_S:
                        raise ValueError(f"The video must fit within {MAX_DURATION_S} seconds and {MAX_FRAMES:,} frames.")
                    if times and seconds <= times[-1]:
                        raise ValueError("The video has ambiguous frame timestamps.")
                    image = np.ascontiguousarray(np.rot90(frame.to_ndarray(format="rgb24"), rotation))
                    resized = cv2.resize(image, (codec.width, codec.height), interpolation=cv2.INTER_AREA)
                    preview = av.VideoFrame.from_ndarray(resized, format="rgb24")
                    preview.pts, preview.time_base = tick, VIDEO_TIME_BASE
                    target.mux(encoder.encode(preview))
                    times.append(seconds)
                if len(times) < 2:
                    raise ValueError("Choose a video with at least two frames.")
                target.mux(encoder.encode())
        if (directory / "preview.mp4").stat().st_size > UPLOAD_LIMIT:
            raise ValueError("The local review copy exceeds 100 MiB. Choose a shorter clip.")
        return {
            "width": codec.width, "height": codec.height,
            "original_width": original_w, "original_height": original_h,
            "last_frame_s": times[-1], "frame_count": len(times), "frame_times_s": times,
        }
    except av.error.FFmpegError as exc:
        raise ValueError("The local decoder could not read this MP4, WebM, MOV or AVI clip.") from exc


def _still(folder, stamp):
    av, cv2, _ = _media()
    with av.open(str(folder / "preview.mp4")) as movie:
        stream = movie.streams.video[0]
        movie.seek(round(stamp / stream.time_base), stream=stream)
        for frame in movie.decode(stream):
            if abs(frame.time - stamp) <= 0.00002:
                success, image = cv2.imencode(".jpg", frame.to_ndarray(format="bgr24"))
                if success:
                    return image.tobytes()
                break
            if frame.time > stamp + 0.00002:
                break
    raise HTTPException(422, "The requested frame could not be decoded.")


def _shank_span(folder):
    try:
        with (folder / "KS-SHANK_raw.csv").open(newline="", encoding="utf-8-sig") as source:
            previous = first = None
            for row in csv.DictReader(source):
                current = int(row["t_dev_us"])
                if previous is None:
                    first = current
                elif current <= previous:
                    return None
                previous = current
            if first is not None and previous > first:
                return (previous - first) / 1_000_000
    except (OSError, ValueError, KeyError, TypeError, csv.Error):
        pass
    return None


def _sync_quality(cues, times, shank_span):
    result = {"cue_count": len(cues), "status": "insufficient_cues"}
    if len(cues) < 2:
        return result
    camera = [cue["video_time_s"] for cue in cues]
    shank = [cue["shank_elapsed_s"] for cue in cues]
    if any(b <= a for a, b in pairwise(shank)):
        return {**result, "status": "failed", "reason": "Shank cue times must increase in camera frame order."}
    if shank_span is None:
        return {**result, "status": "unverified_shank", "reason": "No monotonic shank capture was found in this session."}
    if shank[-1] > shank_span:
        return {**result, "status": "failed", "reason": "A cue falls outside the matching shank capture."}
    if camera[-1] - camera[0] < max(1.0, 0.5 * min(times[-1], shank_span)):
        return {**result, "status": "failed", "reason": "Place cues near both ends of the shared recording."}
    fit = linear_regression(camera, shank)
    residuals = [1000 * (y - (fit.slope * x + fit.intercept)) for x, y in zip(camera, shank)]
    max_residual = max(map(abs, residuals))
    limit = max(20.0, 1500 * median(b - a for a, b in pairwise(times)))
    result.update(
        slope=fit.slope, offset_s=fit.intercept, camera_support_s=[camera[0], camera[-1]],
        shank_support_s=[shank[0], shank[-1]], residual_limit_ms=limit, residual_interpretable=len(cues) >= 3,
        residuals_ms=residuals if len(cues) >= 3 else None,
        max_residual_ms=max_residual if len(cues) >= 3 else None,
    )
    if not 0.95 <= fit.slope <= 1.05:
        return {**result, "status": "failed", "reason": "The camera-to-shank clock slope is outside 0.95–1.05."}
    if len(cues) == 2:
        return {**result, "status": "provisional", "reason": "Two cues fit exactly. Add an intermediate cue to check the residual."}
    if max_residual > limit:
        return {**result, "status": "failed", "reason": "The cue residual exceeds the frame-based tolerance."}
    return {**result, "status": "passed"}


def _angle(points, facing, width, height, manual_only=False):
    if facing is None:
        return None
    joint = [points.get(name) for name in ("hip", "knee", "ankle")]
    if any(not p or not p["reviewed"] or (manual_only and p["source"] != "manual") for p in joint):
        return None
    directions = []
    for a, b in pairwise(joint):
        dx, dy = (b["x"] - a["x"]) * width, (b["y"] - a["y"]) * height
        if math.hypot(dx, dy) < 2:
            return None
        directions.append(math.degrees(math.atan2(dy, dx)))
    sign = 1 if facing == "right" else -1
    return sign * ((directions[1] - directions[0] + 180) % 360 - 180)


def _annotation_document(annotation, clip, session, shank_span):
    payload = annotation.model_dump()
    times = clip["frame_times_s"]
    for rows in (payload["frames"], payload["events"], payload["cues"]):
        if any(row["frame"] >= len(times) for row in rows):
            raise ValueError("An annotation references a frame outside this clip.")
        rows.sort(key=lambda row: row["frame"])
        for row in rows:
            row["video_time_s"] = times[row["frame"]]
    frames, events, cues = (payload[name] for name in ("frames", "events", "cues"))
    if len({row["frame"] for row in frames}) != len(frames) or len({row["frame"] for row in cues}) != len(cues):
        raise ValueError("Each frame and sync cue must appear only once per frame.")
    if len({(row["frame"], row["leg"], row["kind"]) for row in events}) != len(events):
        raise ValueError("Each event must be unique for its frame, leg and kind.")
    for row in frames:
        if set(row["points"]) - set(POINT_NAMES):
            raise ValueError("An annotation contains an unknown anatomical point.")
        row["knee_flexion_deg"] = _angle(row["points"], payload["facing"], clip["width"], clip["height"])
    return {
        **payload, "session_id": clip["session_id"], "participant_id": session.get("participant_id"),
        "instrumented_leg": session.get("leg"), "provenance": clip["provenance"],
        "schema_version": 1, "version_id": uuid4().hex, "clip_id": clip["id"],
        "created_at": datetime.now(UTC).isoformat(),
        "sync": _sync_quality(cues, times, shank_span),
    }


def _wearable_curve(folder, sync, provenance):
    if sync["status"] != "passed":
        raise ValueError("Match at least three shared physical cues and pass the camera clock check.")
    try:
        quality = _read_json(folder / "quality.json")
        review = _read_json(folder / "walking_analysis_inputs.json")
        zero = float(review["standing_goniometer_deg"])
        if review.get("goniometer_same_zero_pose") is not True or not -180 <= zero <= 180:
            raise ValueError("Confirm the session’s same-pose standing goniometer reference.")
        if quality.get("knee_angle_usable") is not True:
            raise ValueError("The wearable knee angle did not pass its quality check.")
        if provenance == "SIMULATED" or quality.get("simulated") is True:
            raise ValueError("Simulated data cannot establish measured agreement.")
        start = float(quality["sync"]["aligned_start_since_first_shank_sample_s"])
        sensor_times, sensor_angles = [], []
        with (folder / "knee_angle.csv").open(newline="", encoding="utf-8-sig") as source:
            for row in csv.DictReader(source):
                stamp = start + float(row["t_s"])
                value = zero + float(row["knee_angle_deg"])
                if not math.isfinite(stamp) or not math.isfinite(value) or (sensor_times and stamp <= sensor_times[-1]):
                    raise ValueError("The wearable knee angle timeline has invalid samples.")
                sensor_times.append(stamp)
                sensor_angles.append(value)
    except (OSError, TypeError, KeyError, csv.Error) as exc:
        raise ValueError("Matching wearable angles, timing or standing reference are unavailable.") from exc
    return sensor_times, sensor_angles, review


def _wearable_at(target, times, angles):
    idx = bisect_left(times, target)
    if idx < len(times) and abs(times[idx] - target) < 1e-7:
        return angles[idx]
    if 0 < idx < len(times) and times[idx] - times[idx - 1] <= 0.025:
        weight = (target - times[idx - 1]) / (times[idx] - times[idx - 1])
        return (1 - weight) * angles[idx - 1] + weight * angles[idx]
    return None


def _stats(errors, method):
    return {
        "status": "available", "method": method, "paired_frame_count": len(errors),
        "mean_error_deg": mean(errors), "mae_deg": mean(map(abs, errors)),
        "rmse_deg": math.sqrt(mean(error**2 for error in errors)),
    }


def _agreement(folder, document, clip):
    sync = document["sync"]
    try:
        times, angles, _ = _wearable_curve(folder, sync, document["provenance"])
    except ValueError as exc:
        return {"status": "unavailable", "reason": str(exc)}
    errors = []
    for row in document["frames"]:
        stamp = row["video_time_s"]
        if not sync["camera_support_s"][0] <= stamp <= sync["camera_support_s"][1]:
            continue
        angle = _angle(row["points"], document["facing"], clip["width"], clip["height"], manual_only=True)
        if angle is None:
            continue
        sensor = _wearable_at(sync["slope"] * stamp + sync["offset_s"], times, angles)
        if sensor is not None:
            errors.append(sensor - angle)
    if not errors:
        return {"status": "unavailable", "reason": "No complete manually placed frames overlap wearable angle samples."}
    return _stats(errors, "wearable minus manually placed signed sagittal angle")


def pose_scope(location):
    full = read(location / "pose_report.json")
    if not full:
        return {}
    selection = read(location / "pose_interval.json") or {}
    if selection.get("full_revision") == (location / "pose_report.json").stat().st_mtime_ns:
        return {"report": selection["report"], "selection": selection["range"],
                "suggested_interval": full.get("suggested_interval"), "full_ambiguous_frames": full.get("ambiguous_frames", 0)}
    return {"report": full, "selection": None, "suggested_interval": full.get("suggested_interval"),
            "full_ambiguous_frames": full.get("ambiguous_frames", 0)}


def _pose_comparison(folder, location, clip, sync, version_id):
    unavailable = {"status": "unavailable", "samples": []}
    if sync.get("status") != "passed":
        return {**unavailable, "reason": "Match three or more physical cues before comparing knee curves."}
    needed = [folder / "KS-SHANK_raw.csv", folder / "quality.json", folder / "walking_analysis_inputs.json",
              folder / "knee_angle.csv", location / "pose_report.json", location / "pose_tracks.json"]
    try:
        stamp = [version_id, *[p.stat().st_mtime_ns for p in needed]]
    except FileNotFoundError:
        return {**unavailable, "reason": "Complete camera processing and calibrated wearable walking analysis first."}
    scope = pose_scope(location)
    report = scope.get("report") or {}
    if report.get("status") not in ("partial", "ready") or report.get("ambiguous_frames", 0):
        return {**unavailable, "reason": "Choose a usable single-walker interval in the camera clip."}
    interval = scope.get("selection") or {"first_frame": 0, "last_frame": clip["frame_count"] - 1}
    stamp.extend([interval["first_frame"], interval["last_frame"]])
    cache = location / "aligned_knee.json"
    prior = read(cache)
    if prior and prior.get("revision") == stamp:
        return prior["comparison"]
    try:
        times, angles, review = _wearable_curve(folder, sync, clip["provenance"])
        left, right = review["walking_interval_s"]
        if not all(isinstance(x, (int, float)) and math.isfinite(x) for x in (left, right)) or left >= right:
            raise ValueError("Confirm the straight walking interval on the shank clock.")
    except (KeyError, TypeError, ValueError) as exc:
        return {**unavailable, "reason": str(exc) if isinstance(exc, ValueError) else "Confirm the straight walking interval."}
    from .pose_gait import read_track_page

    leg = clip["instrumented_leg"]
    lo, hi = sync["camera_support_s"]
    stride = max(1, math.ceil(clip["frame_count"] / 500))
    samples, errors = [], []
    gap = True
    for offset in range(0, clip["frame_count"], 160):
        for row in read_track_page(location, offset, 160)["frames"]:
            if not interval["first_frame"] <= row["frame"] <= interval["last_frame"]:
                continue
            t = row["time_s"]
            target = sync["slope"] * t + sync["offset_s"]
            if not (lo <= t <= hi and left <= target <= right):
                continue
            camera = row["sides"][leg]["joints"]["knee"]["angle_deg"]
            sensor = _wearable_at(target, times, angles)
            if camera is None or sensor is None:
                if not gap:
                    samples.append(None)
                gap = True
                continue
            sensor = abs(sensor)
            errors.append(sensor - camera)
            if gap or row["frame"] % stride == 0:
                samples.append({"video_s": t, "shank_s": target, "camera_deg": camera, "wearable_deg": sensor})
            gap = False
    result = ({**_stats(errors, "wearable knee-bend magnitude minus automatic 2D knee bend on the same side"),
               "samples": samples}
              if len(errors) >= 3 else {**unavailable, "reason": "Too few usable same-side frames overlap the walking interval."})
    write(cache, {"revision": stamp, "comparison": result})
    return result


def report_clip(folder):
    storage = Path(folder) / "camera_markers"
    selected = read(storage / "selected.json") or {}
    key = selected.get("clip_id", "")
    if len(key) == 32 and all(c in "0123456789abcdef" for c in key) and (storage / key / "clip.json").is_file():
        return storage / key
    clips = _dated_files(storage, "*/clip.json")
    return clips[0].parent if clips else None


def _latest_review(folder, location, clip):
    versions = _dated_files(location / "annotations", "*.json")
    if not versions:
        return None
    doc = _read_json(versions[0])
    doc["sync"] = _sync_quality(doc["cues"], clip["frame_times_s"], _shank_span(folder))
    return doc


def marker_summary(folder, jobs=None):
    folder = Path(folder)
    storage = folder / "camera_markers"
    summary = {
        "clip_count": len(_dated_files(storage, "*/clip.json")),
        "annotation_version_count": len(_dated_files(storage, "*/annotations/*.json")),
        "annotated_frame_count": 0, "event_count": 0, "cue_count": 0, "sync_status": "unavailable",
        "pose_state": "not_started", "pose": None,
    }
    location = report_clip(folder)
    if not location:
        return summary
    clip = _read_json(location / "clip.json")
    summary.update(clip_id=clip["id"], clip_duration_s=clip["last_frame_s"], frame_count=clip["frame_count"], provenance=clip["provenance"])
    if jobs:
        jobs.schedule(location, clip)
        state = jobs.status(location)
    else:
        state = {"state": "ready"} if (location / "pose_report.json").is_file() else read(location / "pose_error.json", {})
    scope = pose_scope(location) if state.get("state") == "ready" else {}
    summary.update(pose_state=state.get("state", "not_started"), pose=scope.get("report"), pose_reason=state.get("reason"),
                   pose_selection=scope.get("selection"), suggested_interval=scope.get("suggested_interval"))
    doc = _latest_review(folder, location, clip)
    if doc:
        sync = doc["sync"]
        comparison = _pose_comparison(folder, location, clip, sync, doc["version_id"])
        summary.update(
            annotation_version_id=doc["version_id"], annotated_frame_count=len(doc["frames"]),
            event_count=len(doc["events"]), cue_count=len(doc["cues"]),
            sync_status=sync["status"], sync=sync, agreement=_agreement(folder, doc, clip),
            pose_agreement={key: val for key, val in comparison.items() if key != "samples"},
        )
    return summary


def _teammate_export(document, clip):
    names = sorted({name for row in document["frames"] for name in row["points"]})
    if not names:
        raise HTTPException(422, "Place or mark at least one anatomical landmark before exporting.")
    width, height = clip["width"], clip["height"]
    frames = []
    annotated = []
    for row in document["frames"]:
        points = dict.fromkeys(names)
        for name, point in row["points"].items():
            if point:
                annotated.append(point)
                points[name] = {"x_px": point["x"] * width, "y_px": point["y"] * height}
        frames.append({"frame_index": row["frame"], "video_time_s": row["video_time_s"], "points": points})
    method = "manual"
    if any(point["source"] == "optical_flow" for point in annotated):
        method = "automatic_reviewed" if any(point["reviewed"] for point in annotated) else "automatic"
    result = {
        "schema_version": "1.0", "provenance": document["provenance"], "session_id": document["session_id"],
        "video_file": f"camera_markers/{clip['id']}/preview.mp4", "instrumented_leg": clip["instrumented_leg"],
        "width_px": width, "height_px": height, "method": method, "frames": frames,
    }
    if document["sync"]["status"] in ("provisional", "passed"):
        result["sync_cues"] = [
            {"video_time_s": cue["video_time_s"], "shank_elapsed_s": cue["shank_elapsed_s"]}
            for cue in document["cues"]
        ]
    return result


async def _body(request, limit):
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > limit:
            raise HTTPException(413, "The request exceeds the size limit.")
        data.extend(chunk)
    return data


def create_router(resolve_session, jobs=None, on_clip_saved=None):
    """Mount this router on the authenticated, same-origin FastAPI app."""
    router = APIRouter(prefix="/api/sessions/{session_id}/markers", tags=["camera markers"], default_response_class=PrivateJSONResponse)

    def session_storage(session_id):
        session, folder = resolve_session(session_id)
        if session.get("consent_video") is not True:
            raise HTTPException(403, "This session does not grant video consent.")
        return session, Path(folder), Path(folder) / "camera_markers"

    def clip_location(session_id, clip_id):
        session, folder, storage = session_storage(session_id)
        location = storage / clip_id.hex
        metadata = location / "clip.json"
        if not metadata.is_file():
            raise HTTPException(404, "Video clip not found in this session.")
        return session, folder, location, _read_json(metadata)

    @router.get("")
    def list_clips(session_id: str):
        _, folder, storage = session_storage(session_id)
        clips = []
        for path in _dated_files(storage, "*/clip.json"):
            data = _read_json(path)
            data.pop("frame_times_s")
            clips.append(data)
        from .camera_clock import shank_cue_candidates
        current = report_clip(folder)
        return {"clips": clips, "report_clip_id": current.name if current else None,
                "shank_elapsed_max_s": _shank_span(folder), "shank_cue_candidates": shank_cue_candidates(folder)}

    @router.post("/clip", status_code=201)
    async def upload_clip(session_id: str, request: Request):
        import hashlib

        session, _, storage = session_storage(session_id)
        if session.get("leg") not in ("left", "right"):
            raise HTTPException(422, "Set this session's instrumented leg before adding video.")
        key = request.headers.get("x-kneesense-upload-id")
        try:
            clip_id = UUID(key).hex if key is not None else uuid4().hex
        except ValueError as exc:
            raise HTTPException(422, "The clip upload ID must be a UUID.") from exc
        destination = storage / clip_id
        if not destination.exists() and len(_dated_files(storage, "*/clip.json")) >= MAX_CLIPS:
            raise HTTPException(409, "This session already has six clips. Start another session for a new clip.")
        storage.mkdir(mode=0o700, parents=True, exist_ok=True)
        digest = hashlib.sha256() if key is not None else None

        def existing_upload():
            if not (destination / "clip.json").is_file():
                return None
            receipt = destination / "upload.sha256"
            if not digest or not receipt.is_file() or receipt.read_text(encoding="ascii") != digest.hexdigest():
                raise HTTPException(409, "This upload ID already belongs to different video data.")
            # Replays can recover a failed response. Respect the current report clip,
            # which may have changed in the time since the original upload.
            session_storage(session_id)
            clip = _read_json(destination / "clip.json")
            if on_clip_saved:
                on_clip_saved(session_id)
            if jobs:
                jobs.schedule(destination, clip)
            return clip

        with TemporaryDirectory(prefix=".upload-", dir=storage) as temporary:
            staging = Path(temporary)
            received = 0
            with (staging / "upload").open("xb") as output:
                async for chunk in request.stream():
                    received += len(chunk)
                    if received > UPLOAD_LIMIT:
                        raise HTTPException(413, "Videos must be at most 100 MiB.")
                    output.write(chunk)
                    if digest:
                        digest.update(chunk)
            if prior := existing_upload():
                return prior
            try:
                clip = await run_in_threadpool(_prepare_clip, staging)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
            (staging / "upload").unlink()
            provenance = (
                "SIMULATED" if session.get("simulated") is True
                or any(str(session.get(key, "")).upper() == "SIMULATED" for key in ("source", "provenance"))
                else "RECORDED"
            )
            clip.update(
                id=clip_id, session_id=session_id, instrumented_leg=session.get("leg"), provenance=provenance,
                created_at=datetime.now(UTC).isoformat(),
            )
            from .camera_clock import recording_window
            window = recording_window(request.headers, clip)
            if window:
                clip["recording_window"] = window
            _write_json(staging / "clip.json", clip)
            if digest:
                (staging / "upload.sha256").write_text(digest.hexdigest(), encoding="ascii")
            # Recheck consent before exposing the processed clip if consent changed during conversion.
            session_storage(session_id)
            if prior := existing_upload():
                return prior
            if len(_dated_files(storage, "*/clip.json")) >= MAX_CLIPS:
                raise HTTPException(409, "This session already has six clips. Start another session for a new clip.")
            try:
                staging.rename(destination)
            except OSError:
                if prior := existing_upload():
                    return prior
                raise
            write(storage / "selected.json", {"clip_id": clip_id})
        if on_clip_saved:
            on_clip_saved(session_id)
        if jobs:
            jobs.schedule(storage / clip_id, clip)
        return clip

    @router.get("/clip/{clip_id}")
    def describe_clip(session_id: str, clip_id: UUID):
        _, _, _, clip = clip_location(session_id, clip_id)
        return clip

    @router.post("/clip/{clip_id}/select")
    def select_clip(session_id: str, clip_id: UUID):
        _, _, path, clip = clip_location(session_id, clip_id)
        write(path.parent / "selected.json", {"clip_id": clip["id"]})
        if jobs:
            jobs.schedule(path, clip)
        if on_clip_saved:
            on_clip_saved(session_id)
        return {"clip_id": clip["id"]}

    @router.get("/clip/{clip_id}/pose")
    def get_pose(session_id: str, clip_id: UUID):
        _, _, path, clip = clip_location(session_id, clip_id)
        if jobs is None:
            raise HTTPException(503, "Pose processing is unavailable.")
        jobs.schedule(path, clip)
        return {**jobs.status(path), **pose_scope(path)}

    @router.post("/clip/{clip_id}/pose/interval")
    def select_interval(session_id: str, clip_id: UUID, choice: PoseInterval):
        _, _, path, clip = clip_location(session_id, clip_id)
        if not (path / "pose_report.json").is_file():
            raise HTTPException(409, "Finish automatic tracking before choosing an interval.")
        if not choice.single_walker_confirmed:
            raise ValueError("Review the interval and confirm that it shows the same walker.")
        if not 0 <= choice.first_frame < choice.last_frame < clip["frame_count"]:
            raise ValueError("Choose the first and last frame of a continuous single-walker interval.")
        from .pose_gait import summarize_interval
        result = summarize_interval(path, clip, choice.first_frame, choice.last_frame)
        write(path / "pose_interval.json", {"full_revision": (path / "pose_report.json").stat().st_mtime_ns,
              "range": choice.model_dump(), "report": result})
        if on_clip_saved:
            on_clip_saved(session_id)
        return {"state": "ready", **pose_scope(path)}

    @router.delete("/clip/{clip_id}/pose/interval")
    def clear_interval(session_id: str, clip_id: UUID):
        _, _, path, _ = clip_location(session_id, clip_id)
        (path / "pose_interval.json").unlink(missing_ok=True)
        if on_clip_saved:
            on_clip_saved(session_id)
        return {"state": "ready", **pose_scope(path)}

    @router.post("/clip/{clip_id}/pose")
    def retry_pose(session_id: str, clip_id: UUID):
        _, _, path, clip = clip_location(session_id, clip_id)
        if jobs is None:
            raise HTTPException(503, "Pose processing is unavailable.")
        jobs.schedule(path, clip, retry=True)
        return jobs.status(path)

    @router.get("/clip/{clip_id}/pose/frames")
    def pose_frames(session_id: str, clip_id: UUID, start: int = 0, limit: int = 120):
        _, _, path, clip = clip_location(session_id, clip_id)
        if not 0 <= start < clip["frame_count"] or not 1 <= limit <= 240:
            raise HTTPException(422, "Use a valid starting frame and a page size from 1 to 240.")
        if not (path / "pose_report.json").is_file():
            raise HTTPException(409, "Camera tracking is still pending.")
        from .pose_gait import read_track_page
        return read_track_page(path, start, limit)

    @router.get("/clip/{clip_id}/pose/curve")
    def pose_curve(session_id: str, clip_id: UUID, name: str = "knee", quantity: str = "angle_deg"):
        _, _, path, clip = clip_location(session_id, clip_id)
        if not (path / "pose_report.json").is_file():
            raise HTTPException(409, "Camera tracking is still pending.")
        from .pose_gait import JOINTS, SEGMENTS, read_track_page
        if name in JOINTS and quantity in ("angle_deg", "velocity_deg_s", "acceleration_deg_s2"):
            group = "joints"
        elif name in SEGMENTS and quantity in ("horizontal_deg", "vertical_deg"):
            group = "segments"
        else:
            raise HTTPException(422, "Select a supported camera measure and joint or segment.")
        # Reduce only for plotting. Keep each continuity break, including short occlusions.
        samples = []
        scope = pose_scope(path)
        if scope["report"].get("ambiguous_frames", 0):
            return {"samples": []}
        selection = scope.get("selection") or {"first_frame": 0, "last_frame": clip["frame_count"] - 1}
        stride = max(1, math.ceil((selection["last_frame"] - selection["first_frame"] + 1) / 450))
        visibility = None
        for start in range(0, clip["frame_count"], 240):
            for row in read_track_page(path, start, 240)["frames"]:
                if not selection["first_frame"] <= row["frame"] <= selection["last_frame"]:
                    continue
                vals = [row["sides"][side][group][name][quantity] for side in ("left", "right")]
                new = tuple(v is not None for v in vals)
                sample = [row["time_s"], *vals]
                if new != visibility or row["frame"] % stride == 0 or row["frame"] == selection["last_frame"]:
                    samples.append(sample)
                visibility = new
        return {"samples": samples}

    @router.get("/clip/{clip_id}/comparison")
    def comparison(session_id: str, clip_id: UUID):
        _, folder, path, clip = clip_location(session_id, clip_id)
        doc = _latest_review(folder, path, clip)
        if not doc:
            return {"status": "unavailable", "samples": [], "reason": "Match the shared taps in Camera & wearable sync."}
        return _pose_comparison(folder, path, clip, doc["sync"], doc["version_id"])

    @router.post("/live-pose")
    async def live_pose(session_id: str, request: Request):
        session_storage(session_id)
        if not jobs:
            raise HTTPException(503, "Live landmarks are unavailable.")
        data = bytes(await _body(request, 300 * 1024))
        from io import BytesIO

        from PIL import Image, UnidentifiedImageError
        try:
            with Image.open(BytesIO(data)) as frame:
                if frame.format != "JPEG" or max(frame.size) > 960 or min(frame.size) > 720:
                    raise ValueError("Use a JPEG preview up to 960 × 720 pixels.")
        except (OSError, UnidentifiedImageError, ValueError, Image.DecompressionBombError) as exc:
            raise HTTPException(422, "Use a JPEG preview up to 960 × 720 pixels.") from exc
        try:
            return await run_in_threadpool(jobs.live, data)
        except (ImportError, OSError, RuntimeError) as exc:
            raise HTTPException(503, "The live landmark detector is unavailable. The camera can still record.") from exc

    @router.get("/clip/{clip_id}/video")
    def video(session_id: str, clip_id: UUID):
        _, _, folder, _ = clip_location(session_id, clip_id)
        return FileResponse(folder / "preview.mp4", media_type="video/mp4", headers=PRIVATE_HEADERS)

    @router.get("/clip/{clip_id}/frame/{frame_index}")
    def frame(session_id: str, clip_id: UUID, frame_index: int):
        _, _, folder, clip = clip_location(session_id, clip_id)
        if not 0 <= frame_index < clip["frame_count"]:
            raise HTTPException(404, "Frame not found.")
        image = _still(folder, clip["frame_times_s"][frame_index])
        return Response(image, media_type="image/jpeg", headers=PRIVATE_HEADERS)

    @router.post("/clip/{clip_id}/track")
    def suggest_track(session_id: str, clip_id: UUID, seed: TrackSeed):
        _, _, folder, clip = clip_location(session_id, clip_id)
        if seed.frame >= clip["frame_count"] or seed.marker not in POINT_NAMES:
            raise HTTPException(422, "Choose a valid frame and named anatomical point.")
        av, _, _ = _media()
        try:
            from .marker_engine.optical_flow import track
        except ImportError:
            from marker_engine.optical_flow import track
        last = min(seed.frame + seed.frames_forward, clip["frame_count"] - 1)
        try:
            points = [
                {"frame": index, "x": x, "y": y, "source": "optical_flow", "reviewed": False}
                for index, x, y in track(
                    folder, {"index": seed.frame, "x": seed.x, "y": seed.y}, clip["frame_times_s"], last
                )
                if index != seed.frame and 0 <= x < 1 and 0 <= y < 1
            ]
        except av.error.FFmpegError as exc:
            raise HTTPException(422, "The tracker could not decode the review clip.") from exc
        return {"marker": seed.marker, "points": points, "requested_last_frame": last}

    @router.get("/clip/{clip_id}/annotations")
    def read_annotations(session_id: str, clip_id: UUID):
        _, folder, location, clip = clip_location(session_id, clip_id)
        versions = _dated_files(location / "annotations", "*.json")
        latest = _read_json(versions[0]) if versions else None
        if latest:
            latest["sync"] = _sync_quality(latest["cues"], clip["frame_times_s"], _shank_span(folder))
            latest["agreement"] = _agreement(folder, latest, clip)
        return {"latest": latest, "version_ids": [path.stem for path in versions]}

    @router.get("/clip/{clip_id}/annotations/{version_id}")
    def read_version(session_id: str, clip_id: UUID, version_id: UUID):
        _, _, location, _ = clip_location(session_id, clip_id)
        version = location / "annotations" / f"{version_id.hex}.json"
        if not version.is_file():
            raise HTTPException(404, "Annotation version not found.")
        return _read_json(version)

    @router.get("/clip/{clip_id}/annotations/{version_id}/schema-export")
    def export_version(session_id: str, clip_id: UUID, version_id: UUID):
        _, folder, location, clip = clip_location(session_id, clip_id)
        version = location / "annotations" / f"{version_id.hex}.json"
        if not version.is_file():
            raise HTTPException(404, "Annotation version not found.")
        document = _read_json(version)
        document["sync"] = _sync_quality(document["cues"], clip["frame_times_s"], _shank_span(folder))
        filename = f"video-markers-{clip_id.hex[:8]}-{version_id.hex[:8]}.json"
        return PrivateJSONResponse(_teammate_export(document, clip), headers={"Content-Disposition": f'attachment; filename="{filename}"'})

    @router.post("/clip/{clip_id}/annotations", status_code=201)
    async def save_annotations(session_id: str, clip_id: UUID, request: Request):
        session, folder, location, clip = clip_location(session_id, clip_id)
        try:
            payload = await _body(request, ANNOTATION_LIMIT)
            annotations = Annotation.model_validate_json(bytes(payload))
            session_storage(session_id)
            document = _annotation_document(annotations, clip, session, await run_in_threadpool(_shank_span, folder))
        except ValidationError as exc:
            first = exc.errors(include_input=False, include_context=False)[0]
            location_text = ".".join(str(part) for part in first["loc"])
            raise HTTPException(422, f"{location_text or 'Annotations'}: {first['msg']}") from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        versions = location / "annotations"
        versions.mkdir(mode=0o700, exist_ok=True)
        if len(_dated_files(versions, "*.json")) >= MAX_VERSIONS:
            raise HTTPException(409, "This clip has reached the annotation version limit.")
        with TemporaryDirectory(prefix=".save-", dir=versions) as temporary:
            staging = Path(temporary) / "version.json"
            _write_json(staging, document)
            staging.rename(versions / f"{document['version_id']}.json")
        return {**document, "agreement": await run_in_threadpool(_agreement, folder, document, clip)}

    return router
