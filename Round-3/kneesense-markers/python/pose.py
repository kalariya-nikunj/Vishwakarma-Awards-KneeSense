"""HALPE-26 top-down inference for a single, upright walker."""

from pathlib import Path
import cv2
import numpy as np
import onnxruntime as ort

SIDES = ("left", "right")
JOINTS = ("shoulder", "elbow", "wrist", "hip", "knee", "ankle", "heel", "toe")
INDEX = np.array([5, 7, 9, 11, 13, 15, 24, 20])


class Walker:
    def __init__(self):
        options = ort.SessionOptions()
        options.intra_op_num_threads = 3
        self.net = ort.InferenceSession(
            str(Path(__file__).with_name("halpe26.onnx")),
            options,
            providers=["CPUExecutionProvider"],
        )
        self.input = self.net.get_inputs()[0].name

    def detect(self, rgb, box=None):
        h, w = rgb.shape[:2]
        x, y, width, height = box or (0, 0, w, h)
        size = max(width / 192, height / 256) * (1.23 if box else 1.08)
        origin = np.array([x + width / 2, y + height / 2]) - np.array([96, 128]) * size
        transform = np.array([[size, 0, origin[0]], [0, size, origin[1]]])
        crop = cv2.warpAffine(
            rgb, transform, (192, 256), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP
        )
        crop = (crop.astype(np.float32) - [123.675, 116.28, 103.53]) / [
            58.395,
            57.12,
            57.375,
        ]
        tensor = np.ascontiguousarray(crop.transpose(2, 0, 1)[None], dtype=np.float32)
        xsim, ysim = self.net.run(None, {self.input: tensor})
        xy = (
            np.stack([xsim[0].argmax(-1), ysim[0].argmax(-1)], axis=-1) * size / 2
            + origin
        )
        score = np.minimum(xsim[0].max(-1), ysim[0].max(-1))
        result = np.column_stack((xy, score))
        return np.stack([result[INDEX], result[INDEX + 1]])
