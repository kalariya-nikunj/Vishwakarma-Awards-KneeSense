# HTTP API

Mount `createMarkerRouter()` under any path. The standalone server uses `/api/markers`. All endpoints are loopback-only by default; the router checks both remote address and Host and rejects cross-origin browser requests. Configure authentication and an explicit trusted deployment policy before exposing a service beyond localhost.

## `POST /video`

Request body: raw video bytes (`Content-Type: application/octet-stream`, `Content-Length` required). Default maximum size is 512 MiB (`MARKER_MAX_BYTES`). Supported formats depend on the bundled PyAV/FFmpeg codecs; MP4/H.264 is the most interoperable. Response: `application/x-ndjson` stream. Initial metadata includes `{width,height,expected}`; subsequent records are per-frame `{frame_index,video_time_s,points,ambiguous,camera}`; a final `{id}` identifies the preview. Stream records are newline delimited JSON. A processing error is returned as a final `{error}` record if headers have already started.

## `GET /video/:id`

Returns the annotated/normalized MP4 preview for a live analysis ID. It is temporary and expires after `MARKER_TTL_MINUTES` (default 360).

## `DELETE /video/:id`

Deletes the temporary video and preview; returns 204.

## `POST /video/:id/track`

JSON body `{ "index": 24, "x": 0.42, "y": 0.68 }`, where x/y are normalized preview coordinates. Returns NDJSON `[frameIndex,x,y]` records from forward/backward optical flow and template validation. A tracking sequence ends when confidence checks fail.

## Frontend exports

`MarkerAnalysis` is the React page. Props: `active` pauses video when false; `apiBase` sets the mounted API prefix; `initialSessionId` seeds export/session metadata; `onResult` receives the current frames, events, gait metrics, side, direction, scale and provenance when the user presses **Send analysis to host**. The `engine` export exposes pure marker, gait, angle, motion, derivative, and reference-comparison functions. `schemas/` contains interchange JSON schemas and simulated fixture examples.

Wearable comparison is optional. The page attempts `GET {apiBase}/pods` to list host pass IDs and then reads `quality.json`, `knee_angle.csv`, `variables.json`, and `KS-SHANK_raw.csv` from `{apiBase}/pods/{sessionId}/`. If the host does not implement that optional API, video marker analysis, gait estimates and exports still work.
