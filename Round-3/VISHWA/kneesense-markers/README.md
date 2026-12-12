# KneeSense Marker Movement Analysis

Standalone React and Python module for video-based marker movement analysis, joint tracking and gait review. The package includes the original KneeSense marker page and measurement engine, the Python video/pose pipeline, both bundled pose models, an HTTP API, JSON schemas, fixtures and examples for host app integration.

This is a research and engineering aid, not a medical diagnosis system. Pose estimates and gait events depend on camera view, lighting, occlusion, clothing and calibration. Review landmarks and gait events before interpreting results. Video analysis is usable by itself; wearable data matching is an optional host integration.

## Requirements

- Node.js 22.13+ and npm
- Python 3.10–3.13 (64-bit recommended)
- Windows, macOS or Linux; CPU inference supported
- A walking video in MP4/H.264 recommended; your own clips are not included

Model assets account for about 65 MiB. The first Python installation downloads its libraries from PyPI.

## Run independently

```sh
git clone https://github.com/kalariya-nikunj/Vishwakarma-Awards-KneeSense.git
cd Vishwakarma-Awards-KneeSense/Round-3/kneesense-markers
npm install
npm run setup
```

For this path to work, add the complete `kneesense-markers` folder from this handoff under `Round-3/` before pushing the repository. If your team chooses a separate repository for the module, clone that repository and `cd` to its root instead.

Copy `.env.example` to `.env` if changing defaults, then run:

```sh
npm run dev
```

Open `http://127.0.0.1:3100`. For a production build, run `npm run build` then `npm start`. The server binds to loopback by default and listens on port 3100. Upload a consented walking clip from the Marker Analysis page.

On Windows PowerShell, the same commands work. If Python is not detected, install Python 3.10–3.13 and rerun `npm run setup`; set `MARKER_PYTHON` to the full path of a Python executable if needed.

## Configuration

`.env.example` lists the safe defaults. `PORT` selects the standalone HTTP port. `HOST` defaults to `127.0.0.1`. `MARKER_PYTHON` overrides the package venv interpreter. `MARKER_MAX_BYTES` (default 536870912) limits each input video. `MARKER_TTL_MINUTES` (default 360) controls temporary preview retention. Temporary input files are deleted after processing; preview files are removed on page cleanup or expiry.

## Integrate into an existing React + Express application

From the KneeSense repository's `Round-3` app folder, install the module from its sibling folder and ensure the host supplies React 19:

```sh
cd Round-3
npm install ./kneesense-markers
```

The module's server uses Python and model assets at its package location. Run `npm run setup` in the cloned module once, then mount its router in the same Node process. Example:

```js
import express from 'express';
import { createMarkerRouter } from 'kneesense-markers/server';
const app = express();
app.use('/api/marker-analysis', createMarkerRouter());
```

Render the React page where your teammate wants the feature, and import its compiled stylesheet:

```tsx
import { MarkerAnalysis } from 'kneesense-markers';
import 'kneesense-markers/styles.css';
<MarkerAnalysis apiBase="/api/marker-analysis" onResult={saveAnalysis} />
```

`saveAnalysis` receives a typed `MarkerResult`; store it through your application's existing persistence interface. The page exports marker JSON, angle CSV and gait/review JSON. Import `MarkerResult` from the package for TypeScript typing. Keep the browser API path same-origin (proxy it if the host frontend and backend have different ports). For existing deployments, see [integration guide](docs/INTEGRATION.md) and [API details](docs/API.md).

## Feature coverage

- Browser video playback with synchronized frame navigation, playback speed and frame seeking
- Automatic two-model pose estimation and temporally stabilized body landmarks
- Per-frame tracked points, confidence/ambiguity handling and manual point correction/tracking
- Projected knee-angle curves, gait event candidates and user-reviewed events
- Cadence, step timing/length when calibrated, cycle ROM, stance/double-support and asymmetry summaries
- Motion traces, speed/acceleration, graphs and CSV/JSON exports
- Optional time-aligned wearable knee-angle and insole comparison when host pod routes exist
- Callback for passing analysis results to host software

## Repository map

`src/pages/` UI, `src/engine/` measurement algorithms, `python/` decoding/pose/stabilization and models, `server/` standalone/API server, `schemas/` interchange schemas and fixtures, `tests/` TypeScript tests, `examples/` embedding samples, `docs/` integration/API notes.

## Checks

```sh
npm test
npm run typecheck
npm run build
npm run smoke
```

`npm test` checks gait/kinematic calculations and verifies the schema/model package files. Python tracking unit tests can be run with `.venv/bin/python -m unittest discover -s python` (Windows: `.venv\Scripts\python.exe -m unittest discover -s python`). A local sample walking video is intentionally not redistributed; use an authorized clip. `schemas/SIMULATED.*` provides expected data-shape examples, not a ground-truth video result.

## Safety, privacy and model notes

The local server refuses non-loopback hosts, requires same-origin browser requests and stores work files in the OS temporary directory. It is designed for local use. Before a network deployment, add authentication, authorization, quotas, private storage, transport security and a deliberate host/origin policy. Do not expose it directly to the internet. Uploaded human video is sensitive personal data; obtain permission and follow your institution's retention rules.

The ONNX pose weights are included in this local handoff, but the matching OpenMMLab checkpoint's redistribution terms remain publicly unresolved. **Do not publish the current ONNX binary to a public GitHub repository until the model rights holder confirms permission.** The original KneeSense repository also has no declared project license, so the project owners should add one before public distribution. Details are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Model binary inclusion does not imply clinical validation.
