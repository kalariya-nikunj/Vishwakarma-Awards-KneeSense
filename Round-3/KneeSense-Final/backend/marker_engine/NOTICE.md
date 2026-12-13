# Camera marker tracker attribution

The operator-seeded tracker is adapted from the KneeSense team's `track` function in `Round-3/VISHWA/kneesense-markers/python/video.py`. It retains the forward/backward Lucas–Kanade optical-flow, bounding, and initial-patch checks. This integration uses a bounded range of frames from the app's local review video and returns suggestions that require operator review. The signed image angle follows `Round-3/VISHWA/kneesense-markers/src/engine/video.ts`.

This integration uses PyAV, NumPy and OpenCV under their respective licenses. The original [KneeSense project](https://github.com/kalariya-nikunj/Vishwakarma-Awards-KneeSense) declares no project license in the source used for this integration. The automatic landmark detector is documented separately. [Bundled model and license](../models/NOTICE.md)
