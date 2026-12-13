"""Operator-seeded tracking adapted from VISHWA/kneesense-markers/python/video.py."""

import av
import cv2
import numpy as np


def track(folder, seed, frame_times, last_index):
    """Yield normalized coordinates up to the first lost point."""
    with av.open(str(folder / "preview.mp4")) as movie:
        stream = movie.streams.video[0]
        start = seed["index"]
        start_time = frame_times[start]
        movie.seek(round(start_time / stream.time_base), stream=stream)
        index = start
        for frame in movie.decode(stream):
            if frame.time < start_time - 0.00002:
                continue
            if index > last_index or abs(frame.time - frame_times[index]) > 0.00002:
                break
            gray = frame.to_ndarray(format="gray")
            height, width = gray.shape
            if index == start:
                point = np.array([[seed["x"] * width, seed["y"] * height]], np.float32)
            else:
                # Teammate's forward/backward Lucas–Kanade, error and patch checks.
                candidate, ok, err = cv2.calcOpticalFlowPyrLK(previous, gray, point, None)
                if candidate is None or ok is None or err is None or not ok[0, 0] or err[0, 0] > 24:
                    break
                back, valid, _ = cv2.calcOpticalFlowPyrLK(gray, previous, candidate, None)
                if back is None or valid is None or not valid[0, 0] or np.linalg.norm(back - point) > 1.5:
                    break
                point = candidate
            x, y = point[0]
            if not (0 <= x < width and 0 <= y < height):
                break
            patch = cv2.getRectSubPix(gray, (17, 17), (float(x), float(y)))
            if index == start:
                template = patch
            elif template.std() < 5 or cv2.matchTemplate(patch, template, cv2.TM_CCOEFF_NORMED)[0, 0] < 0.55:
                break
            yield index, float(x / width), float(y / height)
            index += 1
            previous = gray
