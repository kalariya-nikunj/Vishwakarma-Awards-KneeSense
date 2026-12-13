import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Camera, Download, FileText, Play, Square, Upload } from 'lucide-react';
import { Action, Problem, Section, sidPath } from './shared.jsx';
import { PoseOverlay } from './PoseOverlay.jsx';
import './walk-camera.css';

export function LiveCamera({ id, stream, leg }) {
  const video = useRef(null),
    matchedFrame = useRef(null);
  const [pose, setPose] = useState(null);
  const [status, setStatus] = useState('Opening the live preview…');
  useEffect(() => {
    let disposed = false,
      timer;
    const controller = new AbortController();
    const player = video.current;
    player.srcObject = stream;
    const frame = document.createElement('canvas');
    const context = frame.getContext('2d', { alpha: false });
    const detect = async () => {
      let interval = 300;
      try {
        if (document.hidden || player.readyState < 2 || !player.videoWidth) return;
        const scale = Math.min(640 / player.videoWidth, 480 / player.videoHeight, 1);
        frame.width = Math.max(1, Math.round(player.videoWidth * scale));
        frame.height = Math.max(1, Math.round(player.videoHeight * scale));
        context.drawImage(player, 0, 0, frame.width, frame.height);
        const blob = await new Promise((resolve) => frame.toBlob(resolve, 'image/jpeg', 0.77));
        if (!blob || disposed) return;
        const response = await fetch(sidPath(id, 'markers/live-pose'), {
          method: 'POST',
          credentials: 'same-origin',
          signal: controller.signal,
          headers: { 'Content-Type': 'image/jpeg' },
          body: blob,
        });
        if (!response.ok)
          throw new Error('Live landmarks are unavailable. The original video still records.');
        const info = await response.json();
        if (disposed) return;
        const visible = Object.values(info.sides || {}).some((side) =>
          Object.values(side?.points || side || {}).some(
            (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y),
          ),
        );
        if (visible) {
          // Paint the exact input to the model under its overlay. Webcam frames can
          // advance substantially while inference is in progress on a slow laptop.
          const canvas = matchedFrame.current;
          canvas.width = frame.width;
          canvas.height = frame.height;
          canvas.getContext('2d').drawImage(frame, 0, 0);
          setPose({ sides: info.sides, width: frame.width, height: frame.height });
          setStatus('Tracking visible joints · sampled preview');
        } else {
          setPose(null);
          setStatus(
            info.status === 'busy'
              ? 'Tracker is busy. Preview will retry.'
              : 'Waiting for a clear full-body side view.',
          );
        }
      } catch (err) {
        if (!disposed) {
          setPose(null);
          setStatus(err.message || 'Live landmarks are unavailable.');
          interval = 2000;
        }
      } finally {
        if (!disposed) timer = setTimeout(detect, interval);
      }
    };
    void detect();
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller.abort();
      player.srcObject = null;
    };
  }, [id, stream]);
  return (
    <div className="walk-preview">
      <div className="walk-preview-image">
        <video autoPlay muted playsInline ref={video} aria-label="Side-view camera preview" />
        <canvas ref={matchedFrame} hidden={!pose} aria-hidden="true" />
        {pose && (
          <PoseOverlay sides={pose.sides} width={pose.width} height={pose.height} labelSide={leg} />
        )}
      </div>
      <span className="muted" role="status">
        {status}
      </span>
    </div>
  );
}

function RecordTimer({ started }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const update = () => setSeconds(Math.max(0, Math.floor((performance.now() - started) / 1000)));
    update();
    const interval = setInterval(update, 500);
    return () => clearInterval(interval);
  }, [started]);
  return (
    <span className="walk-time">
      <i /> Video recording · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

export function WalkCamera({
  session,
  mode,
  recorder,
  camera,
  external,
  setExternal,
  state,
  go,
  onSaved,
}) {
  const file = useRef(null);
  const last = useRef(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [savedClips, setSavedClips] = useState(false);
  const recording = camera.phase === 'recording';
  const saving = camera.phase === 'saving';
  const unsaved = camera.phase === 'unsaved';
  const ready = camera.phase === 'ready';
  const armed = camera.phase === 'armed';
  const combined = mode === 'combined';
  const creating = state === 'draft' || state === 'idle';
  useEffect(() => () => recorder.closePreview(), [recorder]);
  useEffect(() => {
    if (!camera.clip || last.current === camera.clip) return;
    last.current = camera.clip;
    setSavedClips(true);
    void onSaved();
  }, [camera.clip, onSaved]);
  useEffect(() => {
    if (creating) return;
    const controller = new AbortController();
    fetch(sidPath(session.id, 'markers'), { signal: controller.signal, credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.clips?.length && !controller.signal.aborted) setSavedClips(true);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [creating, session.id]);
  const hasClip = Boolean(camera.clip || savedClips);
  const canAttach = !armed && !recording && !saving && !unsaved && camera.phase !== 'opening';
  return (
    <Section
      title={combined ? 'Camera for this walk' : 'Record a camera walk'}
      subtitle="Place one fixed camera side-on. Keep the whole body and both shoes in the frame."
      icon={Camera}
    >
      <div className="form-body walk-camera-controls">
        {!hasClip && combined && creating && canAttach && (
          <div className="segmented" role="group" aria-label="Video source">
            <button type="button" aria-pressed={!external} onClick={() => setExternal(false)}>
              Laptop camera
            </button>
            <button
              type="button"
              aria-pressed={external}
              onClick={() => {
                recorder.closePreview();
                setExternal(true);
              }}
            >
              Separate camera
            </button>
          </div>
        )}
        {combined && !hasClip && (
          <p className="protocol-note">
            Film the three visible sync contacts before the walk and the three at the end. After
            recording, match the contact frames to the shank impacts in Camera markers.
          </p>
        )}
        {combined && external && creating && !hasClip && (
          <p className="protocol-note">
            Start the separate camera first. Start the pods below, then attach the video from that same
            walk.
          </p>
        )}
        {camera.stream && <LiveCamera id={session.id} stream={camera.stream} leg={session.leg} />}
        {recording && <RecordTimer started={camera.started} />}
        {(camera.note || saving || (ready && combined)) && (
          <p className="usage-note" role="status">
            {saving
              ? 'Saving the clip and starting local gait analysis…'
              : camera.note || 'Camera ready. Start the camera and pods together below.'}
          </p>
        )}
        <Problem message={camera.error} />
        <div className="actions">
          {!external && !hasClip && ['idle', 'opening'].includes(camera.phase) && (
            <Action busy={camera.phase === 'opening'} onClick={() => recorder.open()}>
              <Camera size={16} /> Open camera
            </Action>
          )}
          {armed && (
            <Action
              onClick={() => {
                recorder.releaseArm('Camera wait cancelled. The pods can complete their recording.');
                recorder.closePreview();
              }}
            >
              Cancel camera wait
            </Action>
          )}
          {ready && (!combined || state === 'failed' || (creating && camera.note)) && (
            <Action
              tier="primary"
              onClick={() => {
                try {
                  recorder.start({ ...session, capture_mode: 'camera' });
                } catch (err) {
                  recorder.patch({ error: err.message });
                }
              }}
            >
              <Play size={16} /> Start camera walk
            </Action>
          )}
          {ready && <Action onClick={() => recorder.closePreview()}>Close preview</Action>}
          {recording && (
            <Action tier={combined ? 'secondary' : 'primary'} onClick={() => recorder.stop()}>
              <Square size={14} /> Finish video and analyze
            </Action>
          )}
          {!hasClip && canAttach && (!combined || !creating || external) && (
            <Action onClick={() => file.current?.click()}>
              <Upload size={15} /> Add a video file
            </Action>
          )}
          {unsaved && (
            <>
              <Action tier="primary" onClick={() => recorder.save()}>
                Retry saving video
              </Action>
              <Action onClick={() => recorder.download()}>
                <Download size={15} /> Download video
              </Action>
              <Action onClick={() => setConfirmDiscard(true)}>Discard clip</Action>
            </>
          )}
        </div>
        <input
          type="file"
          ref={file}
          className="walk-file"
          aria-label="Attach walking video"
          accept="video/mp4,video/webm,video/quicktime,video/x-msvideo,.mp4,.mov,.webm,.avi"
          onChange={(event) => {
            recorder.attach(event.target.files[0]);
            event.target.value = '';
          }}
        />
        {confirmDiscard && unsaved && (
          <div className="notice">
            <span>Discard the video still held in this tab?</span>
            <Action
              tier="danger"
              onClick={() => {
                recorder.discard();
                setConfirmDiscard(false);
              }}
            >
              Discard
            </Action>
            <Action onClick={() => setConfirmDiscard(false)}>Keep video</Action>
          </div>
        )}
        {hasClip && !saving && !unsaved && (
          <div className="walk-report-actions">
            <div>
              <strong>Video saved to this walk</strong>
              <p>Open the report for analysis progress and measurements.</p>
            </div>
            <div className="actions">
              <Action tier="primary" onClick={() => go('reports', { session: session.id })}>
                <FileText size={16} /> View walking report
              </Action>
              <Action onClick={() => go('markers', { session: session.id })}>
                {combined ? 'Review markers and synchronize' : 'Review tracked video'}{' '}
                <ArrowRight size={15} />
              </Action>
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}

export function ShankCuePicker({ candidates, onSelect, clip, onFind }) {
  const [index, setIndex] = useState(0);
  if (!candidates?.length) return null;
  const cue = candidates[index] || candidates[0];
  const estimate = (cue.received_host_ms - clip?.recording_window?.start_request_host_ms) / 1000;
  const within = Number.isFinite(estimate) && estimate >= 0 && estimate <= clip?.last_frame_s;
  return (
    <div className="walk-cue-picker">
      <label>
        Detected shank impact
        <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
          {candidates.map((c, i) => (
            <option key={i} value={i}>
              {c.label} · {c.shank_elapsed_s.toFixed(3)} s
            </option>
          ))}
        </select>
      </label>
      <div className="km-actions">
        {within && onFind && (
          <button type="button" onClick={() => onFind(estimate)}>
            Find near {estimate.toFixed(2)} s in video
          </button>
        )}
        <button type="button" onClick={() => onSelect(cue)}>
          Use this impact
        </button>
      </div>
      <p>Step to the frame showing the same contact. Use its shank time and add the pair.</p>
    </div>
  );
}
