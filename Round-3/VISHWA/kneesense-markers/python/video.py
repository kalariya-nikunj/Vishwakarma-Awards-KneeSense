"""Decode in presentation order and report original displayed pixel coordinates."""

import json
import sys
from fractions import Fraction
from pathlib import Path

import av
import cv2
import numpy as np


def background_shift(last, gray):
    # Estimate motion from the image borders, excluding the central walker.
    if last is None:
        return None
    mask = np.full(gray.shape, 255, np.uint8)
    width = gray.shape[1]
    mask[:, width // 5 : 4 * width // 5] = 0
    pts = cv2.goodFeaturesToTrack(last, 100, 0.02, 8, mask=mask)
    if pts is None or len(pts) < 10:
        return None
    q, ok, err = cv2.calcOpticalFlowPyrLK(last, gray, pts, None)
    keep = (ok.ravel() == 1) & (err.ravel() < 18)
    if keep.sum() < 8:
        return None
    flow = (q - pts)[keep, 0]
    median = np.median(flow, axis=0)
    if np.median(np.linalg.norm(flow - median, axis=1)) > 3:
        return None
    return float(np.linalg.norm(median) / width)


def draw_pose_overlay(image, estimate, original_width, original_height):
    """Draw the tracked joints onto the rendered review video itself."""
    height, width = image.shape[:2]
    scale_x, scale_y = width / original_width, height / original_height
    colors = ((20, 214, 188), (255, 175, 80))  # teal / orange in RGB
    links = ((0, 1), (1, 2), (0, 3), (3, 4), (4, 5), (5, 6), (5, 7))

    for side, color in enumerate(colors):
        points = estimate[side]
        visible = np.isfinite(points[:, :2]).all(axis=1) & (points[:, 2] >= 0.46)
        xy = [
            (int(round(x * scale_x)), int(round(y * scale_y)))
            for x, y in points[:, :2]
        ]
        for a, b in links:
            if visible[a] and visible[b]:
                cv2.line(image, xy[a], xy[b], color, max(2, width // 260), cv2.LINE_AA)
        for joint, point in enumerate(xy):
            if visible[joint]:
                cv2.circle(image, point, max(3, width // 150), color, -1, cv2.LINE_AA)
                cv2.circle(image, point, max(3, width // 150), (16, 43, 66), 1, cv2.LINE_AA)

        # Hip, knee and ankle form the knee flexion label in the source video.
        if visible[3] and visible[4] and visible[5]:
            hip, knee, ankle = points[3, :2], points[4, :2], points[5, :2]
            upper, lower = hip - knee, ankle - knee
            denom = np.linalg.norm(upper) * np.linalg.norm(lower)
            if denom > 1e-6:
                degrees = np.degrees(np.arccos(np.clip(np.dot(upper, lower) / denom, -1, 1)))
                label = f"{'L' if side == 0 else 'R'} {round(float(degrees))}°"
                origin = (xy[4][0] + max(8, width // 65), xy[4][1] - max(8, height // 55))
                cv2.putText(image, label, origin, cv2.FONT_HERSHEY_SIMPLEX, max(0.45, width / 1200), (16, 43, 66), max(3, width // 240), cv2.LINE_AA)
                cv2.putText(image, label, origin, cv2.FONT_HERSHEY_SIMPLEX, max(0.45, width / 1200), color, max(1, width // 480), cv2.LINE_AA)


def process(folder):
    from pose import Walker
    from stabilize import stabilize

    walker = Walker()
    samples, times, ambiguous, shifts = [], [], [], []
    last = None
    # MediaPipe supplies an optional person box and multi-person warning.  Some
    # managed Windows installations block its native DLL, so the primary ONNX
    # tracker remains fully usable without it.
    mp = pose = None
    try:
        import mediapipe as mp

        vision = mp.tasks.vision
        model = Path(__file__).with_name("pose_landmarker_full.task")
        opts = vision.PoseLandmarkerOptions(
            base_options=mp.tasks.BaseOptions(model_asset_path=str(model)),
            running_mode=vision.RunningMode.VIDEO,
            num_poses=2,
        )
        pose = vision.PoseLandmarker.create_from_options(opts)
    except (ImportError, OSError):
        mp = pose = None
    with av.open(
        str(folder / "input"),
        format=None,
        options={
            "protocol_whitelist": "file",
            "format_whitelist": "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi",
        },
    ) as source, av.open(str(folder / "preview.mp4"), "w") as output:
        if not source.streams.video:
            raise ValueError("No video stream found")
        stream = source.streams.video[0]
        if stream.codec_context.name in ("mjpeg", "png") and not stream.duration:
            raise ValueError("Choose a walking video")
        encoder = output.add_stream("libx264", rate=stream.average_rate or 30)
        encoder.options = {"preset": "veryfast", "crf": "18"}
        encoder.pix_fmt = "yuv420p"
        encoder.codec_context.time_base = Fraction(1, 90000)
        previous_ms = -1
        total = 0
        for index, frame in enumerate(source.decode(stream)):
            if frame.pts is None:
                raise ValueError("Missing frame timestamps")
            if index == 0:
                origin = frame.time
                rotation = round(frame.rotation / 90)
            seconds = frame.time - origin
            stamp = round(seconds * 1000)
            if stamp <= previous_ms:
                raise ValueError("Ambiguous or non-increasing frame times")
            previous_ms = stamp
            image = np.ascontiguousarray(
                np.rot90(frame.to_ndarray(format="rgb24"), rotation)
            )
            h, w = image.shape[:2]
            if index == 0:
                scale = min(1, 1280 / max(w, h))
                encoder.width, encoder.height = 2 * round(w * scale / 2), 2 * round(
                    h * scale / 2
                )
                print(
                    json.dumps(dict(width=w, height=h, expected=stream.frames)),
                    flush=True,
                )
            small = cv2.resize(
                image, (encoder.width, encoder.height), interpolation=cv2.INTER_AREA
            )
            people = []
            if pose is not None:
                result = pose.detect_for_video(
                    mp.Image(image_format=mp.ImageFormat.SRGB, data=small), stamp
                )
                for person in result.pose_landmarks:
                    visible = [
                        (p.x * w, p.y * h)
                        for p in person
                        if min(p.presence, p.visibility) > 0.55
                    ]
                    if len(visible) >= 8:
                        people.append(np.array(visible))
            multiple = len(people) > 1
            box = None
            if len(people) == 1 and w / h > 0.85:
                x, y = people[0].min(0)
                bw, bh = np.ptp(people[0], axis=0)
                if bh > h * 0.16 and bw > 5:
                    box = (x, y, bw, bh)
            estimate = walker.detect(
                small, tuple(v * scale for v in box) if box else None
            )
            estimate[..., 0] *= w / encoder.width
            estimate[..., 1] *= h / encoder.height
            if multiple:
                estimate[:] = np.nan
            samples.append(estimate)
            times.append(seconds)
            ambiguous.append(multiple)
            gray = cv2.resize(
                cv2.cvtColor(small, cv2.COLOR_RGB2GRAY), (320, round(320 * h / w))
            )
            shifts.append(background_shift(last, gray))
            last = gray
            if index % 10 == 0:
                print(json.dumps({"progress": index + 1}), flush=True)
            annotated = small.copy()
            draw_pose_overlay(annotated, estimate, w, h)
            preview = av.VideoFrame.from_ndarray(annotated, format="rgb24")
            preview.pts = round(seconds * 90000)
            preview.time_base = Fraction(1, 90000)
            output.mux(encoder.encode(preview))
            total += 1
        if total < 2:
            raise ValueError("Choose a video with at least two frames")
        output.mux(encoder.encode())
        measured = [v for v in shifts if v is not None]
        motion = (
            "unknown"
            if len(measured) < total * 0.4
            else ("moving" if sum(measured) > max(0.13, times[-1] * 0.04) else "check")
        )
        for index, points in enumerate(stabilize(samples, times, w, h)):
            print(
                json.dumps(
                    dict(
                        frame_index=index,
                        video_time_s=times[index],
                        points=points,
                        ambiguous=ambiguous[index],
                        camera=motion,
                    )
                ),
                flush=True,
            )
    if pose is not None:
        pose.close()


def track(folder, seed):
    # Forward/backward optical flow rejects points that cannot be traced back.
    with av.open(str(folder / "preview.mp4")) as movie:
        for i, frame in enumerate(movie.decode(video=0)):
            if i < seed["index"]:
                continue
            gray = frame.to_ndarray(format="gray")
            h, w = gray.shape
            if i == seed["index"]:
                p = np.array([[seed["x"] * w, seed["y"] * h]], np.float32)
            else:
                q, ok, err = cv2.calcOpticalFlowPyrLK(last, gray, p, None)
                if not ok[0, 0] or err[0, 0] > 24:
                    break
                back, valid, _ = cv2.calcOpticalFlowPyrLK(gray, last, q, None)
                if not valid[0, 0] or np.linalg.norm(back - p) > 1.5:
                    break
                p = q
            x, y = p[0]
            if not (0 <= x < w and 0 <= y < h):
                break
            patch = cv2.getRectSubPix(gray, (17, 17), (float(x), float(y)))
            if i == seed["index"]:
                template = patch
            elif (
                template.std() < 5
                or cv2.matchTemplate(patch, template, cv2.TM_CCOEFF_NORMED)[0, 0] < 0.55
            ):
                break
            print(json.dumps([i, float(x / w), float(y / h)]))
            last = gray


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    if len(sys.argv) > 2:
        track(folder, json.loads(sys.argv[2]))
    else:
        process(folder)
