import unittest
import numpy as np
from stabilize import stabilize


class TrackingTests(unittest.TestCase):
    def setUp(self):
        self.poses = np.zeros((21, 2, 8, 3))
        for side in (0, 1):
            self.poses[:, side, :, 0] = 80 + 100 * side
            self.poses[:, side, :, 1] = [20, 60, 85, 100, 155, 210, 218, 218]
            self.poses[:, side, :, 2] = .8

    def extract(self):
        return list(stabilize(self.poses, np.arange(21)/60, 300, 260))

    def test_occlusion_and_inverted_chain(self):
        self.poses[5, 0, 4, 2] = .1
        self.poses[10, 1, 5, 1] = 45
        frames = self.extract()
        self.assertIsNone(frames[5]["left_knee"])
        self.assertIsNone(frames[10]["right_ankle"])
        self.assertIsNotNone(frames[11]["right_ankle"])

    def test_exchange(self):
        self.poses[9:12] = self.poses[9:12, ::-1].copy()
        for frame in self.extract():
            self.assertAlmostEqual(frame["left_knee"]["x_px"], 80)
            self.assertAlmostEqual(frame["right_ankle"]["x_px"], 180)


if __name__ == "__main__":
    unittest.main()
