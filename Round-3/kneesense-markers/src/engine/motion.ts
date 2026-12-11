import { direction, angle, type Frame, type Side, mean } from './video.js';

export const jointNames = ['knee', 'hip', 'ankle', 'elbow', 'shoulder'] as const;
export type Joint = (typeof jointNames)[number];
type Value = number | null;
const wrap = (deg: number) => ((deg + 540) % 360) - 180;
export function jointAngle(f: Frame, s: Side, sign: number, joint: Joint): Value {
  const get = (key: string) => f.points[s + '_' + key];
  const segment = (a: string, b: string) => direction(get(a), get(b));
  if (joint === 'knee') return angle(f, s, sign);
  const trunk = segment('shoulder', 'hip'),
    arm = segment('shoulder', 'elbow');
  const thigh = segment('hip', 'knee'),
    shank = segment('knee', 'ankle');
  const foot = segment('heel', 'toe'),
    forearm = segment('elbow', 'wrist');
  if (joint === 'ankle') return shank === null || foot === null ? null : wrap(sign * (shank - foot) - 90);
  if (joint === 'elbow') return arm === null || forearm === null ? null : Math.abs(wrap(arm - forearm));
  const distal = joint === 'hip' ? thigh : arm;
  return trunk === null || distal === null ? null : wrap(sign * (trunk - distal));
}

// Use a centred physical-time baseline and the actual nonuniform sample intervals.
export function derivatives(frames: Frame[], values: Value[]) {
  const velocity: Value[] = Array(values.length).fill(null),
    acceleration: Value[] = velocity.slice();
  for (let i = 1; i < frames.length - 1; i++) {
    const t = frames[i].video_time_s;
    let a = i,
      b = i;
    while (
      a > 0 &&
      t - frames[a].video_time_s < 0.075 &&
      values[a - 1] != null &&
      frames[a].video_time_s - frames[a - 1].video_time_s < 0.105
    )
      a--;
    while (
      b < frames.length - 1 &&
      frames[b].video_time_s - t < 0.075 &&
      values[b + 1] != null &&
      frames[b + 1].video_time_s - frames[b].video_time_s < 0.105
    )
      b++;
    const l = t - frames[a].video_time_s,
      r = frames[b].video_time_s - t;
    if (l < 0.06 || r < 0.06 || values[i] == null) continue;
    const left = (values[i]! - values[a]!) / l,
      right = (values[b]! - values[i]!) / r;
    velocity[i] = (r * left + l * right) / (l + r);
    acceleration[i] = (2 * (right - left)) / (l + r);
  }
  return { velocity, acceleration };
}
export function motion(frames: Frame[], s: Side, sign: number, joint: Joint, scale: number) {
  const values = frames.map((f) => jointAngle(f, s, sign, joint));
  const valid = values.filter((v): v is number => v !== null);
  const min = valid.length ? valid.reduce((a, b) => Math.min(a, b)) : null;
  const max = valid.length ? valid.reduce((a, b) => Math.max(a, b)) : null;
  const rom = min === null || max === null ? null : max - min;
  const positions = frames.map((f) => f.points[s + '_' + joint]);
  const origin = positions.find(Boolean);
  const x = positions.map((p) => (p && origin ? (p.x_px - origin.x_px) / (scale || 1) : null));
  const y = positions.map((p) => (p && origin ? (origin.y_px - p.y_px) / (scale || 1) : null));
  const dx = derivatives(frames, x),
    dy = derivatives(frames, y);
  function magnitude(a: Value[], b: Value[]) {
    return a.map((v, i) => (v === null || b[i] === null ? null : Math.hypot(v, b[i]!)));
  }
  const end = { hip: 'knee', knee: 'ankle', ankle: 'toe', shoulder: 'elbow', elbow: 'wrist' }[joint];
  const horizontal = positions.map((p, i) => direction(p, frames[i].points[s + '_' + end]));
  return {
    values,
    min,
    max,
    rom,
    coverage: (100 * valid.length) / frames.length,
    x,
    y,
    displacement: values.map((v) => (v === null ? null : v - valid[0])),
    horizontal,
    vertical: horizontal.map((v) => (v === null ? null : wrap(v - 90))),
    ...derivatives(frames, values),
    distance: magnitude(x, y),
    speed: magnitude(dx.velocity, dy.velocity),
    linearAcceleration: magnitude(dx.acceleration, dy.acceleration),
  };
}

export function referenceErrors(text: string, values: Value[]) {
  const lines = text.trim().split(/\r?\n/);
  if (!/^frame_index[,;\t]angle_deg$/i.test(lines.shift()?.trim() || ''))
    throw Error('Use frame_index,angle_deg as the first row.');
  const pairs = new Map<number, number>();
  for (const line of lines) {
    const cells = line.split(/[,;\t]/);
    const [i, v] = cells.map(Number);
    if (
      cells.length !== 2 ||
      cells.some((x) => !x.trim()) ||
      !Number.isInteger(i) ||
      i < 0 ||
      i >= values.length ||
      !Number.isFinite(v) ||
      pairs.has(i)
    )
      throw Error('Check missing, repeated or invalid reference frames.');
    pairs.set(i, v);
  }
  const diffs = [...pairs].flatMap(([i, v]) => (values[i] === null ? [] : [values[i]! - v]));
  if (!diffs.length) throw Error('No matched visible angles.');
  return {
    count: diffs.length,
    bias: mean(diffs)!,
    mae: mean(diffs.map(Math.abs))!,
    rmse: Math.sqrt(mean(diffs.map((x) => x * x))!),
  };
}
