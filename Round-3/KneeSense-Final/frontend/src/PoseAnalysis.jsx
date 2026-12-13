import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, LoaderCircle, Video } from 'lucide-react';

export async function cameraRequest(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
  if (!response.ok) {
    const value = await response.json().catch(() => null);
    throw new Error(
      typeof value?.detail === 'string' ? value.detail : `Camera request failed (${response.status}).`,
    );
  }
  return response.json();
}

export function usePose(clipUrl, frame) {
  const [state, setState] = useState({ state: 'loading' });
  const [page, setPage] = useState(null);
  const [seq, setSeq] = useState(0);
  const cache = useRef(new Map());
  const pageNumber = Math.floor(frame / 120);
  useEffect(() => {
    cache.current.clear();
    setState({ state: 'loading' });
    setPage(null);
    if (!clipUrl) return;
    const abort = new AbortController();
    let timer;
    const poll = async () => {
      try {
        const value = await cameraRequest(clipUrl + '/pose', { signal: abort.signal });
        if (abort.signal.aborted) return;
        setState(value);
        if (!['ready', 'error'].includes(value.state)) timer = setTimeout(poll, 1400);
      } catch (error) {
        if (!abort.signal.aborted) setState({ state: 'error', reason: error.message });
      }
    };
    poll();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [clipUrl, seq]);
  useEffect(() => {
    if (!clipUrl || state.state !== 'ready') return;
    const abort = new AbortController();
    const offset = pageNumber * 120;
    const stored = cache.current.get(offset);
    if (stored) {
      setPage(stored);
      return;
    }
    cameraRequest(`${clipUrl}/pose/frames?start=${offset}&limit=120`, { signal: abort.signal })
      .then((p) => {
        if (!abort.signal.aborted) {
          if (cache.current.size >= 5) cache.current.delete(cache.current.keys().next().value);
          cache.current.set(offset, p);
          setPage(p);
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setState({ state: 'error', reason: e.message });
      });
    return () => abort.abort();
  }, [clipUrl, pageNumber, state.state]);
  const retry = async () => {
    try {
      await cameraRequest(clipUrl + '/pose', { method: 'POST' });
      setSeq((n) => n + 1);
    } catch (e) {
      setState({ state: 'error', reason: e.message });
    }
  };
  const row =
    page && page.clip_id === clipUrl.split('/').at(-1) ? page.frames[frame - page.start] : null;
  return { state, row, retry, setScope: setState };
}

const PLOTS = {
  angle_deg: ['Joint angle', '°'],
  velocity_deg_s: ['Angular velocity', '°/s'],
  acceleration_deg_s2: ['Angular acceleration', '°/s²'],
  horizontal_deg: ['Angle to horizontal', '°'],
  vertical_deg: ['Angle to vertical', '°'],
};
const JOINTS = { knee: 'Knee', hip: 'Hip', elbow: 'Elbow', shoulder: 'Shoulder' };
const SEGMENTS = {
  thigh: 'Thigh',
  shank: 'Shank',
  foot: 'Foot',
  trunk: 'Trunk',
  upper_arm: 'Upper arm',
  forearm: 'Forearm',
};
const legend = (left = 'Left side', right = 'Right side') => (
  <span className="pa-legend">
    <i />
    {left}
    <i />
    {right}
  </span>
);

function TimePlot({ samples, cursor, unit, label, end, onSeek }) {
  const values = samples.flatMap((row) => row.slice(1).filter(Number.isFinite));
  if (!values.length) return <p className="pa-muted">No usable frames for this measurement.</p>;
  const [width, height, x0, x1, y0, y1] = [540, 144, 55, 527, 13, 113];
  let low = Math.min(...values),
    high = Math.max(...values);
  if (low === high) {
    low -= 1;
    high += 1;
  }
  const x = (t) => x0 + Math.max(0, Math.min(1, t / end)) * (x1 - x0);
  const y = (v) => y1 - ((v - low) / (high - low)) * (y1 - y0);
  function path(column) {
    let move = true;
    return samples
      .map((row) => {
        if (!Number.isFinite(row[column])) {
          move = true;
          return '';
        }
        const command = move ? 'M' : 'L';
        move = false;
        return command + x(row[0]).toFixed(2) + ' ' + y(row[column]).toFixed(2);
      })
      .join(' ');
  }
  return (
    <svg
      className="pa-chart"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
      onClick={(event) => {
        if (!onSeek) return;
        const box = event.currentTarget.getBoundingClientRect();
        onSeek(
          Math.max(
            0,
            Math.min(1, (((event.clientX - box.left) / box.width) * width - x0) / (x1 - x0)),
          ) * end,
        );
      }}
    >
      <title>{label}</title>
      {[0, 0.5, 1].map((fraction) => {
        const value = low + fraction * (high - low);
        return (
          <g key={fraction}>
            <line x1={x0} x2={x1} y1={y(value)} y2={y(value)} stroke="#dbe4e8" />
            <text x={x0 - 7} y={y(value) + 4} textAnchor="end">
              {Math.round(value)}
              {unit === '°' ? '°' : ''}
            </text>
          </g>
        );
      })}
      <path d={path(1)} stroke="#097f78" className="pa-trace" />
      <path d={path(2)} stroke="#ac6215" className="pa-trace" strokeDasharray="5 2" />
      {Number.isFinite(cursor) && (
        <line x1={x(cursor)} x2={x(cursor)} y1={y0} y2={y1} stroke="#3f5262" strokeDasharray="3 3" />
      )}
      {[0, 0.5, 1].map((f) => (
        <text
          key={f}
          x={x(f * end)}
          y="136"
          textAnchor={f === 1 ? 'end' : f === 0 ? 'start' : 'middle'}
        >
          {(end * f).toFixed(1)} s
        </text>
      ))}
    </svg>
  );
}

function WalkerInterval({ clip, clipUrl, state, frame, onFrame, onScope }) {
  const saved = state.selection,
    suggested = state.suggested_interval;
  const [first, setFirst] = useState(0),
    [last, setLast] = useState(clip.frame_count - 1);
  const [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    setFirst(saved?.first_frame ?? suggested?.first_frame ?? 0);
    setLast(saved?.last_frame ?? suggested?.last_frame ?? clip.frame_count - 1);
    setConfirmed(false);
    setError('');
  }, [clip.id, saved?.first_frame, saved?.last_frame, suggested?.first_frame, suggested?.last_frame]);
  function mark(which) {
    (which === 'first' ? setFirst : setLast)(frame);
    setConfirmed(false);
  }
  async function change(clear = false) {
    setBusy(true);
    setError('');
    try {
      const v = await cameraRequest(
        clipUrl + '/pose/interval',
        clear
          ? { method: 'DELETE' }
          : {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                first_frame: first,
                last_frame: last,
                single_walker_confirmed: confirmed,
              }),
            },
      );
      onScope(v);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const stamp = (index) => (clip.frame_times_s[index] ?? 0).toFixed(2) + ' s';
  return (
    <details className="pa-interval" open={state.full_ambiguous_frames && !saved ? true : undefined}>
      <summary>
        {saved
          ? 'Reported interval · ' + stamp(saved.first_frame) + ' to ' + stamp(saved.last_frame)
          : 'Choose the walker’s interval'}
      </summary>
      <p>
        {state.full_ambiguous_frames ? 'The full clip contains frames with more than one person. ' : ''}
        Play the interval and check that the same walker stays visible.
      </p>
      {suggested && !saved && (
        <p>
          Suggested single-person segment from {stamp(suggested.first_frame)} to{' '}
          {stamp(suggested.last_frame)}. Use the frame controls to adjust either end.
        </p>
      )}
      <div className="pa-bounds">
        {[
          ['first', first],
          ['last', last],
        ].map(([k, v]) => (
          <div key={k}>
            <strong>{k === 'first' ? 'First frame' : 'Last frame'}</strong>
            <button type="button" onClick={() => onFrame(v)}>
              View {stamp(v)}
            </button>
            <button type="button" onClick={() => mark(k)}>
              Set to current frame
            </button>
          </div>
        ))}
      </div>
      <label className="pa-confirm">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />I
        reviewed this interval and it shows the same walker.
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="km-actions">
        <button type="button" disabled={busy || !confirmed || first >= last} onClick={() => change()}>
          Use this interval
        </button>
        {saved && (
          <button type="button" disabled={busy} onClick={() => change(true)}>
            Use full clip
          </button>
        )}
      </div>
    </details>
  );
}

export function AnalysisPanel({
  clip,
  clipUrl,
  state,
  row,
  retry,
  onReport,
  onSeek,
  onFrame,
  frame,
  onScope,
  inReport,
  onSelectClip,
}) {
  const [quantity, setQuantity] = useState('angle_deg');
  const [joint, setJoint] = useState('knee'),
    [segment, setSegment] = useState('thigh');
  const [data, setData] = useState(null),
    [error, setError] = useState('');
  const isJoint = ['angle_deg', 'velocity_deg_s', 'acceleration_deg_s2'].includes(quantity);
  const name = isJoint ? joint : segment,
    names = isJoint ? JOINTS : SEGMENTS;
  useEffect(() => {
    setData(null);
    setError('');
    if (state.state !== 'ready') return;
    const abort = new AbortController();
    cameraRequest(`${clipUrl}/pose/curve?name=${name}&quantity=${quantity}`, { signal: abort.signal })
      .then((v) => {
        if (!abort.signal.aborted) setData(v.samples);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, [clipUrl, name, quantity, state.state, state.selection?.first_frame, state.selection?.last_frame]);
  const report = state.report;
  return (
    <section className="km-panel pa-panel">
      <header>
        <span className="pa-icon">
          <Video size={18} />
        </span>
        <h2>Joint motion</h2>
      </header>
      {state.state === 'error' ? (
        <>
          <p role="alert">{state.reason}</p>
          <button type="button" onClick={retry}>
            Retry tracking
          </button>
        </>
      ) : state.state !== 'ready' ? (
        <p role="status" className="pa-progress">
          <LoaderCircle size={16} /> Finding landmarks on this laptop…
        </p>
      ) : (
        <>
          <div className="pa-coverage">
            <strong>
              {report.detected_frames} / {report.frame_count}
            </strong>{' '}
            frames with usable single-person landmarks{state.selection ? ' in the chosen interval' : ''}
          </div>
          {report.notes?.[0] && report.status !== 'ready' && (
            <p className="pa-muted">{report.notes[0]}</p>
          )}
          {!report.detected_frames ? (
            <p>Keep one walker in a fixed side view with the whole body and both shoes visible.</p>
          ) : (
            <>
              {legend()}
              <div className="pa-selects">
                <label>
                  Measurement
                  <select
                    aria-label="Measurement"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                  >
                    {Object.entries(PLOTS).map(([k, [v]]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {isJoint ? 'Joint' : 'Segment'}
                  <select
                    aria-label={isJoint ? 'Joint' : 'Segment'}
                    value={name}
                    onChange={(e) => (isJoint ? setJoint(e.target.value) : setSegment(e.target.value))}
                  >
                    {Object.entries(names).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {error && <p role="alert">{error}</p>}
              {data && (
                <TimePlot
                  samples={data}
                  end={clip.last_frame_s}
                  unit={PLOTS[quantity][1]}
                  cursor={row?.time_s}
                  onSeek={onSeek}
                  label={`${names[name]} ${PLOTS[quantity][0].toLowerCase()} over video time`}
                />
              )}
              <div className="pa-numbers">
                {['left', 'right'].map((side) => {
                  const value = row?.sides[side]?.[isJoint ? 'joints' : 'segments']?.[name]?.[quantity];
                  return (
                    <div key={side}>
                      <small>{side} · current frame</small>
                      <strong>
                        {Number.isFinite(value) ? value.toFixed(1) + PLOTS[quantity][1] : '—'}
                      </strong>
                    </div>
                  );
                })}
              </div>
              <p className="pa-muted">
                {isJoint
                  ? (name === 'knee' || name === 'elbow' ? 'A straight joint is 0°. ' : '') +
                    (quantity === 'angle_deg'
                      ? 'Angles are projected onto the camera plane.'
                      : 'Rates use a 0.30 s window. Gaps indicate insufficient neighboring frames.')
                  : quantity === 'horizontal_deg'
                    ? 'Screen right is 0°. Up is +90°.'
                    : 'Down is 0°. Screen right is +90°.'}
              </p>
            </>
          )}
          {report.events?.length > 0 && (
            <details className="pa-interval">
              <summary>Review estimated foot contacts ({report.events.length})</summary>
              <p>Choose a contact to inspect the matching shoe in the original frame.</p>
              <ol className="pa-events">
                {report.events.map((e) => (
                  <li key={e.frame + e.side}>
                    <button type="button" onClick={() => onFrame(e.frame)}>
                      {e.side === 'left' ? 'Left' : 'Right'} · {e.time_s.toFixed(3)} s
                    </button>
                  </li>
                ))}
              </ol>
            </details>
          )}
          <WalkerInterval
            clip={clip}
            clipUrl={clipUrl}
            state={state}
            frame={frame}
            onFrame={onFrame}
            onScope={onScope}
          />
          <div className="km-actions">
            {inReport ? (
              <button type="button" className="km-primary pa-open" onClick={onReport}>
                Open walking report <ArrowRight size={15} />
              </button>
            ) : (
              <button type="button" className="km-primary pa-open" onClick={onSelectClip}>
                <Check size={15} /> Use this clip for report
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

export function AlignmentPlot({ clipUrl, revision, duration }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const abort = new AbortController();
    setResult(null);
    cameraRequest(clipUrl + '/comparison', { signal: abort.signal })
      .then((v) => {
        if (!abort.signal.aborted) setResult(v);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setResult({ reason: e.message });
      });
    return () => abort.abort();
  }, [clipUrl, revision]);
  if (!result) return null;
  if (result.status !== 'available') return <p>{result.reason}</p>;
  const rows = result.samples.map((v) =>
    v ? [v.video_s, v.camera_deg, v.wearable_deg] : [0, null, null],
  );
  return (
    <div className="pa-aligned">
      <h3>Both knee signals on video time</h3>
      {legend('Camera bend', 'Wearable bend magnitude')}
      <TimePlot
        samples={rows}
        end={duration}
        unit="°"
        label="Aligned camera and wearable knee-bend magnitudes"
      />
      <p>
        Mean absolute difference <strong>{result.mae_deg.toFixed(1)}°</strong> across{' '}
        {result.paired_frame_count} paired frames within the reviewed walking interval.
      </p>
    </div>
  );
}
