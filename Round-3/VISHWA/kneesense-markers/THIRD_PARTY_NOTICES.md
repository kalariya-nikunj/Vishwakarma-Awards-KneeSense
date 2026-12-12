# Third-party notices

This package includes two binary pose model assets and uses upstream libraries. Keep this notice with the assets and review the linked upstream terms before redistribution or commercial/clinical use.

- `python/halpe26.onnx`: HALPE-26 top-down pose model weights sourced from the KneeSense project. Its SHA-256 is `26f3a19e61304a600dfb82d1001d41d24343b89fc70a33ffc84657e0b0bf2ecf`. This matches an OpenMMLab RTMPose-M Body7/Halpe26 checkpoint for which redistribution and dataset-derived terms are still being publicly queried; the MMPose code license alone does not settle the weight license. Do not publish or redistribute this binary until the model rights holder confirms the applicable terms. See [OpenMMLab license clarification issue](https://github.com/open-mmlab/mmpose/issues/3275).
- `python/pose_landmarker_full.task`: MediaPipe Pose Landmarker model task asset. See [MediaPipe repository](https://github.com/google-ai-edge/mediapipe) and [Google AI Edge MediaPipe](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker). The file SHA-256 is recorded by the package check script.
- JavaScript/Python dependencies are pinned in `package.json` and `requirements.txt`; each dependency retains its own license.

The original project repository is [Vishwakarma-Awards-KneeSense](https://github.com/kalariya-nikunj/Vishwakarma-Awards-KneeSense), which currently does not declare a project license. No license has been added to this module; the project owners should choose and add one before public GitHub distribution. This package does not change or claim ownership of upstream model terms.
