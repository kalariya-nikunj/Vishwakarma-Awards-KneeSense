import type { FsrCalibrationPoint } from '../types/kneesense';
import { generateSyntheticTrial } from './csvParser';
import { createDefaultCalibrations, createDefaultSystemConfig, processSessionData } from './pipeline';
import { fitFsrCalibrationCurve } from './pressure';

export interface AngleValidationReport {
  sampleCount: number;
  maeDeg: number;
  rmseDeg: number;
  meanBiasDeg: number;
  sdErrorDeg: number;
  blandAltmanLowerDeg: number;
  blandAltmanUpperDeg: number;
  maxAbsErrorDeg: number;
  pairs: Array<{ t: number; referenceDeg: number; estimatedDeg: number; meanDeg: number; diffDeg: number }>;
  passed: boolean;
}

export interface GaitValidationReport {
  expectedCadenceSpm: number;
  measuredCadenceSpm: number | null;
  cadenceRelErrorPct: number | null;
  expectedStepsApprox: number;
  detectedSteps: number;
  stepCountError: number;
  referenceDistanceM: number;
  measuredSpeedMs: number | null;
  passed: boolean;
}

export interface FsrValidationReport {
  modelType: 'linear' | 'quadratic';
  rSquared: number;
  adjustedRSquared: number;
  rmseN: number;
  hysteresisPct: number;
  passed: boolean;
}

export interface FullValidationSuiteResult {
  executedAt: string;
  angleValidation: AngleValidationReport;
  gaitValidation: GaitValidationReport;
  fsrValidation: FsrValidationReport;
  overallPassed: boolean;
}

/**
 * Compute MAE, RMSE, Mean Bias, SD of Error, and Bland-Altman 95% Limits of Agreement
 * for paired reference (e.g. digital goniometer / known synthetic trajectory) vs estimated angles.
 */
export function evaluateBlandAltmanAngles(
  pairs: Array<{ t: number; referenceDeg: number; estimatedDeg: number }>
): AngleValidationReport {
  const n = pairs.length;
  if (n === 0) {
    return {
      sampleCount: 0,
      maeDeg: 0,
      rmseDeg: 0,
      meanBiasDeg: 0,
      sdErrorDeg: 0,
      blandAltmanLowerDeg: 0,
      blandAltmanUpperDeg: 0,
      maxAbsErrorDeg: 0,
      pairs: [],
      passed: false
    };
  }

  const diffs = pairs.map((p) => p.estimatedDeg - p.referenceDeg);
  const absDiffs = diffs.map((d) => Math.abs(d));
  const mae = absDiffs.reduce((s, d) => s + d, 0) / n;
  const rmse = Math.sqrt(diffs.reduce((s, d) => s + d * d, 0) / n);
  const meanBias = diffs.reduce((s, d) => s + d, 0) / n;
  const variance =
    n > 1 ? diffs.reduce((s, d) => s + (d - meanBias) ** 2, 0) / (n - 1) : 0;
  const sdError = Math.sqrt(variance);
  const maxAbs = Math.max(...absDiffs);

  const stride = Math.max(1, Math.floor(n / 120));
  const sampledPairs = pairs
    .filter((_, i) => i % stride === 0)
    .map((p) => {
      const diff = Number((p.estimatedDeg - p.referenceDeg).toFixed(2));
      const mean = Number(((p.estimatedDeg + p.referenceDeg) / 2).toFixed(2));
      return {
        t: p.t,
        referenceDeg: Number(p.referenceDeg.toFixed(2)),
        estimatedDeg: Number(p.estimatedDeg.toFixed(2)),
        meanDeg: mean,
        diffDeg: diff
      };
    });

  return {
    sampleCount: n,
    maeDeg: Number(mae.toFixed(3)),
    rmseDeg: Number(rmse.toFixed(3)),
    meanBiasDeg: Number(meanBias.toFixed(3)),
    sdErrorDeg: Number(sdError.toFixed(3)),
    blandAltmanLowerDeg: Number((meanBias - 1.96 * sdError).toFixed(3)),
    blandAltmanUpperDeg: Number((meanBias + 1.96 * sdError).toFixed(3)),
    maxAbsErrorDeg: Number(maxAbs.toFixed(3)),
    pairs: sampledPairs,
    passed: rmse <= 3.5 && mae <= 2.8
  };
}

/**
 * Execute an end-to-end synthetic benchmark suite testing:
 * 1. Relative knee flexion accuracy vs exact known trajectory (MAE, RMSE, Bland-Altman)
 * 2. Gait cadence & step detection accuracy on a known 102 steps/min, 10 m walkway trial
 * 3. FSR load calibration curve fit (R^2, Adjusted R^2, RMSE, hysteresis)
 */
export function runSyntheticValidationSuite(): FullValidationSuiteResult {
  const config = createDefaultSystemConfig();
  const calibrations = createDefaultCalibrations(config);

  const trial = generateSyntheticTrial({
    protocol: 'normal_walking',
    durationS: 12,
    sampleRateHz: 50,
    cadenceSpm: 102,
    leftPeakFlexionDeg: 60,
    rightPeakFlexionDeg: 62,
    noiseLevel: 0.04,
    seed: 42,
    imuConfigs: config.imuDevices,
    fsrConfigs: config.fsrChannels
  });

  const processed = processSessionData({
    rawImu: trial.imuSamples,
    rawFsr: trial.fsrSamples,
    protocol: 'normal_walking',
    config,
    calibrations,
    referenceDistanceM: 10.0
  });

  // Align groundTruth with processed knee waveform by nearest timestamp (skip first 0.5s filter transient)
  const gtMap = new Map<number, { left: number; right: number }>();
  for (const g of trial.groundTruth) {
    gtMap.set(Math.round(g.t * 50), { left: g.leftKneeDeg, right: g.rightKneeDeg });
  }

  const anglePairs: Array<{ t: number; referenceDeg: number; estimatedDeg: number }> = [];
  for (const pt of processed.kneeKinematics.waveform) {
    if (pt.t < 0.5 || pt.t > 11.5) continue;
    const gt = gtMap.get(Math.round(pt.t * 50));
    if (gt && pt.leftFlexionDeg !== null) {
      anglePairs.push({ t: pt.t, referenceDeg: gt.left, estimatedDeg: pt.leftFlexionDeg });
    }
  }
  const angleValidation = evaluateBlandAltmanAngles(anglePairs);

  const expectedCadenceSpm = 102;
  const measuredCadenceSpm = processed.gait.cadenceSpm;
  const cadenceRelErrorPct =
    measuredCadenceSpm !== null
      ? Number(((Math.abs(measuredCadenceSpm - expectedCadenceSpm) / expectedCadenceSpm) * 100).toFixed(2))
      : null;
  const expectedStepsApprox = Math.round((expectedCadenceSpm / 60) * 12);
  const stepCountError = Math.abs(processed.gait.totalSteps - expectedStepsApprox);

  const gaitValidation: GaitValidationReport = {
    expectedCadenceSpm,
    measuredCadenceSpm,
    cadenceRelErrorPct,
    expectedStepsApprox,
    detectedSteps: processed.gait.totalSteps,
    stepCountError,
    referenceDistanceM: 10.0,
    measuredSpeedMs: processed.gait.walkingSpeedMs,
    passed: cadenceRelErrorPct !== null && cadenceRelErrorPct <= 6.0 && stepCountError <= 3
  };

  // FSR flexible-surface load bench dataset (0..100 N in 10 N increments, 2 trials)
  const fsrPoints: FsrCalibrationPoint[] = [
    { loadN: 0, voltageV: 0.128, trialIndex: 1 },
    { loadN: 0, voltageV: 0.131, trialIndex: 2 },
    { loadN: 20, voltageV: 0.343, trialIndex: 1 },
    { loadN: 20, voltageV: 0.352, trialIndex: 2 },
    { loadN: 40, voltageV: 0.549, trialIndex: 1 },
    { loadN: 40, voltageV: 0.535, trialIndex: 2 },
    { loadN: 60, voltageV: 0.713, trialIndex: 1 },
    { loadN: 60, voltageV: 0.708, trialIndex: 2 },
    { loadN: 80, voltageV: 0.858, trialIndex: 1 },
    { loadN: 80, voltageV: 0.865, trialIndex: 2 },
    { loadN: 100, voltageV: 1.009, trialIndex: 1 },
    { loadN: 100, voltageV: 1.018, trialIndex: 2 }
  ];
  const fit = fitFsrCalibrationCurve('BENCH_FSR', fsrPoints, 'quadratic', 'flexible_insole', 2.01);

  const fsrValidation: FsrValidationReport = {
    modelType: fit.modelType,
    rSquared: fit.rSquared,
    adjustedRSquared: fit.adjustedRSquared,
    rmseN: fit.rmseN,
    hysteresisPct: fit.hysteresisPct,
    passed: fit.rSquared >= 0.99 && fit.rmseN <= 3.5
  };

  return {
    executedAt: new Date().toISOString(),
    angleValidation,
    gaitValidation,
    fsrValidation,
    overallPassed: angleValidation.passed && gaitValidation.passed && fsrValidation.passed
  };
}
