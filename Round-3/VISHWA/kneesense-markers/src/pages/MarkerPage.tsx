import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Upload, Play, Pause, ChevronLeft, ChevronRight, Video, Download } from 'lucide-react';
import {
  angle,
  bilateralRows,
  candidates,
  direction,
  download,
  gait,
  joints,
  markerFile,
  mean,
  podKeys,
  shoeKeys,
  sides,
  type Frame,
  type Side,
  type EventLabel,
} from '../engine/video.js';
import { MotionPanel } from './MotionPanel.js';
import { jointAngle, type Joint } from '../engine/motion.js';


const colors = { right: '#14d6bc', left: '#ffaf50' };
const fmt = (n: number | null | undefined, unit = '', digits = 1) =>
  n == null || !Number.isFinite(n) ? '—' : n.toFixed(digits) + unit;

const keys = [
  ...sides.flatMap((s) => [...joints, 'shoulder', 'elbow', 'wrist'].map((j) => s + '_' + j)),
  ...shoeKeys,
  ...podKeys,
];
type Clip = { id: string; name: string; width: number; height: number; frames: Frame[] };
type Sensor = {
  id: string;
  leg: Side;
  start: number;
  curve: number[][];
  insole: number[][];
  simulated: boolean;
};
async function stream(response: Response, onLine: (row: any) => void) {
  if (!response.ok) throw Error((await response.json()).error || 'Processing failed');
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  while (true) {
    const { value, done } = await reader.read();
    const lines = (rest + (value || '')).split('\n');
    rest = done ? '' : lines.pop()!;
    for (const line of lines)
      if (line.trim()) {
        const row = JSON.parse(line);
        if (row.error) throw Error(row.error);
        onLine(row);
      }
    if (done) break;
  }
}
function chartPath(values: (number | null)[], frames: Frame[], min: number, max: number) {
  let path = '',
    move = true;
  const end = frames.at(-1)?.video_time_s || 1;
  values.forEach((v, i) => {
    if (v === null) {
      move = true;
      return;
    }
    path +=
      (move ? 'M' : 'L') +
      ((frames[i].video_time_s / end) * 900).toFixed(2) +
      ' ' +
      (140 - (130 * (v - min)) / (max - min)).toFixed(2);
    move = false;
  });
  return path;
}
export type MarkerResult = {
  sessionId: string;
  side: Side;
  simulated: boolean;
  frames: Frame[];
  events: EventLabel[];
  source: 'review_labels' | 'estimated_events';
  metrics: ReturnType<typeof gait>;
  direction: number;
  pixelsPerMetre: number | null;
};
export type MarkerProps = {
  active?: boolean;
  apiBase?: string;
  initialSessionId?: string;
  onResult?: (result: MarkerResult) => void;
};
export function MarkerPage({ active=true, apiBase='/api/markers', initialSessionId, onResult }: MarkerProps) {
  const base=apiBase.replace(/\/+$/, '')+'/';
  const picker = useRef<HTMLInputElement>(null),
    video = useRef<HTMLVideoElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const [side, setSide] = useState<Side>('right'),
    [sign, setSign] = useState(1);
  const [idx, setIdx] = useState(0),
    [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1),
    [edit, setEdit] = useState('');
  const [events, setEvents] = useState<EventLabel[]>([]),
    [reviewed, setReviewed] = useState(false);
  const [scale, setScale] = useState(''),
    [sid, setSid] = useState('');
  const [sessions, setSessions] = useState<string[]>([]);
  const [linked, setLinked] = useState<any>(null);
  const [sensor, setSensor] = useState<Sensor | null>(null);
  const [sync, setSync] = useState(['', '', '', '']);
  const [joint, setJoint] = useState<Joint>('knee');
  const [upper, setUpper] = useState(false);
  const [swapStart, setSwapStart] = useState<number | null>(null);
  const [fixed, setFixed] = useState(false);
  const [trail, setTrail] = useState(0),
    [verified, setVerified] = useState(false);
  const [sim, setSim] = useState(false);
  const frames = clip?.frames || [],
    frame = frames[idx],
    duration = frames.at(-1)?.video_time_s || 1;
  useEffect(() => {
    if (!active) {
      video.current?.pause();
      return;
    }
    // Wearable session listing is an optional host integration. A video-only
    // deployment remains fully usable when the host does not expose /pods.
    fetch(base + 'pods').then(r => r.ok ? r.json() : [])
      .then((value) => setSessions(Array.isArray(value) ? value : []))
      .catch(() => setSessions([]));
  }, [active,base]);
  useEffect(
    () => () => {
      if (clip?.id) void fetch(base + 'video/' + clip.id, { method: 'DELETE' });
    },
    [clip?.id,base],
  );
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (!playing) return;
    let handle = 0;
    const player = video.current!;
    const draw = (time: number) => {
      let l = 0,
        r = frames.length;
      while (l + 1 < r) {
        const m = (l + r) >> 1;
        if (frames[m].video_time_s <= time + 0.0001) l = m;
        else r = m;
      }
      setIdx(l);
    };
    if (player.requestVideoFrameCallback) {
      const tick: VideoFrameRequestCallback = (_, metadata) => {
        draw(metadata.mediaTime);
        handle = player.requestVideoFrameCallback(tick);
      };
      handle = player.requestVideoFrameCallback(tick);
      return () => player.cancelVideoFrameCallback(handle);
    }
    const fallback = () => {
      draw(player.currentTime);
      handle = requestAnimationFrame(fallback);
    };
    fallback();
    return () => cancelAnimationFrame(handle);
  }, [playing, frames]);
  function seek(i: number) {
    const v = video.current;
    if (!v || !frames[i]) return;
    v.pause();
    v.currentTime = frames[i].video_time_s + 0.0001;
    setIdx(i);
  }
  async function upload(file?: File) {
    if (!file || busy) return;
    video.current?.pause();
    setError('');
    setBusy('Reading video…');
    abort.current = new AbortController();
    try {
      const result: Clip = { name: file.name, width: 0, height: 0, id: '', frames: [] };
      let expected = 0;
      await stream(
        await fetch(base + 'video', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
          signal: abort.current.signal,
        }),
        (row) => {
          if (row.progress) {
            setBusy('Analyzing frame ' + row.progress + (expected ? ' of ' + expected : '') + '…');
            return;
          }
          if (row.width) {
            result.width = row.width;
            result.height = row.height;
            expected = row.expected;
          } else if (row.id) result.id = row.id;
          else {
            result.frames.push(row);
            if (result.frames.length % 10 === 1)
              setBusy('Tracking frame ' + result.frames.length + (expected ? ' of ' + expected : '') + '…');
          }
        },
      );
      if (!result.id || !result.frames.length) throw Error('Incomplete video. Retry with a playable MP4.');
      setIdx(0);
      setEvents([]);
      setReviewed(false);
      setEdit('');
      setPlaying(false);
      setSpeed(1);
      setScale('');
      setFixed(false);
      setSwapStart(null);
      setJoint('knee');
      setUpper(false);
      setTrail(0);
      const directions = result.frames
        .flatMap((f) =>
          sides.flatMap((s) => {
            const heel = f.points[s + '_heel'],
              toe = f.points[s + '_toe'];
            return heel && toe ? [toe.x_px - heel.x_px] : [];
          }),
        )
        .sort((a, b) => a - b);
      if (directions.length) setSign(directions[Math.floor(directions.length / 2)] < 0 ? -1 : 1);
      setLinked(null);
      setSensor(null);
      setSync(['', '', '', '']);
      setVerified(false);
      setSid(initialSessionId || file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_') || 'video');
      setClip(result);
    } catch (e: any) {
      if (e.name !== 'AbortError') setError(e.message);
    } finally {
      setBusy('');
    }
  }
  const automatic = useMemo(() => candidates(frames, sign), [frames, sign]);
  const effectiveScale = fixed && frames[0]?.camera !== 'moving' && Number(scale) > 0 ? Number(scale) : 0;
  const metrics = useMemo(
    () => gait(frames, events.length ? events : automatic, side, effectiveScale),
    [frames, events, automatic, side, effectiveScale],
  );
  const curves = useMemo(() => sides.map((s) => frames.map((f) => angle(f, s, sign))), [frames, sign]);
  const series = curves[sides.indexOf(side)];
  const stats = useMemo(() => {
    const valid = series.filter((v): v is number => v !== null);
    const ranges = metrics.cycles.flatMap(({ start, end }) => {
      const segment = series.slice(start, end + 1);
      if (segment.includes(null)) return [];
      const values = segment as number[];
      return [Math.max(...values) - Math.min(...values)];
    });
    return {
      ambiguous: frames.filter((f) => f.ambiguous).length,
      coverage: (100 * valid.length) / frames.length,
      range: mean(ranges),
      n: ranges.length,
    };
  }, [series, metrics, frames]);
  const [v0, s0, v1, s1] = sync.map(Number);
  const matched =
    sensor &&
    sensor.id === sid &&
    sensor.leg === side &&
    sensor.simulated === sim &&
    sync.every((v) => v.trim() !== '' && Number.isFinite(+v) && +v >= 0) &&
    v1 > v0 &&
    s1 > s0 &&
    v1 <= duration &&
    s1 <= (sensor.insole.at(-1)?.[0] ?? 0) + 0.01;
  const wearable = useMemo(
    () =>
      frames.map((f) => {
        if (!matched || !sensor || f.video_time_s < v0 || f.video_time_s > v1) return null;
        const t = s0 + ((f.video_time_s - v0) * (s1 - s0)) / (v1 - v0) - sensor.start;
        return sensor.curve[Math.round(t * 100)]?.[1] ?? null;
      }),
    [matched, sensor, frames, v0, v1, s0, s1],
  );
  const loads = useMemo(
    () =>
      frames.map((f) => {
        if (!matched || !sensor || f.video_time_s < v0 || f.video_time_s > v1) return null;
        const t = s0 + ((f.video_time_s - v0) * (s1 - s0)) / (v1 - v0);
        const rows = sensor.insole;
        let left = 0,
          right = rows.length - 1;
        while (left < right) {
          const mid = (left + right) >> 1;
          if (rows[mid][0] < t) left = mid + 1;
          else right = mid;
        }
        const nearest =
          left > 0 && Math.abs(rows[left - 1][0] - t) < Math.abs(rows[left][0] - t)
            ? rows[left - 1]
            : rows[left];
        return nearest && Math.abs(nearest[0] - t) <= 0.0075 ? nearest.slice(1) : null;
      }),
    [frames, sensor, matched, s0, s1, v0, v1],
  );
  const chart = useMemo(() => {
    let min = 0,
      max = 10;
    for (const line of [...curves, wearable])
      for (const v of line)
        if (v != null) {
          min = Math.min(min, v);
          max = Math.max(max, v);
        }
    min = Math.floor(min / 10) * 10;
    max = Math.ceil(max / 10) * 10;
    return { min, max, paths: [...curves, wearable].map((c) => chartPath(c, frames, min, max)) };
  }, [curves, wearable, frames]);
  function changePoint(x: number | null, y: number | null) {
    if (!edit || !clip) return;
    const copy = frames.slice();
    copy[idx] = {
      ...frame,
      points: { ...frame.points, [edit]: x === null ? null : { x_px: x, y_px: y!, source: 'manual' } },
    };
    setClip({ ...clip, frames: copy });
    setReviewed(true);
  }
  async function follow() {
    const p = frame.points[edit];
    if (!p || !clip) return;
    setBusy('Following ' + edit.replaceAll('_', ' ') + '…');
    setError('');
    video.current?.pause();
    abort.current = new AbortController();
    try {
      const copy = frames.slice();
      let count = 0;
      await stream(
        await fetch(base + 'video/' + clip.id + '/track', {
          method: 'POST',
          signal: abort.current.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ index: idx, x: p.x_px / clip.width, y: p.y_px / clip.height }),
        }),
        ([i, x, y]) => {
          copy[i] = {
            ...copy[i],
            points: {
              ...copy[i].points,
              [edit]: { x_px: x * clip.width, y_px: y * clip.height, source: 'flow' },
            },
          };
          count++;
        },
      );
      setClip({ ...clip, frames: copy });
      setReviewed(true);
      if (idx + count < frames.length) {
        seek(idx + count);
        setError('Tracking lost at frame ' + (idx + count) + '. Review the dot and restart here.');
      }
    } catch (e: any) {
      if (e.name !== 'AbortError') setError(e.message);
    } finally {
      setBusy('');
    }
  }
  async function connect() {
    setLinked(null);
    setSensor(null);
    setError('');
    try {
      const [q, c, r, raw] = await Promise.all(
        ['quality.json', 'knee_angle.csv', 'variables.json', 'KS-SHANK_raw.csv'].map((f) =>
          fetch(base + 'pods/' + encodeURIComponent(sid) + '/' + f),
        ),
      );
      if (!q.ok || !r.ok) throw Error('Analyze this pass in Pod capture first.');
      const quality = await q.json(),
        report = await r.json();
      if (report.leg !== side || report.session_ids[0] !== sid || sim !== (report.provenance === 'SIMULATED'))
        throw Error('Check session ID, side, provenance and sensor quality.');
      setLinked(report);
      if (!raw.ok) throw Error('No shank file for this session.');
      const samples = (await raw.text())
        .trim()
        .split(/\r?\n/)
        .slice(1)
        .map((l) => l.split(',').map(Number));
      if (!samples.length) throw Error('Empty shank capture.');
      const insole = samples.map((row) => [(row[1] - samples[0][1]) / 1e6, ...row.slice(9, 13)]);
      const curve =
        c.ok && quality.knee_angle_usable
          ? (await c.text())
              .trim()
              .split(/\r?\n/)
              .slice(1)
              .map((l) => {
                const a = l.split(',').map(Number);
                return [a[0], a[3]];
              })
          : [];
      setSensor({
        id: sid,
        leg: side,
        curve,
        insole,
        start: quality.sync.aligned_start_since_first_shank_sample_s ?? 0,
        simulated: sim,
      });
    } catch (e: any) {
      setError(e.message);
    }
  }
  function exportData(kind: string) {
    if (!clip) return;
    const provenance = sim ? 'SIMULATED' : 'RECORDED';
    if (kind === 'markers')
      download(sid + '.video-markers.json', {
        schema_version: '1.0',
        provenance,
        session_id: sid,
        video_file: clip.name,
        instrumented_leg: side,
        width_px: clip.width,
        height_px: clip.height,
        method: reviewed ? 'automatic_reviewed' : 'automatic',
        ...(matched
          ? {
              sync_cues: [
                { video_time_s: v0, shank_elapsed_s: s0 },
                { video_time_s: v1, shank_elapsed_s: s1 },
              ],
            }
          : {}),
        frames: markerFile(frames, side),
      });
    if (kind === 'events')
      download(sid + '.video-review.json', {
        session_id: sid,
        provenance,
        side,
        sign,
        verified,
        scale_px_m: effectiveScale || null,
        matched_ranges: comparisons,
        labels: events.map((e) => ({ ...e, time_s: frames[e.i].video_time_s })),
        estimated_events: automatic,
        source: events.length ? 'review_labels' : 'estimated_events',
        metrics,
      });
    if (kind === 'curve')
      download(
        sid + '.video.csv',
        [
          'frame_index,video_time_s,left_projected_deg,right_projected_deg,thigh_pod_deg,shank_pod_deg,shank_elapsed_s,wearable_relative_deg,heel_adc,mt1_adc,mt5_adc,toe_adc',
          ...frames.map(({ points: p, video_time_s: t }, i) =>
            [
              i,
              t,
              curves[0][i],
              curves[1][i],
              direction(p[podKeys[0]], p[podKeys[1]]),
              direction(p[podKeys[2]], p[podKeys[3]]),
              matched && t >= v0 && t <= v1 ? s0 + ((t - v0) * (s1 - s0)) / (v1 - v0) : null,
              wearable[i],
              ...(loads[i] ?? [null, null, null, null]),
            ].join(','),
          ),
        ].join('\n'),
      );
  }
  const p = frame?.points;
  const comparisons = useMemo(
    () =>
      metrics.cycles.flatMap((c) => {
        if (!matched || !events.length) return [];
        const a = series.slice(c.start, c.end + 1),
          b = wearable.slice(c.start, c.end + 1);
        if (a.includes(null) || b.includes(null)) return [];
        const range = (v: number[]) => Math.max(...v) - Math.min(...v);
        return [
          {
            start_frame: c.start,
            end_frame: c.end,
            video_rom_deg: range(a as number[]),
            wearable_rom_deg: range(b as number[]),
          },
        ];
      }),
    [metrics, events, matched, series, wearable],
  );
  const settings = (
    <div className="stack">
      <label>
        Instrumented leg
        <select
          value={side}
          onChange={(e) => {
            setSide(e.target.value as Side);
            setVerified(false);
          }}
        >
          <option value="right">Right leg</option>
          <option value="left">Left leg</option>
        </select>
      </label>
      <label>
        Walking direction
        <select
          value={sign}
          onChange={(e) => {
            setSign(+e.target.value);
            setVerified(false);
          }}
        >
          <option value="1">Left to right →</option>
          <option value="-1">Right to left ←</option>
        </select>
      </label>
      <label className="!flex items-center">
        <input type="checkbox" checked={sim} onChange={(e) => setSim(e.target.checked)} />
        Simulated footage
      </label>
    </div>
  );
  return (
    <div className="ks-marker marker-lab">
      <div className="bar spread">
        <div>
          <h1>Marker Movement Point Analysis</h1>
          <p>Side-view video · Joint trajectories and gait timing</p>
        </div>
        {clip && (
          <button disabled={!!busy} onClick={() => picker.current?.click()}>
            <Upload size={15} />
            Replace video
          </button>
        )}
      </div>
      <input
        ref={picker}
        hidden
        type="file"
        accept="video/*,.mov,.avi,.mkv"
        onChange={(e) => {
          upload(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {error && (
        <div className="warn" role="alert">
          {error}
        </div>
      )}
      {busy && (
        <div className="panel stack" role="status">
          <div className="bar spread">
            {busy}
            <button onClick={() => abort.current?.abort()}>Cancel</button>
          </div>
          <progress />
        </div>
      )}
      {!clip && !busy && (
        <div className="split">
          <div className="panel stack">
            <div
              className="drop"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                upload(e.dataTransfer.files[0]);
              }}
              onClick={() => picker.current?.click()}
            >
              <div className="stack justify-items-center">
                <div className="rounded-full bg-teal-100 p-4 text-teal-800">
                  <Video size={30} />
                </div>
                <h2>Drop a walking video here</h2>
                <p>MP4, MOV, AVI or WebM · up to 2 GB</p>
                <button className="primary">
                  <Upload size={16} />
                  Choose video
                </button>
                <small>Analysis starts automatically on this computer.</small>
              </div>
            </div>
            <p>
              Use footage with permission. The silent review copy expires after six hours. Export your work
              before closing the page.
            </p>
          </div>
          <div className="panel stack">
            <h2>Camera setup</h2>
            {settings}
            <hr className="border-slate-200" />
            <p>
              Use a fixed camera perpendicular to the path. Aim for 60 fps with one walker, both shoes and the
              full body visible.
            </p>
            <p>
              For wearable comparison, include a visible impact near each end. Place two distinct dots on each
              pod.
            </p>
          </div>
        </div>
      )}
      {clip && frame && (
        <>
          {stats.ambiguous > 0 && (
            <div className="warn">
              The detector found competing poses in {stats.ambiguous} frames. Check identity across the gaps.
            </div>
          )}
          <div className="split">
            <div className="panel stack">
              <div className="bar spread">
                <b className="truncate">{clip.name}</b>
                <small>
                  {frames.length} frames · {clip.width} × {clip.height}
                </small>
              </div>
              <div className="stage">
                <video
                  key={clip.id}
                  ref={video}
                  src={base + 'video/' + clip.id}
                  muted
                  playsInline
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onEnded={() => setIdx(frames.length - 1)}
                  onError={() => setError('Preview unavailable. Reload the original video.')}
                />
                {/* The generated review clip contains the normal display overlay;
                    this SVG is revealed only while correcting a point. */}
                <svg
                  viewBox={'0 0 ' + clip.width + ' ' + clip.height}
                  style={{ cursor: edit ? 'crosshair' : 'default', opacity: edit ? 1 : 0 }}
                  onClick={(e) => {
                    if (!edit || playing || busy) return;
                    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(
                      e.currentTarget.getScreenCTM()!.inverse(),
                    );
                    if (pt.x >= 0 && pt.y >= 0 && pt.x < clip.width && pt.y < clip.height)
                      changePoint(pt.x, pt.y);
                  }}
                >
                  {sides.map((s) => {
                    const names = upper
                      ? ['wrist', 'elbow', 'shoulder', 'hip', 'knee', 'ankle', 'heel', 'toe']
                      : ['hip', 'knee', 'ankle', 'heel', 'toe'];
                    const chain = names.map((key) => p[s + '_' + key]);
                    const centre = p[s + '_' + joint],
                      value = jointAngle(frame, s, sign, joint);
                    const r = Math.max(clip.width, clip.height) / 145;
                    return (
                      <g key={s} stroke={colors[s]} fill="none" strokeWidth={r * 0.51}>
                        {trail > 0 && (
                          <path
                            opacity=".65"
                            d={frames.slice(Math.max(0, idx - trail), idx + 1).reduce((d, f) => {
                              const pt = f.points[s + '_' + joint];
                              return (
                                d +
                                (pt ? (d.endsWith(' ') ? 'L' : 'M') + pt.x_px + ',' + pt.y_px + ' ' : '\n')
                              );
                            }, '')}
                          />
                        )}
                        {centre && value !== null && (
                          <text
                            x={Math.max(
                              3 * r,
                              Math.min(clip.width - 12 * r, centre.x_px + (s === 'left' ? 2 : -12) * r),
                            )}
                            y={Math.max(3 * r, centre.y_px + (s === 'left' ? -2 : 3) * r)}
                            fontSize={r * 3.5}
                            fill={colors[s]}
                            stroke="#102b42"
                            paintOrder="stroke"
                            strokeWidth={r * 0.55}
                            fontWeight="bold"
                          >
                            {s[0].toUpperCase()} {Math.round(value)}°
                          </text>
                        )}
                        {chain.map((a, j) => {
                          const b = chain[j + 1];
                          return (
                            a && (
                              <g key={j}>
                                {b && <line x1={a.x_px} y1={a.y_px} x2={b.x_px} y2={b.y_px} />}
                                <circle
                                  cx={a.x_px}
                                  cy={a.y_px}
                                  r={names[j] === joint ? r * 1.28 : r * 0.82}
                                  fill={colors[s]}
                                  stroke="#102b42"
                                  strokeWidth={r * 0.32}
                                />
                              </g>
                            )
                          );
                        })}
                      </g>
                    );
                  })}
                  {podKeys.map((k, i) => {
                    const a = p[k],
                      b = p[podKeys[i + 1]];
                    return (
                      a && (
                        <g key={k} stroke="#fde047" strokeWidth={clip.width / 400}>
                          {i % 2 === 0 && b && <line x1={a.x_px} y1={a.y_px} x2={b.x_px} y2={b.y_px} />}
                          <circle cx={a.x_px} cy={a.y_px} r={clip.width / 165} fill="#fff" />
                        </g>
                      )
                    );
                  })}
                </svg>
              </div>
              <div className="bar">
                <button aria-label="Previous frame" disabled={!idx} onClick={() => seek(idx - 1)}>
                  <ChevronLeft size={15} />
                </button>
                <button
                  className="primary"
                  aria-label={playing ? 'Pause' : 'Play'}
                  onClick={() => (playing ? video.current?.pause() : video.current?.play())}
                >
                  {playing ? <Pause size={15} /> : <Play size={15} />}
                </button>
                <button
                  aria-label="Next frame"
                  disabled={idx === frames.length - 1}
                  onClick={() => seek(idx + 1)}
                >
                  <ChevronRight size={15} />
                </button>
                <input
                  aria-label="Frame"
                  type="range"
                  min={0}
                  max={frames.length - 1}
                  value={idx}
                  onChange={(e) => seek(+e.target.value)}
                />
                <select
                  aria-label="Speed"
                  value={speed}
                  onChange={(e) => {
                    setSpeed(+e.target.value);
                    video.current!.playbackRate = +e.target.value;
                  }}
                >
                  {[0.1, 0.25, 0.5, 1, 1.5].map((v) => (
                    <option key={v} value={v}>
                      {v}×
                    </option>
                  ))}
                </select>
              </div>
              <div className="bar spread mono">
                <span>
                  Frame {idx} · {fmt(frame.video_time_s, ' s', 3)}
                </span>
                <span>
                  Left {fmt(curves[0][idx], '°')} · Right {fmt(curves[1][idx], '°')}
                </span>
              </div>
            </div>
            <div className="panel stack">
              <h2>Review markers</h2>
              {settings}
              <label className="!flex items-center">
                <input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} />
                Known bend shows positive flexion
              </label>
              <label className="!flex items-center">
                <input type="checkbox" checked={upper} onChange={(e) => setUpper(e.target.checked)} />
                Arm landmarks
              </label>
              <label>
                Overlay joint
                <select
                  value={joint}
                  onChange={(e) => {
                    setJoint(e.target.value as Joint);
                    if (['shoulder', 'elbow'].includes(e.target.value)) setUpper(true);
                  }}
                >
                  {['knee', 'ankle', 'hip', 'elbow', 'shoulder'].map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
              </label>
              <label>
                Trail · {trail ? trail + ' frames' : 'Off'}
                <input
                  type="range"
                  min={0}
                  max={45}
                  value={trail}
                  onChange={(e) => setTrail(+e.target.value)}
                />
              </label>
              <div className="bar">
                {sides.map((s) => {
                  const pt = p[s + '_' + joint];
                  return (
                    <small key={s}>
                      {s} · {pt?.source || (pt?.score != null ? 'score ' + pt.score.toFixed(2) : 'hidden')}
                    </small>
                  );
                })}
              </div>
              <small>Model scores indicate detection strength, not angle accuracy.</small>

              <label>
                Correct a point
                <select
                  value={edit}
                  onChange={(e) => {
                    video.current?.pause();
                    setEdit(e.target.value);
                    if (/shoulder|elbow|wrist/.test(e.target.value)) setUpper(true);
                  }}
                >
                  <option value="">Select a marker</option>
                  {keys.map((k) => (
                    <option key={k} value={k}>
                      {k.replaceAll('_', ' ')}
                    </option>
                  ))}
                </select>
              </label>
              {edit && (
                <>
                  <p>
                    Pause and click the marker centre. Follow a visible dot forward or correct just this
                    frame.
                  </p>
                  <div className="bar">
                    <button disabled={!!busy || !p[edit] || playing} onClick={follow}>
                      Track forward
                    </button>
                    <button disabled={!!busy || playing} onClick={() => changePoint(null, null)}>
                      Mark hidden
                    </button>
                  </div>
                </>
              )}
              <details>
                <summary>Correct swapped legs</summary>
                <p>
                  Pause at the first affected frame, mark the start, then seek to the final frame and swap the
                  legs. Repeat to undo.
                </p>
                <div className="bar">
                  <button disabled={playing || !!busy} onClick={() => setSwapStart(idx)}>
                    Start at {idx}
                  </button>
                  {swapStart !== null && (
                    <>
                      <button
                        disabled={playing || !!busy || idx < swapStart}
                        onClick={() => {
                          const copy = frames.map((f, i) => {
                            if (i < swapStart || i > idx) return f;
                            const points = { ...f.points };
                            for (const k of [...joints, 'heel', 'toe']) {
                              points['left_' + k] = f.points['right_' + k];
                              points['right_' + k] = f.points['left_' + k];
                            }
                            return { ...f, points };
                          });
                          setClip({ ...clip, frames: copy });
                          setReviewed(true);
                          setSwapStart(null);
                        }}
                      >
                        Swap {swapStart}–{idx}
                      </button>
                      <button onClick={() => setSwapStart(null)}>Cancel</button>
                    </>
                  )}
                </div>
              </details>
              <small>
                Pose estimates can drift when legs overlap. Missing points leave gaps in the curve.
              </small>
            </div>
          </div>
          <div className="panel stack">
            <div className="bar spread">
              <h2>{verified ? 'Projected knee flexion' : 'Projected knee angle · verify bend direction'}</h2>
              <div className="bar">
                <b className="text-amber-700">● Left</b>
                <b className="text-teal-700">● Right</b>
                {matched && <b className="text-indigo-600">● Wearable, standing-relative</b>}
              </div>
            </div>
            <div className="tiles">
              {[
                ['Visible ' + side + ' knee angles', fmt(stats.coverage, '%')],
                ['Mean range · ' + stats.n + ' cycles', fmt(stats.range, '°')],
                ['Stride time', fmt(metrics.stride, ' s', 2)],
                ['Cadence', fmt(metrics.cadence, ' steps/min', 0)],
              ].map(([k, v]) => (
                <div className="tile" key={k}>
                  <small>{k}</small>
                  <strong>{v}</strong>
                </div>
              ))}
            </div>
            {!stats.coverage && (
              <div className="warn">
                No complete hip, knee and ankle triplets on this side. Review the view or place points
                manually.
              </div>
            )}
            <div className="flex gap-2">
              <div className="flex flex-col justify-between mono">
                <span>{chart.max}°</span>
                <span>{chart.min}°</span>
              </div>
              <svg
                className="w-full h-40 cursor-pointer"
                viewBox="0 0 900 150"
                preserveAspectRatio="none"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  const t = ((e.clientX - r.left) / r.width) * duration;
                  seek(frames.findIndex((f) => f.video_time_s >= t));
                }}
              >
                {[10, 42.5, 75, 107.5, 140].map((y) => (
                  <line key={y} x2={900} y1={y} y2={y} stroke="#dce7ed" />
                ))}
                {(events.length ? events : automatic).map((e) => (
                  <line
                    key={e.i + e.side + e.kind}
                    x1={(900 * frames[e.i].video_time_s) / duration}
                    x2={(900 * frames[e.i].video_time_s) / duration}
                    y2="150"
                    stroke={colors[e.side]}
                    strokeDasharray="4 4"
                  />
                ))}
                {chart.paths.map((d, i) => (
                  <path
                    key={i}
                    d={d}
                    stroke={['#cf7911', '#058d84', '#6366f1'][i]}
                    strokeWidth={2}
                    fill="none"
                  />
                ))}
                <line
                  x1={(900 * frame.video_time_s) / duration}
                  x2={(900 * frame.video_time_s) / duration}
                  y2={150}
                  stroke="#173146"
                  strokeWidth={2}
                />
              </svg>
            </div>
            <div className="bar spread mono">
              <span>0 s</span>
              <span>Click the curve to seek</span>
              <span>{fmt(duration, ' s', 2)}</span>
            </div>
            <p>
              {events.length
                ? 'Using your foot-event labels.'
                : 'Heel and toe excursions estimate contact and release. Verify foot events below.'}{' '}
              Range uses complete visible cycles only. Cadence assumes alternating steps.
            </p>
          </div>
          <MotionPanel
            key={clip.id + sign + side + joint}
            {...{
              frames,
              idx,
              side,
              sign,
              scale: effectiveScale,
              joint,
              setJoint: (j: Joint) => {
                setJoint(j);
                if (['elbow', 'shoulder'].includes(j)) setUpper(true);
              },
              metrics,
              reviewed: events.length > 0,
              sid,
              seek,
              sim,
              verified,
            }}
          />
          <div className="split">
            <div className="panel stack">
              <h2>Foot events</h2>
              <p>
                Pause at first contact or final release. Review both shoes for double support. Click a label
                to seek and × to remove.
              </p>
              <div className="bar">
                {sides.flatMap((s) =>
                  (['IC', 'FO'] as const).map((kind) => (
                    <button
                      key={s + kind}
                      disabled={playing || (!p[s + '_heel'] && !p[s + '_toe'])}
                      onClick={() =>
                        setEvents(
                          [
                            ...events.filter((e) => e.i !== idx || e.side !== s),
                            { side: s, i: idx, kind },
                          ].sort((a, b) => a.i - b.i),
                        )
                      }
                    >
                      {s} {kind === 'IC' ? 'contact' : 'release'}
                    </button>
                  )),
                )}
              </div>
              <div className="bar max-h-36 overflow-auto">
                {events.map((e) => (
                  <span key={e.i + e.side}>
                    <button onClick={() => seek(e.i)}>
                      {e.side} {e.kind} · {e.i}
                    </button>
                    <button
                      aria-label="Remove event"
                      onClick={() => setEvents(events.filter((a) => a !== e))}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              {!events.length && (
                <div className="bar max-h-32 overflow-auto">
                  {automatic.map((e) => (
                    <button key={e.i + e.side} onClick={() => seek(e.i)}>
                      {e.side} {e.kind === 'IC' ? 'contact' : 'release'} · {e.i}
                    </button>
                  ))}
                </div>
              )}
              {frame.camera === 'moving' ? (
                <div className="warn">Moving camera detected. Metre-based results are withheld.</div>
              ) : (
                <label className="!flex items-center">
                  <input type="checkbox" checked={fixed} onChange={(e) => setFixed(e.target.checked)} />
                  Fixed perpendicular camera and verified scale on both paths
                </label>
              )}
              <label>
                Verified horizontal scale on both foot paths (pixels per metre)
                <input
                  type="number"
                  min="0"
                  disabled={!fixed || frame.camera === 'moving'}
                  placeholder="Optional · fixed perpendicular view"
                  value={scale}
                  onChange={(e) => setScale(e.target.value)}
                />
              </label>
              {sides.map((s) => (
                <div className="row" key={s}>
                  <b className="capitalize">{s} step</b>
                  <span>
                    {fmt(mean(metrics.steps.filter((a) => a.side === s).map((a) => a.dt)), ' s', 3)} ·{' '}
                    {effectiveScale
                      ? fmt(
                          mean(
                            metrics.steps
                              .filter((a) => a.side === s && a.length !== null)
                              .map((a) => a.length!),
                          ),
                          ' m',
                          2,
                        )
                      : '—'}
                  </span>
                </div>
              ))}
              <div className="row">
                Time asymmetry · {metrics.pairs} pairs<b>{fmt(metrics.asymmetry, '%')}</b>
              </div>
              <div className="row">
                Double support
                <b>
                  {fmt(mean(metrics.cycles.flatMap((c) => (c.support === null ? [] : [c.support]))), '%')}
                </b>
              </div>
            </div>
            <div className="panel stack">
      <h2>Match wearable data (optional)</h2>
              <label>
                Session ID
                <input list="passes" value={sid} onChange={(e) => setSid(e.target.value)} />
              </label>
              <datalist id="passes">
                {sessions.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </datalist>
      <button onClick={connect}>Load pass curve</button>
              {sensor && (
                <>
                  <p>
                    Enter two matched impacts in seconds, near opposite ends. Shank time starts at its first
                    sample.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {['Video 1', 'Shank 1', 'Video 2', 'Shank 2'].map((k, i) => (
                      <label key={k}>
                        {k}
                        <input
                          type="number"
                          min={0}
                          step=".001"
                          value={sync[i]}
                          onChange={(e) => setSync(sync.map((x, j) => (i === j ? e.target.value : x)))}
                        />
                      </label>
                    ))}
                  </div>
                  <small>
                    {matched
                      ? 'Aligned between cues · ' + fmt(wearable[idx], '°')
                      : 'Check increasing cue times, session, leg and provenance.'}
                  </small>
                  {matched && (
                    <div className="stack">
                      <h2>Insole at frame {idx} · ADC</h2>
                      {['Heel', 'MT1', 'MT5', 'Toe'].map((name, i) => (
                        <div key={name} className="grid grid-cols-[42px_1fr_44px] gap-2 items-center">
                          <span>{name}</span>
                          <div className="bg-slate-100 h-2 rounded">
                            <div
                              className="bg-teal-600 h-2 rounded"
                              style={{ width: (100 * (loads[idx]?.[i] ?? 0)) / 4095 + '%' }}
                            />
                          </div>
                          <b>{loads[idx]?.[i] ?? '—'}</b>
                        </div>
                      ))}
                      <small>
                        Raw response at the nearest shank sample. Review each site against its baseline.
                      </small>
                      {linked.measurements
                        .filter(
                          (r: any) =>
                            r.scope === 'pass' &&
                            ['cadence_steps_min', 'stance_pct', 'stride_time_s'].includes(r.name),
                        )
                        .map((r: any) => (
                          <div className="row" key={r.name}>
                            {r.name.replaceAll('_', ' ')}
                            <b>{fmt(r.value, ' ' + r.unit, 2)}</b>
                          </div>
                        ))}
                    </div>
                  )}
                  {matched && (
                    <p>
                      Matched range · {comparisons.length} visible labelled cycles. Mean absolute difference{' '}
                      {fmt(mean(comparisons.map((c) => Math.abs(c.video_rom_deg - c.wearable_rom_deg))), '°')}
                    </p>
                  )}
                </>
              )}
              <h2>Export analysis</h2>
              {onResult && <button type="button" className="primary" disabled={!sid.trim()||!!busy}
                onClick={()=>onResult(structuredClone({sessionId:sid,side,simulated:sim,frames,
                  events:events.length?events:automatic,source:events.length?'review_labels':'estimated_events',
                  metrics,direction:sign,pixelsPerMetre:effectiveScale||null}))}>
                Send analysis to host
              </button>}
              {linked &&
                linked.session_ids[0] === sid &&
                linked.leg === side &&
                (linked.provenance === 'SIMULATED') === sim &&
                events.length > 0 && (
                  <button
                    onClick={() =>
                      download(sid + '.bilateral.variables.json', {
                        ...linked,
                        measurements: bilateralRows(sid, metrics),
                      })
                    }
                  >
                    Labelled video variables
                  </button>
                )}
              {[
                ['markers', 'Marker JSON'],
                ['curve', 'Angle CSV'],
                ['events', 'Gait & review JSON'],
              ].map(([k, t]) => (
                <button key={k} disabled={!sid.trim()} onClick={() => exportData(k)}>
                  <Download size={14} />
                  {t}
                </button>
              ))}
              <button
                onClick={() => {
                  setClip(null);
                  setPlaying(false);
                  setEvents([]);
                  setLinked(null);
                  setSensor(null);
                  setError('');
                }}
                disabled={!!busy}
              >
                Clear video
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
