# Host application integration guide

## 1. Clone and prepare

Clone this repository (or install it from your team's GitHub repository), install Node dependencies, then create the module-local Python environment:

```sh
git clone https://github.com/kalariya-nikunj/Vishwakarma-Awards-KneeSense.git
cd Vishwakarma-Awards-KneeSense/Round-3/kneesense-markers
npm install
npm run setup
```

These commands assume the module has been committed to `Round-3/kneesense-markers`. The existing KneeSense web app lives in `Round-3`, so run the app's `npm install` there. If the module is maintained in a separate repo, clone that URL and run the remaining commands from its root.

The setup script creates `.venv` and installs the pinned Python dependencies. It does not install into the system Python. For an offline machine, preinstall the dependencies from `requirements.txt` and point `MARKER_PYTHON` to that interpreter.

## 2. Configure and run alone

Use `.env.example` as a template. Keep `HOST=127.0.0.1` for local use. Start the independent development server with `npm run dev`, or create a production web bundle with `npm run build` and serve it with `npm start`. The independent interface is at `http://127.0.0.1:3100`.

## 3. Add the backend router to an existing Node server

From the cloned package directory, initialize its Python environment once. In the host Express process:

```js
import { createMarkerRouter } from 'kneesense-markers/server';
app.use('/api/marker-analysis', createMarkerRouter());
```

The router resolves models and scripts relative to its installed package, not the host's working directory. It handles raw video streaming itself; do not attach a JSON/body parser to this route. Keep API requests same-origin and preserve the router's loopback guard for a local application. For remote multi-user systems, implement a reviewed authenticated service boundary rather than simply disabling that guard.

## 4. Add the React page

```tsx
import { MarkerAnalysis, type MarkerResult } from 'kneesense-markers';
import 'kneesense-markers/styles.css';

function MarkerTab() {
  function saveToHost(result: MarkerResult) {
    // Pass the typed result into the host application's persistence/action layer.
    console.info(result.sessionId, result.metrics);
  }
  return <MarkerAnalysis apiBase="/api/marker-analysis" onResult={saveToHost} />;
}
```

The returned `frames` carry normalized image-space observations converted to pixel coordinates by `width_px`/`height_px` when exported. Results include event source (`review_labels` or `estimated_events`), side, direction sign, optional pixel-per-metre calibration and gait metrics. Host storage should preserve the original result payload and its event provenance.

## 5. Exchange wearable data (optional)

If the host app supports KneeSense pod capture, implement:

- `GET /api/marker-analysis/pods` → JSON array of available session IDs
- `GET /api/marker-analysis/pods/:id/quality.json`
- `GET /api/marker-analysis/pods/:id/knee_angle.csv`
- `GET /api/marker-analysis/pods/:id/variables.json`
- `GET /api/marker-analysis/pods/:id/KS-SHANK_raw.csv`

These read-only routes feed existing sensor synchronization, insole display and video/wearable comparison. Match session ID, leg and simulated/recorded provenance. If these routes are absent, marker analysis and video gait metrics continue to work; the optional wearable connection simply cannot load.

## 6. Troubleshooting

| Symptom | Check |
| --- | --- |
| `Python could not start` | Run `npm run setup`; verify `MARKER_PYTHON` points to the venv interpreter. |
| Missing model/runtime import | Run `python -m pip install -r requirements.txt` using that same interpreter. |
| Unsupported video or no frames | Re-encode to MP4/H.264 with ordinary timestamps; avoid variable-rate or image-only files. |
| No/unstable landmarks | Use a clear side view, whole lower body in frame, steady camera, good light and less occlusion; inspect and correct points in the review UI. |
| Preview fails | Check temp disk capacity, H.264 playback support in browser, and that the clip has not expired. |
| API returns 403 | Use `localhost`/`127.0.0.1` and same-origin requests; the local security guard is intentional. |
| Wearable panel has no data | Implement the optional pod routes above or use video analysis without wearable matching. |
| UI appears unstyled | Import `kneesense-markers/styles.css` after installing the package build. |

## 7. Data and deployment

Schema examples are in `schemas/`. API wire format is specified in [API.md](API.md). No private walking video is bundled. The server is a local research tool; network deployment requires authentication, controlled storage, per-user isolation, rate/size limits and a security review.
