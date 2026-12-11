import { describe, it, expect } from 'vitest';
import { angle, gait, markerFile, type Frame } from '../src/engine/video';

const frames: Frame[] = Array.from({ length: 121 }, (_, i) => ({
  frame_index: i,
  video_time_s: i / 100,
  points: {
    right_hip: { x_px: 40, y_px: 10 },
    right_knee: { x_px: 40, y_px: 50 },
    right_ankle: { x_px: 20, y_px: 70 },
    right_heel: { x_px: 10, y_px: 100 },
    left_heel: { x_px: 60, y_px: 100 },
  },
}));
describe('Side-view measurements', () => {
  it('retains signed bends and missing observations', () => {
    expect(angle(frames[0], 'right', 1)).toBeCloseTo(45);
    expect(angle(frames[0], 'right', -1)).toBeCloseTo(-45);
    expect(angle(frames[0], 'left', 1)).toBeNull();
    expect(markerFile(frames, 'left')[0].points.hip).toBeNull();
  });
  it('distinguishes contacts, releases, calibration and step pairs', () => {
    const metrics = gait(
      frames,
      [
        { side: 'right', kind: 'IC', i: 0 },
        { side: 'left', kind: 'FO', i: 10 },
        { side: 'left', kind: 'IC', i: 55 },
        { side: 'right', kind: 'FO', i: 65 },
        { side: 'right', kind: 'IC', i: 100 },
      ],
      'right',
      100,
    );
    expect(metrics.steps[0].length).toBe(0.5);
    expect(metrics.cadence).toBeCloseTo(120);
    expect(metrics.cycles[0].support).toBeCloseTo(20);
    expect(metrics.asymmetry).toBeCloseTo(20);
    expect(metrics.pairs).toBe(1);
  });
});

import { derivatives, motion, referenceErrors } from '../src/engine/motion';
describe('Video kinematics', () => {
  it('differentiates a quadratic in elapsed seconds and leaves gaps missing', () => {
    const values: (number | null)[] = frames.map((f) => 3 * f.video_time_s ** 2);
    const { velocity, acceleration } = derivatives(frames, values);
    expect(velocity[50]).toBeCloseTo(3);
    expect(acceleration[50]).toBeCloseTo(6);
    values[49] = null;
    expect(derivatives(frames, values).velocity[50]).toBeNull();
    expect(acceleration[0]).toBeNull();
  });
  it('compares only matched reference frames', () => {
    const ref = referenceErrors('frame_index,angle_deg\n0,15\n1,12\n2,20', [12, null, 23]);
    expect(ref).toEqual({ count: 2, bias: 0, mae: 3, rmse: 3 });
  });
  it('converts pixels using calibrated scale and preserves missing distal joints', () => {
    const line = frames.map((f, i) => ({
      ...f,
      points: { ...f.points, right_knee: { x_px: 40 + i, y_px: 50 } },
    }));
    const series = motion(line, 'right', 1, 'knee', 100);
    expect(series.speed[20]).toBeCloseTo(1);
    expect(series.distance[20]).toBeCloseTo(0.2);
    expect(motion(line, 'right', 1, 'ankle', 0).values[0]).toBeNull();
  });
});
