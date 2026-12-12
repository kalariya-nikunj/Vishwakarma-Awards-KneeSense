import React, { useMemo, useState } from 'react';
import { download, gait, mean, sides, type Frame, type Side } from '../engine/video.js';
import { jointNames, motion, referenceErrors, type Joint } from '../engine/motion.js';
import { Printer, Download } from 'lucide-react';

type Value = number | null;
const show = (x: Value | undefined, n = 2) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(n));
const average = (values: Value[]) => mean(values.filter((v): v is number => v !== null));
const colors = ['#c3690e', '#00837d'];
function plot(x: Value[][], y: Value[][]) {
  const bounds = (rows: Value[][]) => {
    let lo = Infinity,
      hi = -Infinity;
    for (const row of rows)
      for (const v of row)
        if (v !== null) {
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
    if (!Number.isFinite(lo)) return [0, 1];
    return [lo, hi === lo ? lo + 1 : hi];
  };
  const [xmin, xmax] = bounds(x),
    [min, max] = bounds(y);
  const px = (v: number) => ((v - xmin) / (xmax - xmin)) * 800;
  const paths = y.map((row, j) => {
    let move = true,
      d = '';
    row.forEach((v, i) => {
      const t = x[j][i];
      if (v === null || t === null) {
        move = true;
        return;
      }
      d += (move ? 'M' : 'L') + px(t).toFixed(2) + ' ' + (110 - ((v - min) / (max - min)) * 100).toFixed(2);
      move = false;
    });
    return d;
  });
  return { paths, min, max, xmin, xmax, px };
}
function Plot({
  label,
  x,
  y,
  cursor,
  seek,
}: {
  label: string;
  x: Value[][];
  y: Value[][];
  cursor?: number;
  seek?: (t: number) => void;
}) {
  const graph = useMemo(() => plot(x, y), [x, y]);
  return (
    <div className="motion-plot">
      <div className="bar spread">
        <b>{label}</b>
        <small>
          {graph.paths.some(Boolean)
            ? show(graph.min, 1) + ' to ' + show(graph.max, 1)
            : 'Insufficient visible samples'}
        </small>
      </div>
      <svg
        viewBox="0 0 800 120"
        preserveAspectRatio="none"
        aria-label={label}
        style={{ width: '100%', height: 115, cursor: seek ? 'pointer' : 'default' }}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          seek?.(graph.xmin + ((e.clientX - r.left) / r.width) * (graph.xmax - graph.xmin));
        }}
      >
        {[10, 60, 110].map((y) => (
          <line key={y} x2={800} y1={y} y2={y} stroke="#dce7ed" />
        ))}
        {graph.paths.map((d, i) => (
          <path
            key={i}
            d={d}
            fill="none"
            stroke={colors[i]}
            strokeWidth="1.8"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {cursor != null && <line x1={graph.px(cursor)} x2={graph.px(cursor)} y2="120" stroke="#28455a" />}
      </svg>
      <div className="bar spread mono">
        <span>{show(graph.xmin, 1)}</span>
        <span>{cursor == null ? 'Horizontal displacement' : 'Time (s)'}</span>
        <span>{show(graph.xmax, 1)}</span>
      </div>
    </div>
  );
}

type Props = {
  frames: Frame[];
  idx: number;
  side: Side;
  sign: number;
  scale: number;
  joint: Joint;
  setJoint: (j: Joint) => void;
  metrics: ReturnType<typeof gait>;
  reviewed: boolean;
  sid: string;
  seek: (i: number) => void;
  sim: boolean;
  verified: boolean;
};
export function MotionPanel({
  frames,
  idx,
  side,
  sign,
  scale,
  joint,
  setJoint,
  metrics,
  reviewed,
  sid,
  seek,
  sim,
  verified,
}: Props) {
  const [ref, setRef] = useState('');
  const [refError, setRefError] = useState('');
  const rows = useMemo(
    () => sides.map((s) => motion(frames, s, sign, joint, scale)),
    [frames, sign, joint, scale],
  );
  const charts = useMemo(() => {
    const t = frames.map((f) => f.video_time_s);
    return {
      time: [t, t],
      angle: rows.map((r) => r.values),
      velocity: rows.map((r) => r.velocity),
      acceleration: rows.map((r) => r.acceleration),
      x: rows.map((r) => r.x),
      y: rows.map((r) => r.y),
    };
  }, [rows, frames]);
  const chosen = rows[sides.indexOf(side)];
  const reference = useMemo(() => {
    try {
      return ref ? referenceErrors(ref, chosen.values) : null;
    } catch {
      return null;
    }
  }, [ref, chosen]);
  const unit = scale ? 'm' : 'px';
  const t = frames[idx].video_time_s;
  const jump = (seconds: number) => seek(frames.findIndex((f) => f.video_time_s >= seconds));
  const cycles = metrics.cycles;
  const durations = cycles.map((c) => c.duration).sort((a, b) => a - b);
  const median = durations.length
    ? (durations[Math.floor(durations.length / 2)] + durations[Math.floor((durations.length - 1) / 2)]) / 2
    : null;
  const irregular =
    median && durations.length >= 5 ? cycles.filter((c) => Math.abs(c.duration - median) > 0.2 * median) : [];
  const conditions = [
    irregular.length
      ? 'Check cycle timing at frames ' +
        irregular.map((c) => c.start).join(', ') +
        ' (over 20% from clip median)'
      : null,
    metrics.contacts > 1 && metrics.steps.length < metrics.contacts - 1
      ? 'Review missing or non-alternating contacts'
      : null,
    frames[0].camera === 'moving'
      ? 'Camera movement detected · distances and walking speed withheld'
      : !scale
        ? 'Uncalibrated image coordinates'
        : 'Verified scale ' + scale + ' px/m',
    !verified ? 'Confirm a known bend before interpreting signed angles' : 'Bend direction confirmed',
    metrics.pairs < 3 ? 'Few matched steps · interpret asymmetry cautiously' : null,
    cycles.some((c) => c.off === null) ? 'Missing releases · incomplete phases excluded' : null,
    Math.min(...rows.map((r) => r.coverage)) < 80 ? 'Limited visibility · check occlusion and framing' : null,
  ].filter(Boolean);
  function csv() {
    const fields = [
      'values',
      'displacement',
      'velocity',
      'acceleration',
      'horizontal',
      'vertical',
      'x',
      'y',
      'distance',
      'speed',
      'linearAcceleration',
    ] as const;
    const names = [
      'angle_deg',
      'change_deg',
      'angular_velocity_deg_s',
      'angular_acceleration_deg_s2',
      'axis_horizontal_deg',
      'axis_vertical_deg',
      'dx_' + unit,
      'dy_' + unit,
      'displacement_' + unit,
      'speed_' + unit + '_s',
      'acceleration_' + unit + '_s2',
      'score',
      'source',
    ];
    const lines = [
      [
        'frame_index',
        'video_time_s',
        ...sides.flatMap((s) => names.map((n) => s + '_' + joint + '_' + n)),
      ].join(','),
    ];
    frames.forEach((f, i) =>
      lines.push(
        [
          i,
          f.video_time_s,
          ...rows.flatMap((r, j) => {
            const pt = f.points[sides[j] + '_' + joint];
            return [...fields.map((k) => r[k][i]), pt?.score, pt ? pt.source || 'pose' : 'missing'];
          }),
        ].join(','),
      ),
    );
    download(sid + '.' + joint + '.csv', lines.join('\n'));
  }
  return (
    <section className="panel stack motion-report">
      <div className="bar spread">
        <div>
          <div className="eyebrow">KneeSense · {sim ? 'Simulation' : 'Video estimates'}</div>
          <h2>
            {sid} · {joint} analysis
          </h2>
        </div>
        <div className="bar no-print">
          <select
            aria-label="Joint to analyze"
            value={joint}
            onChange={(e) => {
              setJoint(e.target.value as Joint);
              setRef('');
              setRefError('');
            }}
          >
            {jointNames.map((j) => (
              <option key={j} value={j}>
                {j[0].toUpperCase() + j.slice(1)}
              </option>
            ))}
          </select>
          <button onClick={csv}>
            <Download size={14} />
            Joint CSV
          </button>
          <button className="primary" onClick={() => window.print()}>
            <Printer size={14} />
            Print / Save PDF
          </button>
        </div>
      </div>
      <p>
        {frames.length} frames · {show(frames.at(-1)?.video_time_s)} seconds · {side} leg ·{' '}
        {sign === 1 ? 'Rightward' : 'Leftward'} · {reviewed ? 'User-labelled events' : 'Estimated events'}
      </p>
      <div className="motion-table">
        <table>
          <thead>
            <tr>
              {['Side', 'Visible', 'Min °', 'Max °', 'ROM °', 'Change °', '°/s', '°/s²'].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <th style={{ color: colors[i] }}>● {sides[i]}</th>
                {[
                  show(r.coverage, 1) + '%',
                  show(r.min, 1),
                  show(r.max, 1),
                  show(r.rom, 1),
                  show(r.displacement[idx], 1),
                  show(r.velocity[idx], 1),
                  show(r.acceleration[idx], 1),
                ].map((v, j) => (
                  <td key={j}>{v}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>
        Min, max and range use visible frames across the clip. Change and derivatives refer to frame {idx}.
        Positive knee angles indicate flexion. Hip and shoulder use the trunk as reference. Ankle uses the
        foot against a perpendicular shank reference. Elbow reports bend magnitude.
      </small>
      <div className="motion-charts">
        <Plot label={joint + ' angle (°)'} x={charts.time} y={charts.angle} cursor={t} seek={jump} />
        <Plot label={'Trajectory · vertical vs horizontal (' + unit + ')'} x={charts.x} y={charts.y} />
        <Plot label="Angular velocity (°/s)" x={charts.time} y={charts.velocity} cursor={t} seek={jump} />
        <Plot
          label="Angular acceleration (°/s²)"
          x={charts.time}
          y={charts.acceleration}
          cursor={t}
          seek={jump}
        />
      </div>
      <div className="tiles">
        {[
          ['Axis from horizontal', show(chosen.horizontal[idx], 1) + '°'],
          ['Axis from vertical', show(chosen.vertical[idx], 1) + '°'],
          ['Displacement', show(chosen.distance[idx]) + ' ' + unit],
          ['Linear speed', show(chosen.speed[idx]) + ' ' + unit + '/s'],
          ['Acceleration', show(chosen.linearAcceleration[idx]) + ' ' + unit + '/s²'],
        ].map(([k, v]) => (
          <div key={k} className="tile">
            <small>{k}</small>
            <b>{v.startsWith('—') ? '—' : v}</b>
          </div>
        ))}
      </div>
      <small>
        Axis follows the distal segment clockwise from right or down. Trajectories start at the first visible
        position. Camera motion affects pixel displacement. Derivatives use centred windows and omit gaps.
      </small>
      <h2>Gait cycles · {side} leg</h2>
      <div className="tiles">
        {[
          ['Steps · contacts', metrics.contacts],
          [
            'Left step time',
            show(mean(metrics.steps.filter((s) => s.side === 'left').map((s) => s.dt))) + ' s',
          ],
          [
            'Right step time',
            show(mean(metrics.steps.filter((s) => s.side === 'right').map((s) => s.dt))) + ' s',
          ],
          ['Stride time', show(metrics.stride) + ' s'],
          ['Cadence', show(metrics.cadence, 1) + ' steps/min'],
          ['Step-time asymmetry', show(metrics.asymmetry, 1) + '%'],
          ['Stride length', show(average(cycles.map((c) => c.length))) + ' m'],
          ['Walking speed', show(average(cycles.map((c) => c.speed))) + ' m/s'],
          ['Peak toe rise', show(average(cycles.map((c) => c.clearance)), 3) + ' m'],
        ].map(([k, v]) => (
          <div key={k} className="tile">
            <small>{k}</small>
            <b>{String(v).startsWith('—') ? '—' : v}</b>
          </div>
        ))}
      </div>
      <div className="motion-table">
        <table>
          <thead>
            <tr>
              {['Cycle', 'Stance / swing', 'Stance s', 'Swing s', 'Single s', 'Double s', 'Stride m'].map(
                (k) => (
                  <th key={k}>{k}</th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {cycles.map((c) => (
              <tr key={c.start}>
                <td>
                  <button onClick={() => seek(c.start)}>
                    {c.start}–{c.end}
                  </button>
                </td>
                <td>
                  {c.stance === null ? (
                    '—'
                  ) : (
                    <div className="phase">
                      <div style={{ width: (100 * c.stance) / c.duration + '%' }} />
                      {show((100 * c.stance) / c.duration, 0)}%
                    </div>
                  )}
                </td>
                {[c.stance, c.swing, c.single, c.double, c.length].map((v, j) => (
                  <td key={j}>{show(v)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!cycles.length && <p>No complete same-foot cycles. Review the contact frames.</p>}
      <small>
        Stance is teal. Swing is blue. Toe rise is measured from the toe at release and approximates clearance
        on level ground. Positive step-time asymmetry means longer steps in time on the left. Review
        differences across repeated walks before interpretation.
      </small>
      {conditions.length > 0 && <div className="warn">{conditions.join(' · ')}</div>}
      <div className="bar no-print">
        <label className="btn">
          Compare reference CSV
          <input
            hidden
            type="file"
            accept=".csv,.txt"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                const data = await file.text();
                referenceErrors(data, chosen.values);
                setRef(data);
                setRefError('');
              } catch (err: any) {
                setRef('');
                setRefError(err.message);
              }
              e.target.value = '';
            }}
          />
        </label>
        <small>
          Kinovea or manual labels · frame_index,angle_deg · zero-based frames, same sign convention
        </small>
      </div>
      {refError && <p role="alert">{refError}</p>}
      {reference && (
        <p>
          Reference comparison · {reference.count} frames · bias {show(reference.bias)}° · MAE{' '}
          {show(reference.mae)}° · RMSE {show(reference.rmse)}°
        </p>
      )}
    </section>
  );
}
