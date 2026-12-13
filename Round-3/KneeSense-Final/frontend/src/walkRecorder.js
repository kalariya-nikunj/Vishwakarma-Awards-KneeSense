import { useSyncExternalStore } from 'react';
import { api, sidPath } from './shared.jsx';

const controllers = new Map();
const limit = 100 * 1024 * 1024;
const requestTime = () => performance.timeOrigin + performance.now();
const protectedStates = ['armed', 'recording', 'saving', 'unsaved'];

// The browser owns the original stream across page changes within the application.
// Stopping the preview component must never stop a recording that is in progress.
export function activeWalkCamera() {
  return [...controllers.values()].find((c) => protectedStates.includes(c.state.phase))?.id || null;
}
window.addEventListener('beforeunload', (event) => {
  if (!activeWalkCamera()) return;
  event.preventDefault();
  event.returnValue = '';
});

class WalkRecorder {
  constructor(id) {
    this.id = id;
    this.state = { phase: 'idle', stream: null, clip: null, error: '', note: '', started: null };
    this.listeners = new Set();
  }
  subscribe = (callback) => {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  };
  snapshot = () => this.state;
  patch(update) {
    this.state = { ...this.state, ...update };
    this.listeners.forEach((listener) => listener());
  }
  async open() {
    if (!['idle', 'saved'].includes(this.state.phase)) return;
    const held = [...controllers.values()].find(
      (other) =>
        other !== this && ['ready', 'opening', 'armed', 'recording'].includes(other.state.phase),
    );
    if (held) {
      this.patch({ error: 'The camera is already open in session ' + held.id + '.' });
      return;
    }
    this.patch({ phase: 'opening', error: '', note: '' });
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw new Error(
          'This browser cannot record a webcam here. Open KneeSense on localhost, or add a video file.',
        );
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
      });
      if (this.state.phase !== 'opening') {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const track = stream.getVideoTracks()[0];
      track.onended = () => {
        const message = 'The camera disconnected. Check the saved video duration.';
        if (this.state.phase === 'recording') this.stop(message);
        else {
          this.releaseArm(message);
          this.closePreview();
          this.patch({ error: message });
        }
      };
      this.patch({ phase: 'ready', stream });
    } catch (err) {
      if (this.state.phase === 'opening')
        this.patch({ phase: 'idle', error: 'Camera could not open. ' + err.message });
    }
  }
  closePreview() {
    if (!['opening', 'ready'].includes(this.state.phase)) return;
    this.state.stream?.getTracks().forEach((track) => track.stop());
    this.patch({ phase: this.state.clip ? 'saved' : 'idle', stream: null });
  }
  arm() {
    if (this.state.phase !== 'ready' || !this.state.stream)
      throw new Error('Open the camera and check its position before starting the combined walk.');
    this.patch({ phase: 'armed', note: 'Camera ready. Connecting both wearable pods…' });
  }
  releaseArm(note) {
    if (this.state.phase === 'armed') this.patch({ phase: 'ready', note });
  }
  start(session) {
    if (!['ready', 'armed'].includes(this.state.phase) || !this.state.stream)
      throw new Error('Open the camera and check the side view first.');
    const format = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((candidate) =>
      MediaRecorder.isTypeSupported(candidate),
    );
    const recorder = new MediaRecorder(this.state.stream, {
      ...(format ? { mimeType: format } : {}),
      videoBitsPerSecond: 2_500_000,
    });
    const chunks = [];
    let truncated = false,
      size = 0;
    this.stopMs = null;
    this.startMs = requestTime();
    this.uploadId = crypto.randomUUID();
    this.blob = null;
    this.recorder = recorder;
    recorder.ondataavailable = ({ data }) => {
      if (!data.size || truncated) return;
      if (size + data.size <= limit) {
        chunks.push(data);
        size += data.size;
      } else {
        truncated = true;
        this.stop('Video storage limit reached. The earlier camera frames were retained.');
      }
    };
    recorder.onerror = () =>
      this.stop('Camera recording was interrupted. Check which frames were saved.');
    recorder.onstop = () => {
      clearTimeout(this.timer);
      clearTimeout(this.wearablePoll);
      this.stopMs ??= requestTime();
      this.recorder = null;
      this.state.stream?.getTracks().forEach((track) => track.stop());
      this.patch({ stream: null });
      if (!size) {
        this.patch({
          phase: 'idle',
          error: 'The camera returned no video frames. Record again or add a file.',
        });
        return;
      }
      this.blob = new Blob(chunks, { type: recorder.mimeType });
      void this.save();
    };
    recorder.start(500);
    this.patch({ phase: 'recording', note: '', error: '', clip: null, started: performance.now() });
    const seconds = session.capture_mode === 'camera' ? Math.min(178, session.duration_s || 60) : 178;
    this.timer = setTimeout(() => this.stop('The camera reached its timed finish.'), seconds * 1000);
  }
  watchWearables(session) {
    const active = () => ['armed', 'recording'].includes(this.state.phase);
    const poll = async () => {
      if (!active()) return;
      try {
        const status = await api(sidPath(this.id, 'live'));
        if (!active()) return;
        if (this.state.phase === 'armed' && (status.camera_waiting || status.state === 'recording')) {
          try {
            this.start(session);
          } catch (err) {
            this.releaseArm(
              'Camera could not start. The receiver continues with the wearable recording.',
            );
            this.patch({ error: err.message });
            return;
          }
        }
        if (this.state.phase === 'recording' && status.camera_waiting)
          await api(sidPath(this.id, 'camera-ready'), 'POST', {});
        if (status.camera_handshake === 'camera_timeout_wearables_started')
          this.patch({
            note: 'The pods began at the camera timeout. Use visible physical contacts to verify which portions overlap.',
          });
        if (['complete', 'stopped'].includes(status.state)) {
          if (this.state.phase === 'armed')
            this.releaseArm(
              'Wearable capture ended before the camera started. You can attach a clip from this walk.',
            );
          else this.stop('Wearable capture finished. Saving the camera clip with this walk.');
          return;
        }
        if (status.state === 'failed') {
          if (this.state.phase === 'armed')
            this.releaseArm('The pods could not start. You can still record the camera walk.');
          else
            this.patch({
              note: 'Wearable capture ended early. The camera is still recording. Finish the walk, then save the video.',
            });
          return;
        }
      } catch {
        if (active())
          this.patch({
            note:
              this.state.phase === 'armed'
                ? 'Waiting for the receiver to confirm that both pods are ready.'
                : 'Camera capture continues while the app checks the receiver.',
          });
      }
      if (active()) this.wearablePoll = setTimeout(poll, this.state.phase === 'armed' ? 250 : 1000);
    };
    void poll();
  }
  stop(note = '') {
    if (note) this.patch({ note });
    if (this.recorder?.state === 'recording') {
      this.stopMs = requestTime();
      this.recorder.stop();
    }
  }
  attach(file) {
    if (!file || !['idle', 'ready', 'saved'].includes(this.state.phase)) return;
    if (!file.size || file.size > limit) {
      this.patch({ error: 'Choose a video no larger than 100 MiB with at least two frames.' });
      return;
    }
    this.closePreview();
    this.startMs = this.stopMs = null;
    this.uploadId = crypto.randomUUID();
    this.blob = file;
    this.patch({ note: '', error: '', clip: null });
    void this.save();
  }
  async save() {
    if (!this.blob || this.state.phase === 'saving') return;
    this.patch({ phase: 'saving', error: '' });
    try {
      const headers = {
        'Content-Type': this.blob.type || 'application/octet-stream',
        'X-KneeSense-Upload-Id': this.uploadId,
      };
      if (this.startMs && this.stopMs) {
        headers['X-KneeSense-Camera-Start-Ms'] = String(this.startMs);
        headers['X-KneeSense-Camera-Stop-Ms'] = String(this.stopMs);
      }
      const response = await fetch(sidPath(this.id, 'markers/clip'), {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: this.blob,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.id)
        throw new Error(
          typeof result?.detail === 'string' ? result.detail : 'The laptop could not save this clip.',
        );
      this.blob = null;
      this.patch({ phase: 'saved', clip: result.id, error: '' });
    } catch (err) {
      this.patch({
        phase: 'unsaved',
        error: err.message + ' The video is held in this tab. Retry or download a copy.',
      });
    }
  }
  download() {
    if (!this.blob) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(this.blob);
    link.download = this.blob.name || this.id + (this.blob.type.includes('mp4') ? '.mp4' : '.webm');
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  discard() {
    if (this.state.phase !== 'unsaved') return;
    this.blob = null;
    this.patch({ phase: 'idle', note: '', error: '' });
  }
}

export function useWalkRecorder(id) {
  if (!controllers.has(id)) controllers.set(id, new WalkRecorder(id));
  const recorder = controllers.get(id);
  return [recorder, useSyncExternalStore(recorder.subscribe, recorder.snapshot)];
}
