"""Local single-person 2D pose, timestamped angular kinematics and walking estimates."""

from __future__ import annotations

import io
import json
import math
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import av
import numpy as np

MODEL = Path(__file__).with_name("models") / "pose_landmarker_full.task"
MODEL_NAME = "MediaPipe Pose Landmarker Full / float16 v1"
SIDES = ("left", "right")
POINT_INDICES = {
    "shoulder": 11,
    "elbow": 13,
    "wrist": 15,
    "hip": 23,
    "knee": 25,
    "ankle": 27,
    "heel": 29,
    "toe": 31,
}
NAMES = tuple(POINT_INDICES)
INDEX = {name: index for index, name in enumerate(NAMES)}
SEGMENTS = {
    "trunk": ("shoulder", "hip"),
    "upper_arm": ("shoulder", "elbow"),
    "forearm": ("elbow", "wrist"),
    "thigh": ("hip", "knee"),
    "shank": ("knee", "ankle"),
    "foot": ("heel", "toe"),
}
JOINTS = {
    "knee": ("thigh", "shank"),
    "elbow": ("upper_arm", "forearm"),
    "hip": ("trunk", "thigh"),
    "shoulder": ("trunk", "upper_arm"),
}
CONFIDENCE_MIN = 0.55
DERIVATIVE_RADIUS_S = 0.15


def _detector(video):
    import mediapipe as mp

    vision = mp.tasks.vision
    options = vision.PoseLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(
            model_asset_path=str(MODEL), delegate=mp.tasks.BaseOptions.Delegate.CPU
        ),
        running_mode=vision.RunningMode.VIDEO if video else vision.RunningMode.IMAGE,
        num_poses=2,
        min_pose_detection_confidence=0.5,
        min_pose_presence_confidence=0.5,
        min_tracking_confidence=0.5,
        output_segmentation_masks=False,
    )
    return mp, vision.PoseLandmarker.create_from_options(options)


def _coordinates(result):
    points = np.full((2, len(NAMES), 3), np.nan, dtype=np.float32)
    if len(result.pose_landmarks) == 1:
        pose = result.pose_landmarks[0]
        for side in range(2):
            for idx, landmark in enumerate(POINT_INDICES.values()):
                p = pose[landmark + side]
                if (
                    p.visibility is None
                    or p.presence is None
                    or not (math.isfinite(p.visibility) and math.isfinite(p.presence))
                ):
                    continue
                score = min(p.visibility, p.presence)
                if CONFIDENCE_MIN <= score <= 1 and 0 <= p.x < 1 and 0 <= p.y < 1:
                    points[side, idx] = (p.x, p.y, score)
    return points


def _number(value, digits=3):
    return round(float(value), digits) if math.isfinite(value) else None


def _screen_points(values):
    return {
        name: {
            "x": min(round(float(x), 6), 0.999999),
            "y": min(round(float(y), 6), 0.999999),
            "confidence": round(float(score), 3),
        }
        if math.isfinite(score)
        else None
        for name, (x, y, score) in zip(NAMES, values)
    }


class LivePoseDetector:
    """Stateless image inference for an operator's preview; callers serialize access."""

    def __init__(self):
        self._mp, self._model = _detector(video=False)

    def detect_jpeg(self, jpeg_bytes):
        from PIL import Image, UnidentifiedImageError

        try:
            with Image.open(io.BytesIO(jpeg_bytes)) as image:
                if image.format != "JPEG" or image.width * image.height > 1920 * 1080:
                    raise ValueError("Use a JPEG preview frame up to 1920 × 1080.")
                image.thumbnail((720, 720))
                rgb = np.ascontiguousarray(image.convert("RGB"))
        except (UnidentifiedImageError, OSError) as exc:
            raise ValueError("The preview frame is not a readable JPEG image.") from exc
        frame = self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=rgb)
        points = _coordinates(self._model.detect(frame))
        return {side: _screen_points(points[index]) for index, side in enumerate(SIDES)}

    def close(self):
        self._model.close()


def _infer_video(path, times):
    """Keep the preview decoder's PTS and dimensions authoritative for all output."""
    points = np.full((len(times), 2, len(NAMES), 3), np.nan, dtype=np.float32)
    counts = np.zeros(len(times), dtype=np.uint8)
    mp, detector = _detector(video=True)
    with detector, av.open(str(path)) as movie:
        stream = movie.streams.video[0]
        stream.codec_context.thread_count = 2
        width, height = stream.codec_context.width, stream.codec_context.height
        scale = min(1.0, 960 / max(width, height))
        shape = {
            "width": max(1, round(width * scale)),
            "height": max(1, round(height * scale)),
        }
        count = 0
        previous_tick = -1
        for index, frame in enumerate(movie.decode(stream)):
            if (
                index >= len(times)
                or frame.time is None
                or abs(frame.time - times[index]) > 0.000025
            ):
                raise ValueError(
                    "Camera frame timestamps no longer match the original review clip."
                )
            # MediaPipe accepts integer milliseconds. Preserve original sub-ms precision in every exported time.
            tick = max(previous_tick + 1, round(1000 * times[index]))
            rgb = frame.reformat(format="rgb24", **shape).to_ndarray()
            result = detector.detect_for_video(
                mp.Image(
                    image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)
                ),
                tick,
            )
            points[index] = _coordinates(result)
            counts[index] = len(result.pose_landmarks)
            previous_tick = tick
            count += 1
    if count != len(times):
        raise ValueError(
            "The review clip has fewer frames than its presentation timestamps."
        )
    return points, counts, width, height


def _continuous(mask, times):
    """Runs contain actual consecutive observations and cannot cross a missing or late frame."""
    good = np.flatnonzero(mask)
    if not len(good):
        return []
    typical_dt = np.median(np.diff(times))
    max_gap = min(0.20, max(0.045, 2.2 * typical_dt))
    breaks = (
        np.flatnonzero((np.diff(good) != 1) | (np.diff(times[good]) > max_gap + 1e-8))
        + 1
    )
    return np.split(good, breaks)


def _rates(times, angles):
    """Local quadratic on actual PTS with two-sided support. No estimates across gaps."""
    rates = np.full((len(times), 2), np.nan)
    for run in _continuous(np.isfinite(angles), times):
        if len(run) < 5:
            continue
        stamps = times[run]
        lo = np.searchsorted(stamps, stamps - DERIVATIVE_RADIUS_S - 1e-7)
        hi = np.searchsorted(stamps, stamps + DERIVATIVE_RADIUS_S + 1e-7, side="right")
        for center in np.flatnonzero(
            (np.arange(len(run)) - lo >= 2) & (hi - np.arange(len(run)) >= 3)
        ):
            selection = run[lo[center] : hi[center]]
            delta = times[selection] - stamps[center]
            if -delta[0] < 0.055 or delta[-1] < 0.055:
                continue
            # Fit on a normalized time axis. Restore °/s and °/s² by chain rule.
            local = delta / DERIVATIVE_RADIUS_S
            basis = np.column_stack((np.ones_like(local), local, local**2))
            _, velocity, curvature = np.linalg.lstsq(
                basis, angles[selection], rcond=None
            )[0]
            rates[run[center]] = (
                velocity / DERIVATIVE_RADIUS_S,
                2 * curvature / DERIVATIVE_RADIUS_S**2,
            )
    return rates


def _joint_curve(times, bend):
    rates = np.stack([_rates(times, bend[:, side]) for side in range(2)], axis=1)
    return np.concatenate((bend[..., None], rates), axis=-1)


def _kinematics(points, times, width, height):
    # A normalized 16:9 image distorts angles; use displayed pixel distances for geometry.
    pixels = points[..., :2].astype(float) * [width, height]
    vectors, segments = {}, {}
    for name, (first, last) in SEGMENTS.items():
        vector = pixels[:, :, INDEX[last]] - pixels[:, :, INDEX[first]]
        vector[np.linalg.norm(vector, axis=-1) < max(2, 0.008 * min(width, height))] = (
            np.nan
        )
        vectors[name] = vector
        horiz = np.degrees(np.arctan2(-vector[..., 1], vector[..., 0]))
        segments[name] = np.stack((horiz, (horiz + 270) % 360 - 180), axis=-1)
    joints = {}
    for name, (first, last) in JOINTS.items():
        a, b = vectors[first], vectors[last]
        cross = a[..., 0] * b[..., 1] - a[..., 1] * b[..., 0]
        bend = np.degrees(np.arctan2(np.abs(cross), (a * b).sum(axis=-1)))
        joints[name] = _joint_curve(times, bend)
    return pixels, segments, joints


def _measure(key, label, value, unit, side, meaning, count):
    return {
        "key": "camera_" + key,
        "label": label,
        "value": _number(value, 5),
        "unit": unit,
        "source": "camera_pose",
        "side": side,
        "meaning": meaning,
        "n_observations": int(count),
    }


def _longest_observations(values, times):
    runs = _continuous(np.isfinite(values), times)
    return max(
        runs, key=lambda r: times[r[-1]] - times[r[0]], default=np.empty(0, dtype=int)
    )


def _absolute_rate_p95(values, times):
    run = _longest_observations(values, times)
    if len(run) < 6 or times[run[-1]] - times[run[0]] < 0.20 - 1e-8:
        return None, len(run)
    return _number(np.percentile(np.abs(values[run]), 95), 5), len(run)


def _joint_summaries(joints, times):
    measures, rows = [], []
    for side_no, side in enumerate(SIDES):
        for joint, curve in joints.items():
            angles = curve[:, side_no, 0]
            valid = _longest_observations(angles, times)
            if len(valid) < 6 or times[valid[-1]] - times[valid[0]] < 0.5 - 1e-8:
                continue
            lo, hi = np.percentile(angles[valid], [5, 95])
            stamp = times[valid]
            velocity, speed_frames = _absolute_rate_p95(curve[valid, side_no, 1], stamp)
            acceleration, accel_frames = _absolute_rate_p95(
                curve[valid, side_no, 2], stamp
            )
            rows.append(
                {
                    "side": side,
                    "joint": joint,
                    "angle_p05_deg": _number(lo, 5),
                    "angle_p95_deg": _number(hi, 5),
                    "angular_speed_p95_deg_s": velocity,
                    "angular_acceleration_p95_deg_s2": acceleration,
                    "angle_frames": len(valid),
                    "velocity_frames": speed_frames,
                    "acceleration_frames": accel_frames,
                }
            )
            measures.append(
                _measure(
                    f"{side}_{joint}_observed_arc_deg",
                    f"{side.title()} {joint} observed arc",
                    hi - lo,
                    "°",
                    side,
                    "Spread between the 5th and 95th percentile of projected angles in the longest continuously visible segment.",
                    len(valid),
                )
            )
    return measures, rows


def _heel_peaks(pixels, times, side_no):
    hip = pixels[:, side_no, INDEX["hip"]]
    heel = pixels[:, side_no, INDEX["heel"]]
    relative = heel - hip
    candidates = []
    for run in _continuous(np.isfinite(relative).all(axis=1), times):
        if times[run[-1]] - times[run[0]] < 0.65:
            continue
        stamp = times[run]
        rel = relative[run]
        # Scale the excursion threshold to the subject in this side view.
        leg_px = np.median(np.linalg.norm(rel, axis=1))
        if leg_px < 15:
            continue
        raw = rel[:, 0]
        smooth = raw.copy()
        smooth[1:-1] = np.median(np.stack([raw[:-2], raw[1:-1], raw[2:]]), axis=0)
        for direction in (-1, 1):
            signal = direction * smooth
            # Collapse flat peaks to their midpoint and preserve native timestamps.
            rises = np.flatnonzero(np.diff(signal) > 0) + 1
            falls = np.flatnonzero(np.diff(signal) < 0)
            if not len(falls):
                continue
            for start in rises:
                after = np.searchsorted(falls, start)
                if after == len(falls):
                    continue
                end = falls[after]
                if signal[end] != signal[start]:
                    continue
                peak = (start + end) // 2
                t = stamp[peak]
                left = np.searchsorted(stamp, t - 0.24)
                right = np.searchsorted(stamp, t + 0.24, side="right") - 1
                if (
                    t - stamp[left] < 0.15
                    or stamp[right] - t < 0.15
                    or signal[peak] < 0.035 * leg_px
                ):
                    continue
                prominence = signal[peak] - max(
                    min(signal[left : peak + 1]), min(signal[peak : right + 1])
                )
                if (
                    prominence < 0.029 * leg_px
                    or signal[peak] < max(signal[left : right + 1]) - 0.002 * leg_px
                ):
                    continue
                # Require forward travel in the image; stationary pose, jogging in place and turns are ambiguous.
                displacement = hip[run[right]] - hip[run[left]]
                travel = direction * displacement[0]
                if (
                    travel < max(0.085 * leg_px, 1.15 * abs(displacement[1]))
                    or rel[peak, 1] < 0.45 * leg_px
                ):
                    continue
                candidate = {
                    "frame": int(run[peak]),
                    "time_s": float(t),
                    "side": SIDES[side_no],
                    "kind": "initial_contact",
                    "source": "camera_pose",
                    "direction": direction,
                    "prominence": float(prominence / leg_px),
                }
                candidates.append(candidate)
    selected = []
    for candidate in sorted(candidates, key=lambda event: event["time_s"]):
        if selected and candidate["time_s"] - selected[-1]["time_s"] < 0.32:
            if candidate["prominence"] > selected[-1]["prominence"]:
                selected[-1] = candidate
        else:
            selected.append(candidate)
    return selected


def _continuous_events(times, valid, first, second):
    observed = times[first : second + 1][valid[first : second + 1]]
    return (
        len(observed) >= 2
        and np.diff(np.r_[times[first], observed, times[second]]).max() <= 0.15
    )


def _single_foot_strides(candidates, pixels, times, valid):
    """A visible near leg can provide stride time when the far leg is hidden."""
    measures, contacts = [], []
    for side_no, side in enumerate(SIDES):
        hip_to_heel = (
            pixels[:, side_no, INDEX["heel"]] - pixels[:, side_no, INDEX["hip"]]
        )
        best, run = [], []
        for event in candidates[side_no]:
            if run:
                previous = run[-1]
                first, last = previous["frame"], event["frame"]
                dt = times[last] - times[first]
                visible = hip_to_heel[first : last + 1][
                    valid[first : last + 1, side_no]
                ]
                behind = np.min(event["direction"] * visible[:, 0]) < -0.04 * np.median(
                    np.linalg.norm(visible, axis=1)
                )
                if (
                    not 0.5 <= dt <= 2.4
                    or previous["direction"] != event["direction"]
                    or not behind
                    or not _continuous_events(times, valid[:, side_no], first, last)
                ):
                    if len(run) > len(best):
                        best = run
                    run = []
            run.append(event)
        if len(run) > len(best):
            best = run
        if len(best) >= 3:
            strides = np.diff([event["time_s"] for event in best])
            measures.append(
                _measure(
                    f"{side}_stride_time_s",
                    f"{side.title()} stride time",
                    strides.mean(),
                    "s",
                    side,
                    "Mean interval between consecutive estimated contacts of this visible foot during repeated forward and backward heel motion.",
                    len(strides),
                )
            )
            contacts.extend(best)
    return measures, sorted(contacts, key=lambda event: event["time_s"])


def _visible_events(events):
    return [
        {
            key: value
            for key, value in event.items()
            if key not in ("direction", "prominence")
        }
        for event in events
    ]


def _gait(pixels, times):
    candidates = [_heel_peaks(pixels, times, side) for side in range(2)]
    valid = np.isfinite(pixels[:, :, INDEX["heel"], 0]) & np.isfinite(
        pixels[:, :, INDEX["hip"], 0]
    )
    events = sorted(candidates[0] + candidates[1], key=lambda e: e["time_s"])
    runs = []
    current = []
    for event in events:
        if current:
            last = current[-1]
            elapsed = event["time_s"] - last["time_s"]
            if (
                not 0.18 <= elapsed <= 1.6
                or event["side"] == last["side"]
                or event["direction"] != last["direction"]
                or not _continuous_events(
                    times, valid.all(axis=1), last["frame"], event["frame"]
                )
            ):
                runs.append(current)
                current = []
        current.append(event)
    runs.append(current)
    bout = max(runs, key=len)
    if len(bout) < 4:
        measures, contacts = _single_foot_strides(candidates, pixels, times, valid)
        return measures, _visible_events(contacts)
    steps = np.diff([e["time_s"] for e in bout])
    # Compensate unequal counts at the sequence boundaries by pairing left and right step intervals.
    paired_count = len(steps) // 2 * 2
    paired = steps[:paired_count]
    endings = [e["side"] for e in bout[1 : paired_count + 1]]
    means = {}
    measures = [
        _measure(
            "cadence_steps_min",
            "Cadence from video",
            60 / steps.mean(),
            "steps/min",
            None,
            "Steps per minute from consecutive alternating heel-forward peaks in a continuous side-view pass.",
            len(steps),
        )
    ]
    for side in SIDES:
        step_times = paired[np.array(endings) == side]
        means[side] = step_times.mean()
        strides = np.diff([e["time_s"] for e in bout if e["side"] == side])
        measures += [
            _measure(
                f"{side}_step_time_s",
                f"{side.title()} step time",
                means[side],
                "s",
                side,
                f"Mean interval from opposite-side to {side}-side estimated contact in matched left and right steps.",
                len(step_times),
            ),
            _measure(
                f"{side}_stride_time_s",
                f"{side.title()} stride time",
                strides.mean(),
                "s",
                side,
                "Mean time between consecutive estimated contacts of the same foot.",
                len(strides),
            ),
        ]
    if paired_count >= 4:
        asymmetry = (
            200 * (means["left"] - means["right"]) / (means["left"] + means["right"])
        )
        measures.append(
            _measure(
                "step_time_asymmetry_pct",
                "Signed step-time asymmetry",
                asymmetry,
                "%",
                None,
                "Left minus right mean step time as a percentage of their mean. Positive means the step ending on the left took longer.",
                paired_count // 2,
            )
        )
    return measures, _visible_events(bout)


def _summary(clip, times, points, counts, joints, pixels, first_frame=0):
    present = np.isfinite(points[..., 2]).any(axis=(1, 2))
    seen = int(present.sum())
    ambiguous = int((counts > 1).sum())
    visible = (counts == 1) & np.isfinite(joints["knee"][:, :, 0]).any(axis=1)
    runs = _continuous(visible, times)
    suggestion = None
    if runs:
        best = max(runs, key=lambda seq: times[seq[-1]] - times[seq[0]])
        if len(best) >= 6 and times[best[-1]] - times[best[0]] >= 0.5:
            suggestion = {
                "first_frame": first_frame + int(best[0]),
                "last_frame": first_frame + int(best[-1]),
            }
    notes = []
    bilateral = False
    if ambiguous:
        notes.append(
            "A second person was detected in this interval. Select a continuous section with one identifiable walker and confirm it, or record another pass."
        )
        measures, events, kinematics = [], [], []
    else:
        measures, kinematics = _joint_summaries(joints, times)
        gait, events = _gait(pixels, times)
        measures.extend(gait)
        for event in events:
            event["frame"] += first_frame
        bilateral = any(row["key"] == "camera_cadence_steps_min" for row in gait)
        if bilateral:
            notes.append(
                "Step estimates use alternating forward heel peaks relative to each hip during the longest visible straight pass. Review the contact frames against the shoes."
            )
        else:
            notes.append(
                "The video did not show four usable alternating contacts in a straight side-view pass. Cadence and step timing are unavailable."
            )
        if events and not bilateral:
            notes.append(
                "Repeated movement of a clearly visible heel supports same-foot stride time. Review the estimated contacts on that side."
            )
        if not measures:
            notes.append(
                "Keep the whole walker and both shoes in a fixed side view for several steps. Check lighting and remove obstructions."
            )
        elif not events:
            notes.append(
                "Visible joint angles are available even when walking timing cannot be estimated."
            )
    return {
        "schema_version": 1,
        "clip_id": clip["id"],
        "provenance": clip.get("provenance", "RECORDED"),
        "source": "camera_pose",
        "model": MODEL_NAME,
        "status": "ready" if bilateral else "partial" if measures else "insufficient",
        "frame_count": len(times),
        "first_frame": first_frame,
        "last_frame": first_frame + len(times) - 1,
        "start_time_s": float(times[0]),
        "end_time_s": float(times[-1]),
        "suggested_interval": suggestion,
        "detected_frames": seen,
        "coverage_pct": round(100 * seen / len(times), 2),
        "ambiguous_frames": ambiguous,
        "duration_s": float(times[-1] - times[0]),
        "knee_coverage_pct": {
            side: round(100 * float(np.isfinite(joints["knee"][:, idx, 0]).mean()), 2)
            for idx, side in enumerate(SIDES)
        },
        "measures": measures,
        "joint_kinematics": kinematics,
        "events": events,
        "notes": notes,
    }


def _track_row(frame, stamp, points, joints, segments, counts):
    sides = {}
    for idx, side in enumerate(SIDES):
        sides[side] = {
            "points": _screen_points(points[frame, idx]),
            "joints": {
                name: dict(
                    zip(
                        ("angle_deg", "velocity_deg_s", "acceleration_deg_s2"),
                        map(_number, data[frame, idx]),
                    )
                )
                for name, data in joints.items()
            },
            "segments": {
                name: dict(
                    zip(
                        ("horizontal_deg", "vertical_deg"),
                        map(_number, data[frame, idx]),
                    )
                )
                for name, data in segments.items()
            },
        }
    return {
        "frame": frame,
        "time_s": float(stamp),
        "person_count": int(counts[frame]),
        "sides": sides,
    }


def analyze_clip(clip_dir: Path, clip: dict) -> dict:
    """Analyze local preview; publish the report only after its indexed tracks are durable."""
    clip_dir = Path(clip_dir)
    times = np.asarray(clip["frame_times_s"], dtype=float)
    if (
        times.ndim != 1
        or len(times) < 2
        or not np.isfinite(times).all()
        or not (np.diff(times) > 0).all()
    ):
        raise ValueError(
            "Camera analysis needs at least two increasing frame timestamps."
        )
    points, counts, width, height = _infer_video(clip_dir / "preview.mp4", times)
    if (width, height) != (clip["width"], clip["height"]):
        raise ValueError("The review clip dimensions differ from its metadata.")
    pixels, segments, joints = _kinematics(points, times, width, height)
    report = _summary(clip, times, points, counts, joints, pixels)
    header = {"schema_version": 1, "clip_id": clip["id"], "frame_count": len(times)}
    with TemporaryDirectory(dir=clip_dir, prefix=".pose-") as work:
        staging = Path(work)
        offsets = []
        with (staging / "pose_tracks.json").open("wb") as stream:
            stream.write(json.dumps(header).encode()[:-1] + b',"frames":[\n')
            for i, stamp in enumerate(times):
                if i:
                    stream.write(b",\n")
                offsets.append(stream.tell())
                row = _track_row(i, stamp, points, joints, segments, counts)
                stream.write(
                    json.dumps(row, separators=(",", ":"), allow_nan=False).encode()
                )
            stream.write(b"\n]}\n")
        # Keep exact landmark precision for a later operator-confirmed interval; no second inference or unbounded JSON load.
        np.savez_compressed(
            staging / "pose_landmarks.npz",
            clip_id=clip["id"],
            points=points,
            counts=counts,
            angles=np.stack([curve[..., 0] for curve in joints.values()], axis=-1),
        )
        (staging / "pose_offsets.json").write_text(
            json.dumps({**header, "offsets": offsets}, separators=(",", ":"))
        )
        (staging / "pose_report.json").write_text(
            json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False) + "\n",
            encoding="utf-8",
        )
        for name in (
            "pose_tracks.json",
            "pose_offsets.json",
            "pose_landmarks.npz",
            "pose_report.json",
        ):
            os.replace(staging / name, clip_dir / name)
    return report


def summarize_interval(
    clip_dir: Path, clip: dict, first_frame: int, last_frame: int
) -> dict:
    """Report on reviewed inclusive bounds while preserving the clip's frame IDs and clock."""
    times = np.asarray(clip["frame_times_s"], dtype=float)
    if (
        type(first_frame) is not int
        or type(last_frame) is not int
        or not 0 <= first_frame < last_frame < len(times)
    ):
        raise ValueError(
            "Choose two different frames within the saved video, with the start first."
        )
    cache = Path(clip_dir) / "pose_landmarks.npz"
    if not cache.is_file():
        raise ValueError(
            "Re-analyze this clip to create the person-count and interval tracks."
        )
    selected = slice(first_frame, last_frame + 1)
    with np.load(cache, allow_pickle=False) as saved:
        counts = saved["counts"]
        if len(counts) != len(times) or saved["clip_id"].item() != clip["id"]:
            raise ValueError(
                "The saved pose tracks do not match this clip. Re-analyze the video."
            )
        counts = counts[selected]
        if np.any(counts > 1):
            raise ValueError(
                "This interval contains a frame with more than one person. Choose a section with the same walker alone."
            )
        points = saved["points"][selected]
        angles = saved["angles"][selected]
    pixels = points[..., :2].astype(float) * [clip["width"], clip["height"]]
    # Refit derivative windows inside the operator's bounds. A selected interval cannot borrow movement on either side.
    joints = {
        joint: _joint_curve(times[selected], angles[..., i])
        for i, joint in enumerate(JOINTS)
    }
    return _summary(clip, times[selected], points, counts, joints, pixels, first_frame)


def read_track_page(clip_dir: Path, start: int, limit: int) -> dict:
    clip_dir = Path(clip_dir)
    header = json.loads((clip_dir / "pose_offsets.json").read_bytes())
    offsets = header.pop("offsets")
    if start < 0 or limit < 1:
        raise ValueError("Choose a nonnegative start frame and a positive page size.")
    rows = []
    if start < len(offsets):
        with (clip_dir / "pose_tracks.json").open("rb") as stream:
            stream.seek(offsets[start])
            for _ in range(min(limit, len(offsets) - start)):
                rows.append(json.loads(stream.readline().rstrip(b",\r\n")))
    return {**header, "start": start, "frames": rows}
