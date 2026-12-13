import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowRight, Braces, Clock3, Footprints, Pause, Play, Radio, Waves } from 'lucide-react';
import {
  Action,
  Badge,
  Empty,
  Problem,
  Section,
  api,
  inProgress,
  readable,
  roles,
  showNum,
  sidPath,
} from './shared.jsx';

export function useLive(id, enabled = true) {
  const [feed, setFeed] = useState({ id: null, data: null, error: '' });
  useEffect(() => {
    if (!id || !enabled) return;
    let gone = false,
      timer;
    async function poll() {
      try {
        const data = await api(sidPath(id, 'live'));
        if (!gone) setFeed({ id, data, error: '' });
      } catch (err) {
        if (!gone)
          setFeed((previous) => ({
            id,
            data: previous.id === id ? previous.data : null,
            error: err.message,
          }));
      } finally {
        if (!gone) timer = window.setTimeout(poll, 1000);
      }
    }
    poll();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [id, enabled]);
  return id === feed.id && enabled ? feed : { id, data: null, error: '' };
}
export function Cue({ session, live }) {
  const cue = live?.cue;
  const elapsed = Number.isFinite(live?.elapsed_s) ? Math.max(0, live.elapsed_s) : null;
  const total = Number(session.duration_s);
  return (
    <div
      className={'cue-box ' + (inProgress(live?.state) ? 'running' : '')}
      aria-live="polite"
      aria-atomic="true"
    >
      <span className="cue-icon">
        <Clock3 size={20} />
      </span>
      <div>
        <small>Operator cue</small>
        <strong>
          {(typeof cue === 'string' ? cue : cue?.instruction || cue?.text) ||
            {
              draft: 'Guidance begins when both pods connect.',
              connecting: 'Connecting to the two wearable pods…',
              complete: 'The timed recording has finished.',
              stopped: 'The operator stopped this recording.',
              failed: 'Check the receiver error before repeating.',
            }[live?.state || session.state] ||
            'Waiting for the next cue…'}
        </strong>
        {elapsed !== null && total > 0 && (
          <>
            <progress
              aria-label="Recording progress"
              value={elapsed}
              max={Math.max(total, elapsed)}
            ></progress>
            <span className="muted">
              {Math.floor(elapsed)} / {total} seconds
            </span>
          </>
        )}
      </div>
    </div>
  );
}
const axisColors = ['#00796e', '#a65429', '#526cbe', '#9e3985'];
const imuAxis = [
  ['x', 'X axis'],
  ['y', 'Y axis'],
  ['z', 'Z axis'],
];
const sites = [
  ['fsr_heel', 'Heel'],
  ['fsr_mt1', 'MT1'],
  ['fsr_mt5', 'MT5'],
  ['fsr_toe', 'Big toe'],
];
function Plot({ points, channels, unit, fixed = false, title }) {
  const [hidden, setHidden] = useState([]);
  const visible = channels
    .map(([key, name], i) => ({ key, name, color: axisColors[i] }))
    .filter((c) => !hidden.includes(c.name));
  const valid = (points || []).filter((p) => Number.isFinite(p.t_s));
  const last = valid.at(-1);
  const data = last ? valid.filter((p) => p.t_s >= last.t_s - 8) : [];
  const finite = data.flatMap((p) => visible.map((c) => p[c.key])).filter(Number.isFinite);
  const width = 650,
    height = 172,
    left = 58,
    right = 12,
    top = 12,
    bottom = 28;
  const xmin = data[0]?.t_s ?? 0,
    xmax = data.at(-1)?.t_s ?? 0;
  const magnitude = finite.length ? Math.max(1, Math.max(...finite.map(Math.abs))) : 1;
  const ylo = fixed ? 0 : -magnitude,
    yhi = fixed ? 4095 : magnitude;
  const x = (t) => left + ((t - xmin) / (xmax - xmin || 1)) * (width - left - right);
  const y = (n) => top + ((yhi - n) / (yhi - ylo)) * (height - top - bottom);
  const segments = (key) => {
    let previous = null;
    return data
      .map((p) => {
        if (!Number.isFinite(p[key])) {
          previous = null;
          return '';
        }
        const command = previous === null || p.t_s - previous > 0.28 || p.t_s < previous ? 'M' : 'L';
        previous = p.t_s;
        return command + x(p.t_s).toFixed(1) + ' ' + y(p[key]).toFixed(1);
      })
      .join(' ');
  };
  const ticks = fixed ? [0, 1024, 2048, 3072, 4095] : [ylo, ylo / 2, 0, yhi / 2, yhi];
  return (
    <div className="signal">
      <div className="plot-caption">
        <h3>{title}</h3>
        <span>{unit}</span>
      </div>
      {finite.length && data.length >= 2 ? (
        <svg
          className="trace"
          viewBox={'0 0 ' + width + ' ' + height}
          role="img"
          aria-label={title + ' plotted against device time in seconds, ' + unit}
        >
          {ticks.map((n, i) => (
            <g key={i}>
              <line x1={left} x2={width - right} y1={y(n)} y2={y(n)} className="plot-grid" />
              <text x={left - 7} y={y(n) + 3} textAnchor="end">
                {Math.round(n).toLocaleString()}
              </text>
            </g>
          ))}
          {[xmin, (xmin + xmax) / 2, xmax].map((n, i) => (
            <text key={i} x={x(n)} y={height - 8} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}>
              {n.toFixed(2)} s
            </text>
          ))}
          {visible.map((c) => (
            <path
              key={c.key}
              d={segments(c.key)}
              stroke={c.color}
              fill="none"
              strokeWidth="1.75"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
      ) : (
        <div className="trace-empty">
          <Waves size={20} />
          <span>
            {visible.length ? 'Waiting for recorded samples' : 'Select a channel to draw its trace'}
          </span>
        </div>
      )}
      <div className="legend">
        {channels.map(([key, name], i) => (
          <button
            type="button"
            key={key}
            aria-pressed={!hidden.includes(name)}
            onClick={() =>
              setHidden((prev) => (prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]))
            }
          >
            <i style={{ background: axisColors[i] }} />
            {name}
            <b>{showNum(last?.[key], 0)}</b>
          </button>
        ))}
      </div>
    </div>
  );
}
function PodInfo({ role, pod, state, stale }) {
  const samples = pod?.samples;
  const lastActivity = useRef({ packets: null, time: 0 });
  useEffect(() => {
    if (pod?.packets !== lastActivity.current.packets)
      lastActivity.current = { packets: pod?.packets, time: performance.now() };
  }, [pod?.packets]);
  const quiet =
    state === 'recording' &&
    samples > 0 &&
    pod.packets === lastActivity.current.packets &&
    performance.now() - lastActivity.current.time > 2500;
  const flagged = Object.entries(pod?.firmware_flagged_packets || {}).filter(([, n]) => n > 0);
  const status = quiet
    ? 'No recent packets'
    : stale
      ? 'Feed unavailable'
      : state === 'recording'
        ? samples > 0
          ? 'Receiving'
          : 'Awaiting samples'
        : state === 'connecting'
          ? 'Connecting'
          : samples > 0
            ? 'Recorded'
            : 'No samples';
  return (
    <div className="pod-info">
      <span className="pod-icon">
        <Radio size={20} />
      </span>
      <div className="pod-body">
        <div className="pod-title">
          <strong>{role}</strong>
          <Badge
            value={status === 'Receiving' ? 'recording' : status === 'Recorded' ? 'complete' : 'pending'}
          >
            {status}
          </Badge>
        </div>
        <dl className="pod-stats">
          {[
            ['Samples', showNum(samples, 0)],
            ['Packets', showNum(pod?.packets, 0)],
            ['Rate (Hz)', showNum(pod?.rate_hz)],
            ['Lost samples', showNum(pod?.lost, 0)],
          ].map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {Boolean(pod?.test_pattern_detected || pod?.invalid || flagged.length) && (
          <div className="pod-warning">
            {pod.test_pattern_detected && <span>Firmware test pattern detected. </span>}
            {pod.invalid > 0 && <span>{pod.invalid} invalid sample or packet count. </span>}
            {flagged.map(([key, count]) => (
              <span key={key}>
                {readable(key)}: {count} flagged packets.{' '}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
function PacketInspector({ packets }) {
  const [frozen, setFrozen] = useState(null),
    [index, setIndex] = useState(0);
  const list = useMemo(() => [...(frozen || packets || [])].reverse(), [frozen, packets]);
  const entry = list[Math.min(index, Math.max(0, list.length - 1))];
  const hex = typeof entry?.hex === 'string' ? entry.hex.replace(/\s/g, '').match(/.{1,2}/g) || [] : [];
  const received = entry?.received_ns != null ? Number(entry.received_ns) / 1e6 : null;
  const receivedText = Number.isFinite(received)
    ? new Date(received).toLocaleTimeString(undefined, {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        fractionalSecondDigits: 3,
      })
    : '—';
  return (
    <Section
      title="Packet inspector"
      subtitle="Original Bluetooth notification bytes and the matching decoded samples."
      icon={Braces}
      action={
        <Action
          disabled={!list.length}
          onClick={() => {
            setFrozen(frozen ? null : [...(packets || [])]);
            setIndex(0);
          }}
        >
          {frozen ? <Play size={15} /> : <Pause size={15} />}{' '}
          {frozen ? 'Resume inspector' : 'Pause inspector'}
        </Action>
      }
    >
      {entry ? (
        <>
          <div className="tools-line wrap">
            <label className="field grow">
              Notification
              <select
                value={Math.min(index, list.length - 1)}
                onChange={(e) => {
                  if (!frozen) setFrozen([...(packets || [])]);
                  setIndex(Number(e.target.value));
                }}
              >
                {list.map((p, i) => (
                  <option key={i} value={i}>
                    {i === 0 ? 'Latest' : '−' + i} · {p.role} · {p.samples?.length ?? '—'} samples
                  </option>
                ))}
              </select>
            </label>
            <div className="packet-meta">
              <span>Host receipt</span>
              <strong>{receivedText}</strong>
            </div>
            <div className="packet-meta">
              <span>Payload</span>
              <strong>{hex.length} bytes</strong>
            </div>
          </div>
          <Problem message={entry.error} />
          <div className="packet-grid">
            <div>
              <h3>
                Wire bytes <small>HEX</small>
              </h3>
              <pre className="hex">{hex.join(' ').toUpperCase()}</pre>
            </div>
            <div>
              <h3>
                Decoded samples <small>JSON</small>
              </h3>
              <pre>{JSON.stringify(entry.samples, null, 2)}</pre>
            </div>
          </div>
        </>
      ) : (
        <Empty
          icon={Braces}
          title="No notifications received"
          detail="Each Bluetooth notification appears here when a pod sends data."
        />
      )}
    </Section>
  );
}
export default function Monitor({ session, live, error, go, inline = false }) {
  const [kind, setKind] = useState('g');
  const axes = imuAxis.map(([key, name]) => [kind + key, name]);
  const archived =
    ['complete', 'stopped', 'failed'].includes(session.state) && live && !live.cue && !live?.packets?.length;
  if (session.capture_mode === 'camera') return (
    <Empty icon={Activity} title="Camera walk" detail="Inspect the tracked movement or read the report for this video.">
      <Action onClick={() => go('markers', { session: session.id })}>Review tracked video</Action>
      <Action tier="primary" onClick={() => go('reports', { session: session.id })}>View walking report</Action>
    </Empty>
  );
  return (
    <>
      {!inline && <Problem message={error || live?.error} />}
      {!inline && <div className="content-actions">
        <Badge value={live?.state || session.state} />
        <Action onClick={() => go('capture', { session: session.id })}>
          Capture controls <ArrowRight size={15} />
        </Action>
      </div>}
      {!inline && (archived ? (
        <div className="notice">
          <span>
            The live buffer is unavailable for this saved recording. Open its quality review for the recorded
            files.
          </span>
          <Action onClick={() => go('review', { session: session.id })}>Quality review</Action>
        </div>
      ) : (
        <Cue session={session} live={live} />
      ))}
      <div className="two-pods">
        {roles.map((role) => (
          <PodInfo
            key={role}
            role={role}
            pod={archived ? null : live?.pods?.[role]}
            state={live?.state || session.state}
            stale={Boolean(error)}
          />
        ))}
      </div>
      <Section
        title="Inertial signals"
        subtitle="The display samples up to 20 points per second on each pod’s clock. Raw files retain all received samples."
        icon={Activity}
        action={
          <div className="segmented" role="group" aria-label="Motion channels">
            {[
              ['g', 'Gyroscope'],
              ['a', 'Accelerometer'],
            ].map(([v, label]) => (
              <button key={v} aria-pressed={kind === v} onClick={() => setKind(v)}>
                {label}
              </button>
            ))}
          </div>
        }
      >
        <div className="signals">
          {roles.map((role) => (
            <Plot
              key={role + '-' + kind}
              points={live?.traces?.[role]}
              channels={axes}
              unit="Raw IMU counts"
              title={role}
            />
          ))}
        </div>
      </Section>
      <Section
        title="Insole response"
        subtitle="Four shank ADC channels. Individual sensor responses are shown in counts."
        icon={Footprints}
      >
        <div className="signals">
          <Plot
            title="Four-site insole"
            points={live?.traces?.['KS-SHANK']}
            channels={sites}
            unit="12-bit ADC counts"
            fixed
          />
        </div>
      </Section>
      <PacketInspector key={session.id} packets={live?.packets} />
    </>
  );
}
