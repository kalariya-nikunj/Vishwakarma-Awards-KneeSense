"""Six-axis VQF orientation projected onto a calibrated sensor's sagittal plane.

VQF uses angular velocity in rad/s and accelerometer in m/s²; without a magnetometer
it returns scalar-first quaternions mapping sensor vectors into a gravity-aligned
earth frame. Method API: https://vqf.readthedocs.io/en/stable/ref_cython.html
"""
from importlib.metadata import PackageNotFoundError, version

COMPLEMENTARY = "complementary"
VQF_6D = "vqf_6d"
LABELS = {COMPLEMENTARY: "Signed complementary tilt", VQF_6D: "VQF 6D sagittal tilt"}


def method_version(method):
    if method == COMPLEMENTARY:
        return "1.0"
    if method != VQF_6D:
        raise ValueError(f"Unsupported angle estimator {method!r}.")
    try:
        return version("vqf")
    except PackageNotFoundError as exc:
        raise ValueError("Install the pinned vqf dependency to evaluate the 6D estimator.") from exc


def vqf_tilt(pod, rows, calibration, zero, period):
    try:
        import numpy as np
        from vqf import VQF
    except (ImportError, OSError) as exc:
        raise ValueError("VQF or its NumPy dependency is unavailable.") from exc
    raw = np.asarray(rows, dtype=np.float64)
    acc = np.ascontiguousarray(raw[:, :3] * (9.80665 / calibration.counts_per_g))
    gyro = np.ascontiguousarray(np.deg2rad(raw[:, 3:] / calibration.counts_per_dps))
    s, c, g = (np.eye(3)[i] * sign for i, sign in (calibration.sin_axis, calibration.cos_axis, calibration.gyro_axis))
    # d(body gravity)/dt = -omega × gravity; increasing atan2(g·s, g·c)
    # thus corresponds to positive angular rate about s × c in a right-handed sensor frame.
    if not np.array_equal(np.cross(s, c), g):
        raise ValueError(f"{pod}: signed gyro direction disagrees with the right-handed accelerometer frame. Verify axis signs on the rig.")
    try:
        quats = VQF(period).updateBatch(gyro, acc)["quat6D"]
    except (ArithmeticError, RuntimeError, ValueError) as exc:
        raise ValueError(f"{pod}: VQF could not estimate 6D orientation ({exc}).") from exc
    if quats.shape != (len(raw), 4) or not np.isfinite(quats).all() or not np.allclose(np.linalg.norm(quats, axis=1), 1, atol=1e-6):
        raise ValueError(f"{pod}: VQF returned invalid orientation quaternions.")
    w, x, y, z = quats.T
    # R(q)^T · [0,0,1]; the unobserved earth-frame heading cancels.
    gravity = np.column_stack((2*(x*z-w*y), 2*(w*x+y*z), 1-2*(x*x+y*y)))
    sine = gravity[:, calibration.sin_axis[0]]*calibration.sin_axis[1]
    cosine = gravity[:, calibration.cos_axis[0]]*calibration.cos_axis[1]
    if np.any(np.hypot(sine, cosine) < .2):
        raise ValueError(f"{pod}: VQF sagittal gravity projection is too small for an angle.")
    angle = np.rad2deg(np.unwrap(np.arctan2(sine, cosine)))
    if np.ptp(angle[zero]) > 3:
        raise ValueError(f"{pod}: VQF tilt changes by more than 3° during the quiet zero.")
    return angle.tolist()
