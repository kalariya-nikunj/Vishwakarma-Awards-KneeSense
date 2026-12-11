export type Side = 'left' | 'right';
export type Point = { x_px: number; y_px: number; score?: number; source?: 'manual' | 'flow' };
export type Frame = {
  ambiguous?: boolean;
  camera?: 'moving' | 'check' | 'unknown';
  frame_index: number;
  video_time_s: number;
  points: Record<string, Point | null>;
};
export type EventLabel = { i: number; side: Side; kind: 'IC' | 'FO' };
export const sides: Side[] = ['left', 'right'];
export const podKeys = ['thigh_pod_proximal', 'thigh_pod_distal', 'shank_pod_proximal', 'shank_pod_distal'];
export const shoeKeys = ['left_heel', 'left_toe', 'right_heel', 'right_toe'];
export const joints = ['hip', 'knee', 'ankle'];
export const mean = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

export function direction(a: Point | null, b: Point | null) {
  if (!a || !b || Math.hypot(a.x_px - b.x_px, a.y_px - b.y_px) < 2) return null;
  return (Math.atan2(b.y_px - a.y_px, b.x_px - a.x_px) * 180) / Math.PI;
}
export function angle(f: Frame, side: Side, sign: number) {
  const p = f.points;
  const thigh = direction(p[side + '_hip'], p[side + '_knee']);
  const shank = direction(p[side + '_knee'], p[side + '_ankle']);
  if (thigh === null || shank === null) return null;
  return sign * (((shank - thigh + 540) % 360) - 180);
}
function pixel(p: Point | null) {
  return p ? { x_px: p.x_px, y_px: p.y_px } : null;
}
export function markerFile(frames: Frame[], side: Side) {
  return frames.map(({ frame_index, video_time_s, points: p }) => ({
    frame_index,
    video_time_s,
    points: Object.fromEntries(
      [...joints, ...shoeKeys, ...podKeys].map((key) => [
        key,
        pixel(p[joints.includes(key) ? side + '_' + key : key]),
      ]),
    ),
  }));
}

// Kinematic contact proxies in the walking direction, relative to the ipsilateral hip.
export function candidates(frames: Frame[], sign: number) {
  const peaks: EventLabel[] = [];
  for (const side of sides) {
    for (const kind of ['IC', 'FO'] as const) {
      const lengths = frames
        .flatMap(({ points: p }) => {
          const hip = p[side + '_hip'],
            knee = p[side + '_knee'];
          return hip && knee ? [Math.hypot(knee.x_px - hip.x_px, knee.y_px - hip.y_px)] : [];
        })
        .sort((a, b) => a - b);
      const length = lengths[Math.floor(lengths.length / 2)];
      if (!length || length < 12) continue;
      const signal = frames.map(({ points: p }) => {
        const foot = p[side + (kind === 'IC' ? '_heel' : '_toe')],
          hip = p[side + '_hip'],
          knee = p[side + '_knee'];
        if (!foot || !hip || !knee) return null;

        if (length < 12) return null;
        return ((kind === 'IC' ? 1 : -1) * sign * (foot.x_px - hip.x_px)) / length;
      });
      const options: { i: number; prominence: number }[] = [];
      for (let i = 1; i < frames.length - 1; i++) {
        const t = frames[i].video_time_s;
        let a = i,
          b = i;
        while (a > 0 && t - frames[a].video_time_s < 0.24) a--;
        while (b < frames.length - 1 && frames[b].video_time_s - t < 0.24) b++;
        const peak = signal[i];
        if (
          peak === null ||
          peak < (kind === 'IC' ? 0.1 : 0) ||
          t - frames[a].video_time_s < 0.1 ||
          frames[b].video_time_s - t < 0.1
        )
          continue;
        const before = signal.slice(a, i).filter((x): x is number => x !== null);
        const after = signal.slice(i + 1, b + 1).filter((x): x is number => x !== null);
        if (
          Math.min(before.length, after.length) < 2 ||
          before.length < 0.45 * (i - a) ||
          after.length < 0.45 * (b - i)
        )
          continue;
        const values = [...before, peak, ...after];
        if (peak !== Math.max(...values)) continue;
        const prominence = peak - Math.max(Math.min(...before), Math.min(...after));
        if (prominence > 0.055) options.push({ i, prominence });
      }
      const accepted: number[] = [];
      for (const { i } of options.sort((a, b) => b.prominence - a.prominence)) {
        if (accepted.some((k) => Math.abs(frames[k].video_time_s - frames[i].video_time_s) < 0.55)) continue;
        accepted.push(i);
        peaks.push({ side, i, kind });
      }
    }
  }
  return peaks.sort((a, b) => a.i - b.i);
}

export function gait(frames: Frame[], events: EventLabel[], side: Side, scale: number) {
  const ordered = [...events].sort((a, b) => a.i - b.i);
  const time = (e: EventLabel) => frames[e.i].video_time_s;
  const land = ordered.filter((e) => e.kind === 'IC');
  const steps: { side: Side; dt: number; length: number | null; i: number }[] = [];
  let pairs = 0;
  const matches: { left: number; right: number }[] = [];
  let prior: (typeof steps)[number] | undefined;
  for (let k = 1; k < land.length; k++) {
    const e = land[k],
      prev = land[k - 1],
      dt = time(e) - time(prev);
    if (prev.side === e.side || dt < 0.18 || dt > 1.5) {
      prior = undefined;
      continue;
    }
    const { left_heel: l, right_heel: r } = frames[e.i].points;
    const length = scale > 0 && l && r ? Math.abs(l.x_px - r.x_px) / scale : null;
    const step = { side: e.side, dt, length, i: e.i };
    steps.push(step);
    if (prior && prior.side !== step.side) {
      matches.push(step.side === 'left' ? { left: dt, right: prior.dt } : { left: prior.dt, right: dt });
      pairs++;
      prior = undefined;
    } else prior = step;
  }
  const left = mean(matches.map((m) => m.left)),
    right = mean(matches.map((m) => m.right));
  const strides = land.filter((e) => e.side === side);
  const cycles: {
    start: number;
    end: number;
    support: number | null;
    duration: number;
    off: number | null;
    stance: number | null;
    swing: number | null;
    single: number | null;
    double: number | null;
    length: number | null;
    speed: number | null;
    clearance: number | null;
  }[] = [];
  for (let k = 1; k < strides.length; k++) {
    const a = strides[k - 1],
      b = strides[k],
      duration = time(b) - time(a);
    if (duration < 0.45 || duration > 3) continue;
    const between = ordered.filter((e) => e.i > a.i && e.i < b.i);
    const [release, other, finalOff] = between;
    const valid =
      between.length === 3 &&
      release.side !== side &&
      release.kind === 'FO' &&
      other.side !== side &&
      other.kind === 'IC' &&
      finalOff.side === side &&
      finalOff.kind === 'FO' &&
      release.i < other.i &&
      other.i < finalOff.i;
    const offs = between.filter((e) => e.side === side && e.kind === 'FO');
    const off = offs.length === 1 ? offs[0] : null;
    const stance = off ? time(off) - time(a) : null;
    const double = valid ? time(release) - time(a) + time(between[2]) - time(other) : null;
    const heel = side + '_heel',
      toe = side + '_toe';
    const first = frames[a.i].points[heel],
      last = frames[b.i].points[heel];
    const length = scale > 0 && first && last ? Math.abs(first.x_px - last.x_px) / scale : null;
    const toePath = off ? frames.slice(off.i, b.i + 1).map((f) => f.points[toe]?.y_px) : [];
    const clearance =
      scale > 0 && toePath.length > 1 && toePath.every((v) => v !== undefined)
        ? Math.max(0, (toePath[0]! - Math.min(...(toePath as number[]))) / scale)
        : null;
    cycles.push({
      off: off?.i ?? null,
      stance,
      swing: stance === null ? null : duration - stance,
      single: double !== null && stance !== null ? stance - double : null,
      double,
      length,
      speed: length === null ? null : length / duration,
      clearance,
      start: a.i,
      end: b.i,
      duration,
      support: valid ? (100 * (time(release) - time(a) + time(finalOff) - time(other))) / duration : null,
    });
  }
  const stride = mean(cycles.map((c) => c.duration));
  return {
    contacts: land.length,
    steps,
    cycles,
    pairs,
    asymmetry: left && right ? (200 * (left - right)) / (left + right) : null,
    stride,
    cadence: stride ? 120 / stride : null,
  };
}

export function download(name: string, value: unknown) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([typeof value === 'string' ? value : JSON.stringify(value, null, 2)], {
      type: name.endsWith('.csv') ? 'text/csv' : 'application/json',
    }),
  );
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Only reviewed contact labels contribute to the v1 bilateral measurement rows.
export function bilateralRows(session_id: string, metrics: ReturnType<typeof gait>) {
  const common = { source: 'bilateral_video', session_id, n_strides: 0, flags: [] };
  const rows: Record<string, unknown>[] = [];
  metrics.steps.forEach((step, i) => {
    const stepRow = { ...common, scope: 'step', step_index: i + 1 };
    rows.push({ ...stepRow, name: step.side + '_step_time_s', value: step.dt, unit: 's' });
    rows.push({
      ...stepRow,
      name: step.side + '_step_length_m',
      value: step.length,
      unit: 'm',
      flags: step.length === null ? ['missing_scale_or_heel'] : [],
    });
  });
  rows.push({
    ...common,
    scope: 'pass',
    name: 'step_time_asymmetry_pct',
    value: metrics.asymmetry,
    unit: '%',
    n_step_pairs: metrics.pairs,
    flags: metrics.pairs ? [] : ['missing_matched_steps'],
  });
  metrics.cycles.forEach((c, i) =>
    rows.push({
      ...common,
      scope: 'stride',
      stride_index: i + 1,
      name: 'double_support_pct',
      value: c.support,
      unit: '%',
      n_strides: c.support === null ? 0 : 1,
      flags: c.support === null ? ['missing_bilateral_events'] : [],
    }),
  );
  return rows;
}
