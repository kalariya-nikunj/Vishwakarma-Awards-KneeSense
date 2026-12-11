"""Filter upright walking tracks in image coordinates, without filling hidden points."""

import warnings
import numpy as np
from pose import JOINTS, SIDES


def stabilize(samples, times, width, height):
    tracks = np.asarray(samples).copy()
    times = np.asarray(times)
    xy = tracks[..., :2]
    scores = tracks[..., 2]
    # Scores are SimCC peak strengths, not calibrated probabilities.
    missing = scores < [0.52, 0.52, 0.52, 0.47, 0.50, 0.50, 0.46, 0.46]
    missing |= (
        (xy[..., 0] < 1)
        | (xy[..., 0] >= width - 1)
        | (xy[..., 1] < 1)
        | (xy[..., 1] >= height - 1)
    )
    xy[missing] = np.nan
    segments = np.linalg.norm(xy[:, :, 4:6] - xy[:, :, 3:5], axis=-1)
    valid_lengths = segments[np.isfinite(segments)]
    scale = float(np.median(valid_lengths)) if valid_lengths.size else height * 0.2
    # Resolve a transient whole-leg exchange only when the alternative fits both
    # predicted trajectories substantially better. Reset at discontinuities.
    for i in range(len(tracks)):
        for leg in xy[i]:
            hip, knee, ankle, heel, toe = leg[3:]
            if hip[1] >= knee[1] or knee[1] >= ankle[1]:
                leg[3:] = np.nan
                continue
            for j in (3, 4):
                length = np.linalg.norm(leg[j] - leg[j + 1])
                if length < scale * 0.47 or length > scale * 1.65:
                    leg[j : j + 2] = np.nan
            if not np.isfinite(ankle).all():
                leg[6:] = np.nan
            for j, limit in [(6, 0.64), (7, 1.12)]:
                if np.linalg.norm(leg[j] - ankle) > scale * limit:
                    leg[j] = np.nan
            for j in (0, 1):
                if np.linalg.norm(leg[j] - leg[j + 1]) > scale * 1.35:
                    leg[j : j + 2] = np.nan
        if i < 2 or times[i] - times[i - 2] > 0.18:
            continue
        previous = xy[i - 1, :, 3:6]
        prediction = previous + np.nan_to_num(previous - xy[i - 2, :, 3:6]) * 0.65
        current = xy[i, :, 3:6]
        valid = np.isfinite(current[:, :, 0]).all(0) & np.isfinite(
            prediction[:, :, 0]
        ).all(0)
        if valid.sum() >= 2:

            def cost(candidate):
                return np.linalg.norm(
                    candidate[:, valid] - prediction[:, valid], axis=-1
                ).mean()

            same, swap = cost(current), cost(current[::-1])
            if (
                swap + scale * 0.12 < same
                and swap < same * 0.50
                and same > scale * 0.23
            ):
                tracks[i, :, 3:] = tracks[i, ::-1, 3:].copy()
    raw = xy.copy()
    for i, t in enumerate(times):
        lo, hi = np.searchsorted(times, [t - 0.083, t + 0.083])
        window = raw[lo:hi]
        if len(window) < 3:
            continue
        # Robust centre removes isolated jumps, including arm-to-knee excursions.
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            med = np.nanmedian(window, axis=0)
        xy[i][np.linalg.norm(raw[i] - med, axis=-1) > scale * 0.28] = np.nan
    for i in range(1, len(xy)):
        dt = times[i] - times[i - 1]
        delta = np.linalg.norm(xy[i] - xy[i - 1], axis=-1)
        jumps = delta > scale * (0.17 + 10 * dt)
        xy[i][jumps] = np.nan
    # Symmetric local smoothing, independently within contiguous visible runs.
    filtered = xy.copy()
    for i, t in enumerate(times):
        lo, hi = np.searchsorted(times, [t - 0.072, t + 0.072])
        block = xy[lo:hi]
        valid = np.isfinite(block[..., 0])
        k = i - lo
        valid[:k] = np.logical_and.accumulate(valid[:k][::-1], axis=0)[::-1]
        valid[k + 1 :] = np.logical_and.accumulate(valid[k + 1 :], axis=0)
        weight = np.exp(-0.5 * ((times[lo:hi] - t) / 0.029) ** 2)[:, None, None] * valid
        smoothed = np.nansum(block * weight[..., None], axis=0) / np.maximum(
            weight.sum(0)[..., None], 1e-6
        )
        filtered[i][valid[k]] = smoothed[valid[k]]
    for i, coords in enumerate(filtered):
        points = {}
        for s, side in enumerate(SIDES):
            for j, joint in enumerate(JOINTS):
                x, y = coords[s, j]
                points[side + "_" + joint] = (
                    dict(
                        x_px=round(x, 3),
                        y_px=round(y, 3),
                        score=round(float(scores[i, s, j]), 3),
                    )
                    if np.isfinite(x + y)
                    else None
                )
        yield points
