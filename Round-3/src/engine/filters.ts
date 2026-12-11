// Digital signal conditioning filters for IMU and FSR signals

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function applyBiquad(input: number[], c: BiquadCoeffs): number[] {
  const n = input.length;
  if (n === 0) return [];
  const out = new Array<number>(n);
  let x1 = input[0];
  let x2 = input[0];
  let y1 = input[0];
  let y2 = input[0];
  for (let i = 0; i < n; i++) {
    const x0 = Number.isFinite(input[i]) ? input[i] : x1;
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

function designLowpassBiquad(cutoffHz: number, sampleRateHz: number): BiquadCoeffs {
  const fc = Math.max(0.05, Math.min(cutoffHz, sampleRateHz * 0.45));
  const k = Math.tan((Math.PI * fc) / sampleRateHz);
  const norm = 1 / (1 + Math.SQRT2 * k + k * k);
  const b0 = k * k * norm;
  const b1 = 2 * b0;
  const b2 = b0;
  const a1 = 2 * (k * k - 1) * norm;
  const a2 = (1 - Math.SQRT2 * k + k * k) * norm;
  return { b0, b1, b2, a1, a2 };
}

function designHighpassBiquad(cutoffHz: number, sampleRateHz: number): BiquadCoeffs {
  const fc = Math.max(0.02, Math.min(cutoffHz, sampleRateHz * 0.45));
  const k = Math.tan((Math.PI * fc) / sampleRateHz);
  const norm = 1 / (1 + Math.SQRT2 * k + k * k);
  const b0 = norm;
  const b1 = -2 * norm;
  const b2 = norm;
  const a1 = 2 * (k * k - 1) * norm;
  const a2 = (1 - Math.SQRT2 * k + k * k) * norm;
  return { b0, b1, b2, a1, a2 };
}

function filtfilt(input: number[], coeffs: BiquadCoeffs): number[] {
  if (input.length < 4) return [...input];
  const forward = applyBiquad(input, coeffs);
  const reversed = forward.slice().reverse();
  const backward = applyBiquad(reversed, coeffs);
  return backward.reverse();
}

/**
 * Zero-phase 2nd-order Butterworth bandpass filter (default 0.3–5 Hz for walking gait cadence/events).
 */
export function butterworthBandpass(
  signal: number[],
  sampleRateHz: number,
  lowCutHz = 0.3,
  highCutHz = 5.0
): number[] {
  if (signal.length < 6 || sampleRateHz <= 0) return [...signal];
  const hp = designHighpassBiquad(lowCutHz, sampleRateHz);
  const lp = designLowpassBiquad(highCutHz, sampleRateHz);
  const afterHp = filtfilt(signal, hp);
  return filtfilt(afterHp, lp);
}

export function butterworthLowpass(
  signal: number[],
  sampleRateHz: number,
  cutoffHz = 6.0
): number[] {
  if (signal.length < 6 || sampleRateHz <= 0) return [...signal];
  const lp = designLowpassBiquad(cutoffHz, sampleRateHz);
  return filtfilt(signal, lp);
}

/**
 * Adaptive weighted sliding filter for plantar FSR force/voltage signals.
 * Increases neighbor smoothing weights during quiet/gradual segments and reduces smoothing
 * during steep foot-contact transitions or sharp pressure peaks to preserve gait event timing.
 */
export function adaptiveWeightedSlidingFilter(
  signal: number[],
  halfWindow = 3,
  edgeSensitivity = 1.8
): number[] {
  const n = signal.length;
  if (n < 3) return [...signal];

  // Compute robust local gradient scale (median absolute first difference)
  const diffs: number[] = [];
  for (let i = 1; i < n; i++) {
    const d = Math.abs(signal[i] - signal[i - 1]);
    if (Number.isFinite(d)) diffs.push(d);
  }
  diffs.sort((a, b) => a - b);
  const medianDiff = diffs.length > 0 ? diffs[Math.floor(diffs.length * 0.5)] : 0;
  const maxVal = Math.max(...signal.map((v) => (Number.isFinite(v) ? Math.abs(v) : 0)), 1e-6);
  const refSlope = Math.max(medianDiff * 2.5, maxVal * 0.025, 1e-4);

  const out = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const center = Number.isFinite(signal[i]) ? signal[i] : 0;
    const prev = i > 0 ? signal[i - 1] : center;
    const next = i < n - 1 ? signal[i + 1] : center;
    const localSlope = Math.max(Math.abs(center - prev), Math.abs(next - center));

    // Normalized transition activity in [0, inf); large values indicate contact/lift edge or peak
    const activity = localSlope / refSlope;
    // Neighbor decay factor shrinks rapidly on abrupt transitions, preserving peak amplitude & steep edges
    const neighborAlpha = 1 / (1 + Math.pow(activity * edgeSensitivity, 2));

    let weightedSum = center;
    let weightTotal = 1.0;

    for (let offset = -halfWindow; offset <= halfWindow; offset++) {
      if (offset === 0) continue;
      const idx = i + offset;
      if (idx < 0 || idx >= n) continue;
      const val = signal[idx];
      if (!Number.isFinite(val)) continue;
      const spatialW = Math.exp(-(offset * offset) / (2 * Math.pow(halfWindow * 0.65, 2)));
      const ampW = Math.exp(-Math.pow((val - center) / (refSlope * 2.0), 2));
      const w = neighborAlpha * spatialW * ampW;
      weightedSum += w * val;
      weightTotal += w;
    }

    out[i] = weightedSum / weightTotal;
  }

  return out;
}
