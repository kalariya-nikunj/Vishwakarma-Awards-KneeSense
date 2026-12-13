import { useEffect, useRef, useState } from "react";
import "./markers.css";
import { PoseOverlay } from "./PoseOverlay.jsx";
import { AnalysisPanel, AlignmentPlot, usePose, cameraRequest as request } from "./PoseAnalysis.jsx";
import { LiveCamera, ShankCuePicker } from "./WalkCamera.jsx";

const POINTS = {
  hip: "Hip", knee: "Knee", ankle: "Ankle",
  left_heel: "Left heel", left_toe: "Left toe", right_heel: "Right heel", right_toe: "Right toe",
  thigh_pod_proximal: "Thigh pod · proximal", thigh_pod_distal: "Thigh pod · distal",
  shank_pod_proximal: "Shank pod · proximal", shank_pod_distal: "Shank pod · distal",
};
const LINKS = [
  ["hip", "knee"], ["knee", "ankle"], ["left_heel", "left_toe"], ["right_heel", "right_toe"],
  ["thigh_pod_proximal", "thigh_pod_distal"], ["shank_pod_proximal", "shank_pod_distal"],
];
const EMPTY = { facing: null, frames: {}, events: [], cues: [] };
const LIMIT_BYTES = 100 * 1024 * 1024;
const TIME_LABEL = (time) => `${time.toFixed(3)} s`;

function fromVersion(version) {
  if (!version) return EMPTY;
  return {
    facing: version.facing,
    frames: Object.fromEntries(version.frames.map(({ frame, points }) => [frame, points])),
    events: version.events.map(({ frame, leg, kind }) => ({ frame, leg, kind })),
    cues: version.cues.map(({ frame, shank_elapsed_s, label }) => ({ frame, shank_elapsed_s, label })),
  };
}

function frameAt(times, time) {
  let low = 0;
  let high = times.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (times[middle] <= time) low = middle;
    else high = middle - 1;
  }
  return low;
}

function flexion(points, facing, width, height) {
  const { hip, knee, ankle } = points;
  if (!facing || ![hip, knee, ankle].every((point) => point?.reviewed)) return null;
  const vectors = [[hip, knee], [knee, ankle]].map(([a, b]) => [(b.x - a.x) * width, (b.y - a.y) * height]);
  if (vectors.some(([x, y]) => Math.hypot(x, y) < 2)) return null;
  const [upper, lower] = vectors.map(([x, y]) => Math.atan2(y, x) * 180 / Math.PI);
  return (facing === "right" ? 1 : -1) * (((lower - upper + 540) % 360) - 180);
}

function Skeleton({ clip, points, active, onPoint }) {
  const { width, height } = clip;
  const size = Math.max(3, Math.min(width, height) / 130);
  return (
    <svg className="km-overlay" viewBox={`0 0 ${width} ${height}`} aria-hidden="true" onClick={onPoint}>
      {LINKS.map(([first, second]) => {
        const a = points[first], b = points[second];
        return a && b && (
          <line key={first} x1={a.x * width} y1={a.y * height} x2={b.x * width} y2={b.y * height}
            className={a.reviewed && b.reviewed ? "km-confirmed" : "km-suggestion"} strokeWidth={size / 2} />
        );
      })}
      {Object.entries(points).filter(([, point]) => point).map(([name, point]) => (
        <g key={name} className={point.reviewed ? "km-confirmed" : "km-suggestion"}>
          <circle cx={point.x * width} cy={point.y * height} r={(active === name ? 1.55 : 1) * size} />
          <text x={point.x * width + 1.8 * size} y={point.y * height - 1.25 * size}
            fontSize={Math.max(8, 2.6 * size)}>{POINTS[name]}</text>
        </g>
      ))}
    </svg>
  );
}

function EmptyCamera({ title, children }) {
  return <div className="km-empty"><h2>{title}</h2><p>{children}</p></div>;
}

function CameraWorkspace({ session, onSaved, go }) {
  const base = `/api/sessions/${encodeURIComponent(session.id)}/markers`;
  const [catalog, setCatalog] = useState({ clips: [], shank_elapsed_max_s: null });
  const [selected, setSelected] = useState("");
  const [clip, setClip] = useState(null);
  const [versions, setVersions] = useState([]);
  const [versionId, setVersionId] = useState("");
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(EMPTY);
  const [dirty, setDirty] = useState(false);
  const [frame, setFrame] = useState(0);
  const [readyFrame, setReadyFrame] = useState("");
  const [playing, setPlaying] = useState(false);
  const [marker, setMarker] = useState("hip");
  const [pointX, setPointX] = useState("");
  const [pointY, setPointY] = useState("");
  const [eventLeg, setEventLeg] = useState(session.leg || "right");
  const [shankCue, setShankCue] = useState("");
  const [cueLabel, setCueLabel] = useState("");
  const [stream, setStream] = useState(null);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [tab, setTab] = useState("analysis");
  const [showPose, setShowPose] = useState(true);
  const preview = useRef(null);
  const capture = useRef(null);
  const streamRef = useRef(null);
  const timer = useRef(null);
  const alive = useRef(false);
  const file = useRef(null);
  const clipUrl = selected ? `${base}/clip/${selected}` : "";
  const pose = usePose(clipUrl, frame);
  const points = draft.frames[frame] || {};
  const activePoint = points[marker];
  const activeCue = draft.cues.find((cue) => cue.frame === frame);
  const frameKey = `${selected}/${frame}`;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
      if (capture.current?.state !== undefined && capture.current.state !== "inactive") {
        capture.current.onstop = null;
        capture.current.stop();
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    request(base, { signal: controller.signal }).then((data) => {
      setCatalog((current) => ({ ...data, clips: [
        ...current.clips, ...data.clips.filter((item) => !current.clips.some((local) => local.id === item.id)),
      ] }));
      setSelected((current) => current || data.report_clip_id || data.clips[0]?.id || "");
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [base]);

  useEffect(() => {
    setClip(null);
    setSaved(null);
    setDraft(EMPTY);
    setVersionId("");
    setVersions([]);
    setDirty(false);
    setFrame(0);
    setPlaying(false);
    if (!clipUrl) return undefined;
    const controller = new AbortController();
    Promise.all([
      request(clipUrl, { signal: controller.signal }),
      request(`${clipUrl}/annotations`, { signal: controller.signal }),
    ]).then(([metadata, history]) => {
      setClip(metadata);
      setSaved(history.latest);
      setDraft(fromVersion(history.latest));
      setVersionId(history.latest?.version_id || "");
      setVersions(history.version_ids);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [clipUrl]);

  useEffect(() => {
    const video = preview.current;
    if (!video || !playing || !clip || !video.requestVideoFrameCallback) return undefined;
    let callback;
    const update = (_, metadata) => {
      setFrame(frameAt(clip.frame_times_s, metadata.mediaTime + 0.00002));
      callback = video.requestVideoFrameCallback(update);
    };
    callback = video.requestVideoFrameCallback(update);
    return () => video.cancelVideoFrameCallback(callback);
  }, [playing, clip]);

  useEffect(() => {
    setPointX(activePoint && clip ? String((activePoint.x * clip.width).toFixed(1)) : "");
    setPointY(activePoint && clip ? String((activePoint.y * clip.height).toFixed(1)) : "");
  }, [activePoint, clip, marker, frame]);

  useEffect(() => {
    setShankCue(activeCue ? String(activeCue.shank_elapsed_s) : "");
    setCueLabel(activeCue?.label || "");
  }, [activeCue, frame]);


  async function upload(blob) {
    if (!blob.size || blob.size > LIMIT_BYTES) {
      setError("Choose a video between 1 byte and 100 MiB.");
      return;
    }
    setBusy("Preparing local review video…");
    setError("");
    setNotice("");
    try {
      const metadata = await request(`${base}/clip`, {
        method: "POST", headers: { "Content-Type": blob.type || "application/octet-stream" }, body: blob,
      });
      if (!alive.current) return;
      setCatalog((current) => ({ ...current, report_clip_id: metadata.id, clips: [metadata, ...current.clips.filter((item) => item.id !== metadata.id)] }));
      setSelected(metadata.id);
      setTab("analysis");
      setNotice("Video saved. Tracking the walk on this laptop.");
      onSaved?.();
    } catch (failure) {
      if (alive.current) setError(failure.message);
    } finally {
      if (alive.current) setBusy("");
    }
  }

  async function enableCamera() {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setError("Webcam recording needs a supported browser on localhost or HTTPS. You can still add a video file.");
      return;
    }
    setBusy("Opening camera…");
    try {
      const camera = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
      });
      if (!alive.current) {
        camera.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = camera;
      setStream(camera);
    } catch (failure) {
      if (alive.current) setError(`Camera could not open. ${failure.message}`);
    } finally {
      if (alive.current) setBusy("");
    }
  }

  function closeCamera() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setStream(null);
  }

  function record() {
    if (!stream || (dirty && !window.confirm("Discard unsaved annotations to record a new clip?"))) return;
    setError("");
    try {
      const supported = ["video/webm;codecs=vp8", "video/webm", "video/mp4"]
        .find((format) => MediaRecorder.isTypeSupported(format));
      const recorder = new MediaRecorder(stream, supported ? { mimeType: supported } : undefined);
      const chunks = [];
      let bytes = 0;
      let failed = false;
      capture.current = recorder;
      recorder.ondataavailable = ({ data }) => {
        bytes += data.size;
        if (bytes > LIMIT_BYTES && recorder.state !== "inactive") recorder.stop();
        if (data.size && bytes <= LIMIT_BYTES) chunks.push(data);
      };
      recorder.onerror = () => {
        failed = true;
        setError("The browser stopped the camera recording.");
      };
      recorder.onstop = () => {
        clearTimeout(timer.current);
        capture.current = null;
        if (!alive.current) return;
        setRecording(false);
        closeCamera();
        if (failed) return;
        if (bytes > LIMIT_BYTES) {
          setError("The recording exceeded 100 MiB. Try a shorter clip.");
          return;
        }
        void upload(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.start(1000);
      setRecording(true);
      timer.current = setTimeout(() => {
        if (recorder.state !== "inactive") recorder.stop();
      }, 179_000);
    } catch (failure) {
      setError(`Recording could not start. ${failure.message}`);
    }
  }

  function patch(updater) {
    setDraft(updater);
    setDirty(true);
    setNotice("");
  }

  function place(point) {
    patch((current) => ({
      ...current, frames: { ...current.frames, [frame]: { ...current.frames[frame], [marker]: point } },
    }));
  }

  function placePixels(event) {
    event.preventDefault();
    const x = Number(pointX) / clip.width, y = Number(pointY) / clip.height;
    if (pointX === "" || pointY === "" || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= 1 || y >= 1) {
      setError("Enter coordinates inside the review frame.");
      return;
    }
    setError("");
    place({ x, y, source: "manual", reviewed: true });
  }

  function setCurrentFrame(next) {
    if (!clip) return;
    preview.current?.pause();
    setPlaying(false);
    setFrame(Math.max(0, Math.min(next, clip.frame_count - 1)));
  }

  function play() {
    const video = preview.current;
    if (playing) {
      video.pause();
      return;
    }
    video.currentTime = clip.frame_times_s[frame];
    setPlaying(true);
    video.play().catch((failure) => {
      setPlaying(false);
      setError(failure.message);
    });
  }

  async function trackForward() {
    if (!activePoint?.reviewed) return;
    const trackedMarker = marker;
    setBusy("Tracking the selected point…");
    setError("");
    try {
      const result = await request(`${clipUrl}/track`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ frame, marker: trackedMarker, x: activePoint.x, y: activePoint.y }),
      });
      let added = 0;
      const frames = { ...draft.frames };
      for (const { frame: at, ...point } of result.points) {
        const original = frames[at] || {};
        if (Object.hasOwn(original, trackedMarker) && (!original[trackedMarker] || original[trackedMarker].reviewed)) continue;
        frames[at] = { ...original, [trackedMarker]: point };
        added += 1;
      }
      if (added) patch((current) => ({ ...current, frames }));
      setNotice(added ? `Added ${added} suggestions to review.` : "No new suggestions. Check the marker or seed a clearer frame.");
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy("");
    }
  }

  function addEvent(kind) {
    if (draft.events.some((event) => event.frame === frame && event.kind === kind && event.leg === eventLeg)) return;
    patch((current) => ({ ...current, events: [...current.events, { frame, leg: eventLeg, kind }] }));
  }

  function addCue(event) {
    event.preventDefault();
    const seconds = Number(shankCue);
    if (shankCue === "" || !Number.isFinite(seconds) || seconds < 0 || (
      catalog.shank_elapsed_max_s !== null && seconds > catalog.shank_elapsed_max_s
    )) {
      setError("Use a device-clock time inside the matching shank capture.");
      return;
    }
    setError("");
    patch((current) => ({
      ...current,
      cues: [...current.cues.filter((cue) => cue.frame !== frame), { frame, shank_elapsed_s: seconds, label: cueLabel.trim() }],
    }));
  }

  async function save() {
    setBusy("Saving annotation version…");
    setError("");
    try {
      const result = await request(`${clipUrl}/annotations`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...draft, frames: Object.entries(draft.frames).map(([index, values]) => ({ frame: Number(index), points: values })),
        }),
      });
      setSaved(result);
      setVersionId(result.version_id);
      setVersions((current) => [result.version_id, ...current]);
      setDirty(false);
      setNotice("Annotation version saved.");
      onSaved?.(result);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy("");
    }
  }

  async function loadVersion(id) {
    if (dirty && !window.confirm("Discard unsaved edits and open this version?")) return;
    setBusy("Loading annotation version…");
    setError("");
    try {
      const result = await request(`${clipUrl}/annotations/${id}`);
      setDraft(fromVersion(result));
      setSaved(result);
      setVersionId(id);
      setDirty(false);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy("");
    }
  }

  async function refreshTiming() {
    setBusy("Checking shank timing…");
    setError("");
    try {
      const [data, versions] = await Promise.all([request(base), request(`${clipUrl}/annotations`)]);
      setCatalog(data);
      if (versions.latest?.version_id === versionId) setSaved(versions.latest);
      setNotice("Shank timing refreshed.");
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy("");
    }
  }

  async function selectReportClip() {
    try {
      await request(clipUrl + "/select", { method: "POST" });
      setCatalog((s) => ({ ...s, report_clip_id: selected }));
      setNotice("The report now uses this clip and its matching clock and course references.");
      onSaved?.();
    } catch (e) { setError(e.message); }
  }

  const angle = clip ? flexion(points, draft.facing, clip.width, clip.height) : null;
  const editsDisabled = playing || Boolean(busy) || recording;
  const frameEditsDisabled = editsDisabled || readyFrame !== frameKey;
  return (
    <section className="km-workspace" aria-label="Camera markers">
      <header className="km-header">
        <div>
          <p>Session <strong>{session.id}</strong> · {session.leg || "Unspecified"} leg</p>
        </div>
        <div className="km-actions">
          <input ref={file} className="km-file" type="file" accept="video/mp4,video/webm,video/quicktime,video/x-msvideo,.mp4,.mov,.webm,.avi"
            onChange={(event) => {
              const input = event.target, video = input.files[0];
              if (video && (!dirty || window.confirm("Discard unsaved annotations to add a new clip?"))) void upload(video);
              input.value = "";
            }} />
          <button type="button" disabled={Boolean(busy) || recording} onClick={() => file.current.click()}>Add video</button>
          {!stream && (["combined", "camera"].includes(session.capture_mode) && session.state === "draft"
            ? <button type="button" onClick={() => go("capture", { session: session.id })}>Record in Guided capture</button>
            : <button type="button" disabled={Boolean(busy)} onClick={() => void enableCamera()}>Open camera</button>)}
        </div>
      </header>

      <div className="km-feedback" aria-live="polite">
        {error && <p className="km-error" role="alert">{error}</p>}
        {(busy || notice) && <p>{busy || notice}</p>}
      </div>

      {stream && (
        <div className="km-camera km-panel">
          <LiveCamera id={session.id} leg={session.leg} stream={stream} />
          <div className="km-actions">
            {recording
              ? <button type="button" className="km-primary" onClick={() => {
                if (capture.current?.state === "recording") capture.current.stop();
              }}>Stop and add clip</button>
              : <>
                <button type="button" className="km-primary" disabled={Boolean(busy)} onClick={record}>Record</button>
                <button type="button" onClick={closeCamera}>Close camera</button>
              </>}
            <span>{recording ? "Recording without audio" : "Camera preview"}</span>
          </div>
        </div>
      )}

      {catalog.clips.length > 0 && (
        <div className="km-clip-bar">
          <label>Video clip
            <select aria-label="Video clip" value={selected} disabled={Boolean(busy) || recording} onChange={(event) => {
              if (!dirty || window.confirm("Discard unsaved annotations and switch clips?")) setSelected(event.target.value);
            }}>
              {catalog.clips.map((item) => (
                <option key={item.id} value={item.id}>{new Date(item.created_at).toLocaleString()} · {TIME_LABEL(item.last_frame_s)}</option>
              ))}
            </select>
          </label>
          {clip && <span>{clip.frame_count} frames · {clip.width} × {clip.height}</span>}
        </div>
      )}

      {!clip && !selected && !stream && (
        <EmptyCamera title="Add a side-view clip">Record or upload a side view with one walker and both shoes in frame. KneeSense tracks visible joints and prepares the walking report automatically.</EmptyCamera>
      )}

      {clip && (
        <>
          <div className="pa-tabs" aria-label="Video analysis tools">
            {[["analysis", "Automatic tracking"], ["manual", "Review points & steps"], ...(session.capture_mode !== "camera" ? [["sync", "Camera & wearable sync"]] : [])].map(([id, label]) =>
              <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
          </div>
          <div className="km-grid">
            <div className="km-panel km-player">
              <div className={`km-view ${tab === "manual" && !frameEditsDisabled ? "km-placeable" : ""}`} style={{ aspectRatio: `${clip.width} / ${clip.height}` }}>
                <video ref={preview} src={`${clipUrl}/video`} playsInline preload="none" muted
                  className={playing ? "" : "km-hidden"} aria-label="Review video"
                  onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
                  onTimeUpdate={(event) => {
                    if (playing && !event.currentTarget.requestVideoFrameCallback) {
                      setFrame(frameAt(clip.frame_times_s, event.currentTarget.currentTime));
                    }
                  }} />
                {!playing && <img key={frameKey} src={`${clipUrl}/frame/${frame}`} alt={`Review frame ${frame + 1}`} draggable={false}
                  onLoad={() => setReadyFrame(frameKey)} onError={() => setError("This review frame could not load.")} />}
                {showPose && <PoseOverlay sides={pose.row?.sides} width={clip.width} height={clip.height} labelSide={session.leg} />}
                {tab === "manual" && <Skeleton clip={clip} points={points} active={marker} onPoint={frameEditsDisabled ? undefined : (event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
                  if (x >= 0 && x < 1 && y >= 0 && y < 1) place({ x, y, source: "manual", reviewed: true });
                }} />}
              </div>
              <div className="km-timeline">
                <input type="range" min="0" max={clip.frame_count - 1} value={frame} aria-label="Review frame"
                  disabled={Boolean(busy)} onChange={(event) => setCurrentFrame(Number(event.target.value))} />
                <div className="km-actions">
                  <button type="button" onClick={() => setCurrentFrame(frame - 1)} disabled={frame === 0 || Boolean(busy)}>Previous</button>
                  <button type="button" onClick={play} disabled={Boolean(busy)}>{playing ? "Pause" : "Play"}</button>
                  <button type="button" onClick={() => setCurrentFrame(frame + 1)} disabled={frame === clip.frame_count - 1 || Boolean(busy)}>Next</button>
                  <label className="pa-switch"><input type="checkbox" checked={showPose} onChange={(e) => setShowPose(e.target.checked)} /> Show skeleton</label>
                  <span className="km-time">Frame {frame + 1}/{clip.frame_count} · {TIME_LABEL(clip.frame_times_s[frame])}</span>
                </div>
              </div>
            </div>

            {tab === "analysis" && <AnalysisPanel clip={clip} clipUrl={clipUrl} state={pose.state} row={pose.row} retry={pose.retry}
              frame={frame} onFrame={setCurrentFrame} onScope={(v) => { pose.setScope(v); onSaved?.(); }}
              inReport={catalog.report_clip_id === selected} onSelectClip={selectReportClip}
              onReport={() => go("reports", { session: session.id })} onSeek={(s) => setCurrentFrame(frameAt(clip.frame_times_s, s))} />}
            {tab === "manual" && <div className="km-panel km-tools">
              <fieldset disabled={frameEditsDisabled}>
                <legend>Review anatomical landmarks</legend>
                <label>Point <select aria-label="Point" value={marker} onChange={(event) => setMarker(event.target.value)}>
                  {Object.entries(POINTS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select></label>
                <p>Click the paused frame to place or correct this point.</p>
                <form className="km-xy" onSubmit={placePixels}>
                  <label>X (px)<input type="number" step="0.1" min="0" max={clip.width - 0.1} value={pointX} onChange={(event) => setPointX(event.target.value)} /></label>
                  <label>Y (px)<input type="number" step="0.1" min="0" max={clip.height - 0.1} value={pointY} onChange={(event) => setPointY(event.target.value)} /></label>
                  <button type="submit">Place</button>
                </form>
                <div className="km-actions">
                  <button type="button" disabled={!activePoint || activePoint.reviewed} onClick={() => place({ ...activePoint, reviewed: true })}>Verify point</button>
                  <button type="button" onClick={() => place(null)}>Mark hidden</button>
                  <button type="button" disabled={!activePoint?.reviewed || frame >= clip.frame_count - 1} onClick={() => void trackForward()}>Track forward</button>
                </div>
                {Object.entries(points).length > 0 && (
                  <div className="km-point-status" aria-label="Points on this frame">
                    {Object.entries(points).map(([key, point]) => (
                      <button type="button" key={key} onClick={() => setMarker(key)} aria-pressed={marker === key}>
                        {POINTS[key]} · {point ? (point.reviewed ? "Verified" : "Review") : "Hidden"}
                      </button>
                    ))}
                  </div>
                )}
                <label className="km-orientation">Facing in clip
                  <select aria-label="Facing in clip" value={draft.facing || ""} onChange={(event) => patch((current) => ({ ...current, facing: event.target.value || null }))}>
                    <option value="">Unset</option><option value="left">Screen left</option><option value="right">Screen right</option>
                  </select>
                </label>
                {angle !== null && <p className="km-angle">Signed knee flexion <strong>{angle.toFixed(1)}°</strong></p>}
              </fieldset>
            </div>}

            {tab === "manual" && <div className="km-panel km-tools">
              <fieldset disabled={frameEditsDisabled}>
                <legend>Foot events</legend>
                <label>Event leg
                  <select aria-label="Event leg" value={eventLeg} onChange={(event) => setEventLeg(event.target.value)}>
                    <option value="left">Left</option><option value="right">Right</option>
                  </select>
                </label>
                <div className="km-actions">
                  <button type="button" onClick={() => addEvent("heel_strike")}>Add heel strike</button>
                  <button type="button" onClick={() => addEvent("toe_off")}>Add toe-off</button>
                </div>
                <ul className="km-log">
                  {[...draft.events].sort((a, b) => a.frame - b.frame).map((event) => (
                    <li key={`${event.frame}-${event.leg}-${event.kind}`}>
                      <button type="button" onClick={() => setCurrentFrame(event.frame)}>
                        {TIME_LABEL(clip.frame_times_s[event.frame])} · {event.leg} {event.kind === "toe_off" ? "toe-off" : "heel strike"}
                      </button>
                      <button type="button" className="km-quiet" onClick={() => patch((current) => ({
                        ...current, events: current.events.filter((item) => item !== event),
                      }))}>Remove</button>
                    </li>
                  ))}
                </ul>
              </fieldset>
            </div>}

            {tab === "sync" && <div className="km-panel km-tools">
              <fieldset disabled={frameEditsDisabled}>
                <legend>Align the shared taps</legend>
                <p>Select the video frame for a shared physical cue, then enter seconds from the first sample of this session’s shank device clock. Add a third cue to check residual error.</p>
                <p>{catalog.shank_elapsed_max_s === null ? "Shank timing will be checked when a valid capture is available." : `Shank capture: 0–${TIME_LABEL(catalog.shank_elapsed_max_s)}`}</p>
                <div><button type="button" onClick={() => void refreshTiming()}>Refresh shank timing</button></div>
                <ShankCuePicker candidates={catalog.shank_cue_candidates} clip={clip}
                  onFind={(seconds) => setCurrentFrame(frameAt(clip.frame_times_s, seconds))}
                  onSelect={(cue) => { setShankCue(String(cue.shank_elapsed_s)); setCueLabel(cue.label); }} />
                <form className="km-cue-fields" onSubmit={addCue}>
                  <label>Shank elapsed (s)<input type="number" min="0" step="any" value={shankCue} onChange={(event) => setShankCue(event.target.value)} required /></label>
                  <label>Cue label<input type="text" maxLength={80} value={cueLabel} onChange={(event) => setCueLabel(event.target.value)} placeholder="Start tap" /></label>
                  <button type="submit">{activeCue ? "Update cue" : "Add cue"}</button>
                </form>
                <ul className="km-log">
                  {[...draft.cues].sort((a, b) => a.frame - b.frame).map((cue) => (
                    <li key={cue.frame}>
                      <button type="button" onClick={() => setCurrentFrame(cue.frame)}>
                        {cue.label ? `${cue.label} · ` : ""}{TIME_LABEL(clip.frame_times_s[cue.frame])} → {TIME_LABEL(cue.shank_elapsed_s)}
                      </button>
                      <button type="button" className="km-quiet" onClick={() => patch((current) => ({
                        ...current, cues: current.cues.filter((item) => item.frame !== cue.frame),
                      }))}>Remove</button>
                    </li>
                  ))}
                </ul>
                {!dirty && saved?.sync && (
                  <p className="km-sync-status">
                    <strong>{saved.sync.status.replaceAll("_", " ")}</strong>
                    {saved.sync.max_residual_ms != null && ` · ${saved.sync.max_residual_ms.toFixed(1)} ms max residual`}
                    {saved.sync.reason && `. ${saved.sync.reason}`}
                  </p>
                )}
                {!dirty && <AlignmentPlot clipUrl={clipUrl} revision={versionId + pose.state.state + JSON.stringify(pose.state.selection || {})} duration={clip.last_frame_s} />}
              </fieldset>
            </div>}
          </div>

          {(tab !== "analysis" || dirty) && <footer className="km-save">
            {versions.length > 0 && (
              <label>Annotation version
                <select aria-label="Annotation version" value={versionId} disabled={Boolean(busy)} onChange={(event) => void loadVersion(event.target.value)}>
                  {versions.map((id, index) => <option key={id} value={id}>{index === 0 ? "Latest" : `Previous ${index}`} · {id.slice(0, 8)}</option>)}
                </select>
              </label>
            )}
            <div className="km-actions">
              {dirty && <span>Unsaved annotations</span>}
              {saved?.frames.some((row) => Object.keys(row.points).length > 0) && (
                <a className="km-export" href={`${clipUrl}/annotations/${versionId}/schema-export`}>Export saved markers</a>
              )}
              <button type="button" className="km-primary" disabled={editsDisabled || !dirty} onClick={() => void save()}>Save annotation version</button>
            </div>
          </footer>}
        </>
      )}
    </section>
  );
}

export default function Markers({ session, onSaved, go }) {
  if (!session) return <EmptyCamera title="Select a session">Choose a session in the workspace to record, review or annotate its camera clips.</EmptyCamera>;
  if (session.consent_video !== true) {
    return <EmptyCamera title="Video consent is unavailable">Enable video for this session only after consent has been recorded.</EmptyCamera>;
  }
  return <CameraWorkspace key={session.id} session={session} onSaved={onSaved} go={go} />;
}
