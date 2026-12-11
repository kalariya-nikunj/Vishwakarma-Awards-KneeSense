import type {
  FsrCalibrationCurve,
  FsrCalibrationPoint,
  FsrChannelConfig,
  FsrChannelSummary,
  FsrLocation,
  PressureSummary,
  SynchronizedFrame
} from '../types/kneesense';
import { adaptiveWeightedSlidingFilter } from './filters';

const HEEL_LOCATIONS = new Set<FsrLocation>(['heel', 'medial_heel', 'lateral_heel']);
const FOREFOOT_LOCATIONS = new Set<FsrLocation>([
  'forefoot',
  'first_metatarsal',
  'metatarsal_2_3',
  'metatarsal_4_5',
  'toe'
]);
const MEDIAL_LOCATIONS = new Set<FsrLocation>([
  'medial_heel',
  'medial_midfoot',
  'first_metatarsal',
  'toe'
]);
const LATERAL_LOCATIONS = new Set<FsrLocation>([
  'lateral_heel',
  'lateral_midfoot',
  'metatarsal_4_5'
]);

/**
 * Fit a linear or quadratic calibration curve mapping FSR voltage (V) -> reference load (N).
 * Evaluates R^2, Adjusted R^2, RMSE (N), and repeat-trial hysteresis %.
 */
export function fitFsrCalibrationCurve(
  channelId: string,
  points: FsrCalibrationPoint[],
  modelType: 'linear' | 'quadratic' = 'linear',
  surfaceType: 'flexible_insole' | 'rigid_bench' = 'flexible_insole',
  contactAreaCm2?: number
): FsrCalibrationCurve {
  const valid = points.filter((p) => Number.isFinite(p.loadN) && Number.isFinite(p.voltageV));
  const n = valid.length;
  if (n < 2) {
    throw new Error('At least 2 calibration load points are required to fit an FSR model.');
  }

  const xs = valid.map((p) => p.voltageV);
  const ys = valid.map((p) => p.loadN);
  const meanY = ys.reduce((s, y) => s + y, 0) / n;

  let coefficients: number[];
  let paramCount: number;

  if (modelType === 'quadratic' && n >= 4) {
    // Normal equations for y = a*x^2 + b*x + c via Gaussian elimination
    let s0 = n,
      s1 = 0,
      s2 = 0,
      s3 = 0,
      s4 = 0;
    let t0 = 0,
      t1 = 0,
      t2 = 0;
    for (let i = 0; i < n; i++) {
      const x = xs[i];
      const y = ys[i];
      const x2 = x * x;
      s1 += x;
      s2 += x2;
      s3 += x2 * x;
      s4 += x2 * x2;
      t0 += y;
      t1 += x * y;
      t2 += x2 * y;
    }
    const mat = [
      [s4, s3, s2, t2],
      [s3, s2, s1, t1],
      [s2, s1, s0, t0]
    ];
    for (let col = 0; col < 3; col++) {
      let pivot = col;
      for (let r = col + 1; r < 3; r++) {
        if (Math.abs(mat[r][col]) > Math.abs(mat[pivot][col])) pivot = r;
      }
      [mat[col], mat[pivot]] = [mat[pivot], mat[col]];
      const div = Math.abs(mat[col][col]) > 1e-12 ? mat[col][col] : 1e-12;
      for (let c = col; c < 4; c++) mat[col][c] /= div;
      for (let r = 0; r < 3; r++) {
        if (r === col) continue;
        const factor = mat[r][col];
        for (let c = col; c < 4; c++) mat[r][c] -= factor * mat[col][c];
      }
    }
    coefficients = [mat[0][3], mat[1][3], mat[2][3]];
    paramCount = 2;
  } else {
    const meanX = xs.reduce((s, x) => s + x, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i] - meanX) * (ys[i] - meanY);
      den += (xs[i] - meanX) * (xs[i] - meanX);
    }
    const a = den > 1e-12 ? num / den : 0;
    const b = meanY - a * meanX;
    coefficients = [a, b];
    paramCount = 1;
    modelType = 'linear';
  }

  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i];
    const pred =
      modelType === 'quadratic'
        ? coefficients[0] * x * x + coefficients[1] * x + coefficients[2]
        : coefficients[0] * x + coefficients[1];
    ssRes += (ys[i] - pred) ** 2;
    ssTot += (ys[i] - meanY) ** 2;
  }

  const rSquared = ssTot > 1e-12 ? Math.max(0, 1 - ssRes / ssTot) : 1;
  const adjustedRSquared =
    n > paramCount + 1 ? Math.max(0, 1 - ((1 - rSquared) * (n - 1)) / (n - paramCount - 1)) : rSquared;
  const rmseN = Math.sqrt(ssRes / n);

  // Estimate repeatability/hysteresis spread across repeated identical loads
  const byLoad = new Map<number, number[]>();
  for (const p of valid) {
    const key = Math.round(p.loadN * 10) / 10;
    const list = byLoad.get(key) ?? [];
    list.push(p.voltageV);
    byLoad.set(key, list);
  }
  const maxV = Math.max(...xs, 0.001);
  const minV = Math.min(...xs);
  const spanV = Math.max(maxV - minV, 0.001);
  let maxSpreadPct = 0;
  for (const list of byLoad.values()) {
    if (list.length >= 2) {
      const spread = (Math.max(...list) - Math.min(...list)) / spanV;
      maxSpreadPct = Math.max(maxSpreadPct, spread * 100);
    }
  }

  const zeroPoints = valid.filter((p) => p.loadN <= 0.01);
  const baselineVoltageV =
    zeroPoints.length > 0
      ? zeroPoints.reduce((s, p) => s + p.voltageV, 0) / zeroPoints.length
      : minV;

  return {
    channelId,
    modelType,
    coefficients: coefficients.map((c) => Number(c.toFixed(6))),
    baselineVoltageV: Number(baselineVoltageV.toFixed(4)),
    maxVoltageV: Number(maxV.toFixed(4)),
    rSquared: Number(rSquared.toFixed(5)),
    adjustedRSquared: Number(adjustedRSquared.toFixed(5)),
    rmseN: Number(rmseN.toFixed(3)),
    hysteresisPct: Number(maxSpreadPct.toFixed(2)),
    surfaceType,
    contactAreaCm2: contactAreaCm2 && contactAreaCm2 > 0 ? contactAreaCm2 : undefined,
    calibratedAt: new Date().toISOString(),
    points: valid
  };
}

/**
 * Analyze configured FSR channels using adaptive weighted sliding filtering and trapezoidal integration.
 * Never reports kPa unless a valid contact area and force calibration exist.
 */
export function analyzePlantarPressure(
  frames: SynchronizedFrame[],
  fsrConfigs: FsrChannelConfig[],
  sampleRateHz: number,
  contactThresholdN = 8.0
): PressureSummary {
  const enabledConfigs = fsrConfigs.filter((c) => c.enabled);
  const dt = 1 / Math.max(10, sampleRateHz);

  if (enabledConfigs.length === 0 || frames.length < 5) {
    return {
      available: false,
      qualityStatus: 'WITHHELD',
      configuredChannelCount: enabledConfigs.length,
      calibratedChannelCount: 0,
      compatibleUnitsForContribution: false,
      channels: [],
      heelVsForefootRatio: {
        left: null,
        right: null,
        available: false,
        note: 'No active FSR channels configured or recorded.'
      },
      medialVsLateralRatio: {
        left: null,
        right: null,
        available: false,
        note: 'No medial/lateral FSR pair configured.'
      },
      bilateralLoadSymmetryPct: null,
      waveforms: [],
      disclaimer:
        'Plantar FSR signals measure foot-insole interface force/load only and must not be interpreted as direct internal knee joint contact force.'
    };
  }

  const rawSeriesByChannel: Record<string, number[]> = {};
  const filteredSeriesByChannel: Record<string, number[]> = {};
  const channels: FsrChannelSummary[] = [];

  let anyDataFound = false;

  for (const cfg of enabledConfigs) {
    const rawV = frames.map((f) => f.fsrRaw[cfg.channelId] ?? NaN);
    const hasSamples = rawV.some((v) => Number.isFinite(v));
    if (!hasSamples) continue;
    anyDataFound = true;

    const cleanRawV = rawV.map((v) => (Number.isFinite(v) ? v : 0));
    const calibrated = Boolean(cfg.calibration && cfg.calibration.coefficients.length >= 2);

    const activeSeries = calibrated
      ? frames.map((f) => {
          const val = f.fsrForceN[cfg.channelId];
          return val !== null && val !== undefined && Number.isFinite(val) ? val : 0;
        })
      : cleanRawV;

    const filteredSeries = adaptiveWeightedSlidingFilter(activeSeries, 3, 1.8);
    rawSeriesByChannel[cfg.channelId] = activeSeries;
    filteredSeriesByChannel[cfg.channelId] = filteredSeries;

    const maxRefV = cfg.adcRefVoltage * 0.98;
    const saturatedSamples = cleanRawV.filter((v) => v >= maxRefV).length;
    const rawPeakV = Math.max(...cleanRawV);
    const rawMeanV = cleanRawV.reduce((s, v) => s + v, 0) / cleanRawV.length;

    let rawImpulseVs = 0;
    for (let i = 0; i < cleanRawV.length - 1; i++) {
      rawImpulseVs += ((cleanRawV[i] + cleanRawV[i + 1]) * 0.5) * dt;
    }

    let peakForceN: number | null = null;
    let meanLoadN: number | null = null;
    let impulseNs: number | null = null;
    let peakPressureKpa: number | null = null;
    let contactSamples = 0;

    if (calibrated) {
      peakForceN = Math.max(...filteredSeries);
      meanLoadN = filteredSeries.reduce((s, v) => s + v, 0) / filteredSeries.length;
      let imp = 0;
      for (let i = 0; i < filteredSeries.length - 1; i++) {
        imp += ((filteredSeries[i] + filteredSeries[i + 1]) * 0.5) * dt;
      }
      impulseNs = imp;
      contactSamples = filteredSeries.filter((v) => v >= contactThresholdN).length;

      const areaCm2 = cfg.contactAreaCm2 ?? cfg.calibration?.contactAreaCm2;
      if (areaCm2 && areaCm2 > 0) {
        // 1 N / cm^2 = 10 kPa
        peakPressureKpa = Number(((peakForceN / areaCm2) * 10).toFixed(2));
      }
    } else {
      const vThresh = Math.max(0.15, rawPeakV * 0.15);
      contactSamples = filteredSeries.filter((v) => v >= vThresh).length;
    }

    const minV = Math.min(...cleanRawV);
    const flatline = rawPeakV - minV < 0.015;
    const healthStatus: FsrChannelSummary['healthStatus'] = flatline
      ? 'FLATLINE'
      : saturatedSamples > cleanRawV.length * 0.05
        ? 'SATURATED'
        : calibrated
          ? 'GOOD'
          : 'UNCALIBRATED';

    const contactDurationS = contactSamples * dt;
    const totalDurationS = Math.max(dt, frames.length * dt);

    channels.push({
      channelId: cfg.channelId,
      label: cfg.label,
      foot: cfg.foot,
      location: cfg.location,
      calibrated,
      unit: calibrated ? 'N' : 'V',
      pressureAvailable: peakPressureKpa !== null,
      peakForceN: peakForceN !== null ? Number(peakForceN.toFixed(2)) : null,
      peakPressureKpa,
      meanLoadN: meanLoadN !== null ? Number(meanLoadN.toFixed(2)) : null,
      impulseNs: impulseNs !== null ? Number(impulseNs.toFixed(2)) : null,
      rawPeakV: Number(rawPeakV.toFixed(3)),
      rawMeanV: Number(rawMeanV.toFixed(3)),
      rawImpulseVs: Number(rawImpulseVs.toFixed(3)),
      relativeContributionPct: null,
      contributionBasis: calibrated ? 'CALIBRATED_FORCE' : 'RAW_SIGNAL',
      contactDurationS: Number(contactDurationS.toFixed(2)),
      loadDurationPct: Number(((contactDurationS / totalDurationS) * 100).toFixed(1)),
      saturatedSamples,
      healthStatus
    });
  }

  if (!anyDataFound || channels.length === 0) {
    return {
      available: false,
      qualityStatus: 'WITHHELD',
      configuredChannelCount: enabledConfigs.length,
      calibratedChannelCount: enabledConfigs.filter((c) => Boolean(c.calibration)).length,
      compatibleUnitsForContribution: false,
      channels: [],
      heelVsForefootRatio: {
        left: null,
        right: null,
        available: false,
        note: 'No FSR packet data recorded in this session.'
      },
      medialVsLateralRatio: {
        left: null,
        right: null,
        available: false,
        note: 'No FSR packet data recorded in this session.'
      },
      bilateralLoadSymmetryPct: null,
      waveforms: [],
      disclaimer:
        'Plantar FSR signals measure foot-insole interface force/load only and must not be interpreted as direct internal knee joint contact force.'
    };
  }

  const allCalibrated = channels.every((c) => c.calibrated);
  const totalForceImpulse = allCalibrated
    ? channels.reduce((s, c) => s + (c.impulseNs ?? 0), 0)
    : 0;
  const totalRawImpulse = channels.reduce((s, c) => s + c.rawImpulseVs, 0);

  for (const ch of channels) {
    if (allCalibrated && totalForceImpulse > 1e-6) {
      ch.relativeContributionPct = Number(
        (((ch.impulseNs ?? 0) / totalForceImpulse) * 100).toFixed(1)
      );
      ch.contributionBasis = 'CALIBRATED_FORCE';
    } else if (totalRawImpulse > 1e-6) {
      ch.relativeContributionPct = Number(((ch.rawImpulseVs / totalRawImpulse) * 100).toFixed(1));
      ch.contributionBasis = 'RAW_SIGNAL';
    }
  }

  // Compute Heel vs Forefoot & Medial vs Lateral strictly where sensors exist on that foot
  const computeRegionRatio = (
    foot: 'left' | 'right',
    groupA: Set<FsrLocation>,
    groupB: Set<FsrLocation>
  ): number | null => {
    const chA = channels.filter((c) => c.foot === foot && groupA.has(c.location));
    const chB = channels.filter((c) => c.foot === foot && groupB.has(c.location));
    if (chA.length === 0 || chB.length === 0) return null;
    const sumA = chA.reduce((s, c) => s + (allCalibrated ? (c.impulseNs ?? 0) : c.rawImpulseVs), 0);
    const sumB = chB.reduce((s, c) => s + (allCalibrated ? (c.impulseNs ?? 0) : c.rawImpulseVs), 0);
    if (sumB < 1e-6) return null;
    return Number((sumA / sumB).toFixed(2));
  };

  const leftHF = computeRegionRatio('left', HEEL_LOCATIONS, FOREFOOT_LOCATIONS);
  const rightHF = computeRegionRatio('right', HEEL_LOCATIONS, FOREFOOT_LOCATIONS);
  const leftML = computeRegionRatio('left', MEDIAL_LOCATIONS, LATERAL_LOCATIONS);
  const rightML = computeRegionRatio('right', MEDIAL_LOCATIONS, LATERAL_LOCATIONS);

  const leftImp = channels
    .filter((c) => c.foot === 'left')
    .reduce((s, c) => s + (allCalibrated ? (c.impulseNs ?? 0) : c.rawImpulseVs), 0);
  const rightImp = channels
    .filter((c) => c.foot === 'right')
    .reduce((s, c) => s + (allCalibrated ? (c.impulseNs ?? 0) : c.rawImpulseVs), 0);

  let bilateralLoadSymmetryPct: number | null = null;
  if (
    channels.some((c) => c.foot === 'left') &&
    channels.some((c) => c.foot === 'right') &&
    leftImp + rightImp > 1e-6
  ) {
    // Robinson Symmetry Index style: 100% = identical bilateral impulse
    bilateralLoadSymmetryPct = Number(
      ((1 - Math.abs(leftImp - rightImp) / (leftImp + rightImp)) * 100).toFixed(1)
    );
  }

  // Downsample preview waveforms to <= 400 points for crisp, non-blocking rendering
  const stride = Math.max(1, Math.floor(frames.length / 400));
  const waveforms: PressureSummary['waveforms'] = [];
  for (let i = 0; i < frames.length; i += stride) {
    const raw: Record<string, number> = {};
    const filtered: Record<string, number> = {};
    for (const ch of channels) {
      raw[ch.channelId] = Number((rawSeriesByChannel[ch.channelId][i] ?? 0).toFixed(3));
      filtered[ch.channelId] = Number((filteredSeriesByChannel[ch.channelId][i] ?? 0).toFixed(3));
    }
    waveforms.push({ t: frames[i].t, raw, filtered });
  }

  const calibratedCount = channels.filter((c) => c.calibrated).length;
  const anyBad = channels.some((c) => c.healthStatus === 'FLATLINE' || c.healthStatus === 'SATURATED');

  return {
    available: true,
    qualityStatus: anyBad
      ? 'REPEAT_REQUIRED'
      : allCalibrated
        ? 'COMPLETE'
        : 'REPEAT_REQUIRED',
    configuredChannelCount: enabledConfigs.length,
    calibratedChannelCount: calibratedCount,
    compatibleUnitsForContribution: allCalibrated,
    channels,
    heelVsForefootRatio: {
      left: leftHF,
      right: rightHF,
      available: leftHF !== null || rightHF !== null,
      note:
        leftHF !== null || rightHF !== null
          ? 'Computed from physically configured heel and forefoot channel impulses.'
          : 'Requires both a heel and a forefoot FSR channel on the same foot.'
    },
    medialVsLateralRatio: {
      left: leftML,
      right: rightML,
      available: leftML !== null || rightML !== null,
      note:
        leftML !== null || rightML !== null
          ? 'Computed from physically configured medial and lateral channel impulses.'
          : 'Requires both medial and lateral FSR channels on the same foot.'
    },
    bilateralLoadSymmetryPct,
    waveforms,
    disclaimer:
      'Plantar FSR signals measure foot-insole interface force/load only and must not be interpreted as direct internal knee joint contact force.'
  };
}
