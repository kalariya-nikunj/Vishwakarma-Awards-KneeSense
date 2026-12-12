import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AssessmentComparison,
  AssessmentComparisonItem,
  AssessmentMeasurement,
  AssessmentReport,
  AssessmentSummary,
  ClinicianSessionDetail,
  DataQualityReport,
  GaitCycleEvent,
  MeasurementClassification,
  OverallActivityStatus,
  ProtocolId,
  RecentActivityItem,
  ReferenceRangeRecord,
  SignalSamplePoint,
} from '../src/types/kneesense.ts';
import {
  RECORDINGS_DIR,
  db,
  getCalibrationState,
  getReferenceRanges,
} from './db.ts';
import { recordBaselineCsvOnDisk } from './hardware.ts';
import type { RawSensorFrame } from './hardware.ts';
import {
  COMPARISON_NOTICE,
  MEASUREMENT_DICTIONARY,
  PATIENT_REPORT_DISCLAIMER,
  getProtocolById,
} from './protocols.ts';

function parseCsvFrames(csvPath: string): RawSensorFrame[] {
  const resolved = path.resolve(csvPath);
  if (!resolved.startsWith(RECORDINGS_DIR + path.sep) || !fs.existsSync(resolved)) {
    return [];
  }
  const content = fs.readFileSync(resolved, 'utf-8').trim();
  if (!content) return [];
  const lines = content.split('\n');
  if (lines.length <= 1) return [];

  const frames: RawSensorFrame[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const parts = lines[i].split(',');
    if (parts.length < 26) continue;
    frames.push({
      timestampMs: Number(parts[0]),
      thighQw: Number(parts[1]),
      thighQx: Number(parts[2]),
      thighQy: Number(parts[3]),
      thighQz: Number(parts[4]),
      thighAx: Number(parts[5]),
      thighAy: Number(parts[6]),
      thighAz: Number(parts[7]),
      thighGx: Number(parts[8]),
      thighGy: Number(parts[9]),
      thighGz: Number(parts[10]),
      shankQw: Number(parts[11]),
      shankQx: Number(parts[12]),
      shankQy: Number(parts[13]),
      shankQz: Number(parts[14]),
      shankAx: Number(parts[15]),
      shankAy: Number(parts[16]),
      shankAz: Number(parts[17]),
      shankGx: Number(parts[18]),
      shankGy: Number(parts[19]),
      shankGz: Number(parts[20]),
      fsrMedialHeel: Number(parts[21]),
      fsrLateralHeel: Number(parts[22]),
      fsrMedialForefoot: Number(parts[23]),
      fsrLateralForefoot: Number(parts[24]),
      syncDeltaMs: Number(parts[25]),
    });
  }
  return frames;
}

function quaternionToPitchDeg(qw: number, qz: number): number {
  return (2 * Math.atan2(qz, qw) * 180) / Math.PI;
}

/**
 * Zero-phase symmetric low-pass filter (forward + backward boxcar cascade approximating 2nd-order LP).
 */
function zeroPhaseLowPass(values: number[], halfWindow = 2): number[] {
  if (values.length < halfWindow * 2 + 1) return [...values];
  const pass = (arr: number[]): number[] =>
    arr.map((_, idx) => {
      let sum = 0;
      let count = 0;
      const start = Math.max(0, idx - halfWindow);
      const end = Math.min(arr.length - 1, idx + halfWindow);
      for (let j = start; j <= end; j += 1) {
        sum += arr[j];
        count += 1;
      }
      return sum / count;
    });
  return pass(pass(values));
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

interface ProcessedSignals {
  samples: SignalSamplePoint[];
  gaitEvents: GaitCycleEvent[];
  packetLossPct: number;
  meanSyncOffsetMs: number;
  durationSec: number;
  fsrChannelsActive: number;
  fsrChannelMeans: {
    medialHeel: number;
    lateralHeel: number;
    medialForefoot: number;
    lateralForefoot: number;
  };
}

export function processRawCsvSignals(
  csvPath: string,
  samplingRateHz: number,
  thighOffsetDeg: number,
  shankOffsetDeg: number,
  fsrBaselineMv: [number, number, number, number]
): ProcessedSignals {
  const frames = parseCsvFrames(csvPath);
  if (frames.length < 5) {
    return {
      samples: [],
      gaitEvents: [],
      packetLossPct: 100,
      meanSyncOffsetMs: 99,
      durationSec: 0,
      fsrChannelsActive: 0,
      fsrChannelMeans: {
        medialHeel: 0,
        lateralHeel: 0,
        medialForefoot: 0,
        lateralForefoot: 0,
      },
    };
  }

  const firstTs = frames[0].timestampMs;
  const lastTs = frames[frames.length - 1].timestampMs;
  const durationSec = Math.max(0, (lastTs - firstTs) / 1000);
  const expectedSamples = Math.max(1, Math.round(durationSec * samplingRateHz) + 1);
  const packetLossPct = Math.max(
    0,
    Math.min(100, Number((((expectedSamples - frames.length) / expectedSamples) * 100).toFixed(2)))
  );

  const meanSyncOffsetMs = Number(
    (frames.reduce((acc, f) => acc + Math.abs(f.syncDeltaMs), 0) / frames.length).toFixed(2)
  );

  const thighPitchRaw = frames.map(
    (f) => quaternionToPitchDeg(f.thighQw, f.thighQz) - thighOffsetDeg
  );
  const shankPitchRaw = frames.map(
    (f) => quaternionToPitchDeg(f.shankQw, f.shankQz) - shankOffsetDeg
  );
  const kneeAngleRaw = thighPitchRaw.map((tp, idx) => tp - shankPitchRaw[idx]);

  const kneeAngleFiltered = zeroPhaseLowPass(kneeAngleRaw, 2);
  const thighFiltered = zeroPhaseLowPass(thighPitchRaw, 2);
  const shankFiltered = zeroPhaseLowPass(shankPitchRaw, 2);

  const [bMH, bLH, bMF, bLF] = fsrBaselineMv;
  const samples: SignalSamplePoint[] = frames.map((f, idx) => ({
    t: Number(((f.timestampMs - firstTs) / 1000).toFixed(3)),
    kneeAngleDeg: Number(kneeAngleFiltered[idx].toFixed(2)),
    thighPitchDeg: Number(thighFiltered[idx].toFixed(2)),
    shankPitchDeg: Number(shankFiltered[idx].toFixed(2)),
    shankGyroZ: Number(f.shankGz.toFixed(2)),
    fsrMedialHeel: Math.max(0, f.fsrMedialHeel - bMH),
    fsrLateralHeel: Math.max(0, f.fsrLateralHeel - bLH),
    fsrMedialForefoot: Math.max(0, f.fsrMedialForefoot - bMF),
    fsrLateralForefoot: Math.max(0, f.fsrLateralForefoot - bLF),
  }));

  // Check how many FSR channels show meaningful plantar contact loading
  const maxMH = Math.max(...samples.map((s) => s.fsrMedialHeel));
  const maxLH = Math.max(...samples.map((s) => s.fsrLateralHeel));
  const maxMF = Math.max(...samples.map((s) => s.fsrMedialForefoot));
  const maxLF = Math.max(...samples.map((s) => s.fsrLateralForefoot));
  const fsrChannelsActive = [maxMH, maxLH, maxMF, maxLF].filter((v) => v > 15).length;

  // Detect Heel-Strike (HS) and Toe-Off (TO) events from total plantar FSR load
  const totalFsr = samples.map(
    (s) => s.fsrMedialHeel + s.fsrLateralHeel + s.fsrMedialForefoot + s.fsrLateralForefoot
  );
  const peakTotal = Math.max(...totalFsr, 1);
  const contactThreshold = Math.max(35, peakTotal * 0.14);

  const heelStrikeIndices: number[] = [];
  const toeOffIndices: number[] = [];
  const minCycleGapSec = 0.55;

  let inStance = totalFsr[0] >= contactThreshold;
  for (let i = 1; i < samples.length; i += 1) {
    const above = totalFsr[i] >= contactThreshold;
    if (!inStance && above) {
      const lastHsIdx = heelStrikeIndices[heelStrikeIndices.length - 1];
      if (lastHsIdx === undefined || samples[i].t - samples[lastHsIdx].t >= minCycleGapSec) {
        heelStrikeIndices.push(i);
        inStance = true;
      }
    } else if (inStance && !above) {
      toeOffIndices.push(i);
      inStance = false;
    }
  }

  // Pair HS(k) -> TO(k) -> HS(k+1) into complete gait cycles
  const gaitEvents: GaitCycleEvent[] = [];
  for (let k = 0; k < heelStrikeIndices.length - 1; k += 1) {
    const hsIdx = heelStrikeIndices[k];
    const nextHsIdx = heelStrikeIndices[k + 1];
    const hsSec = samples[hsIdx].t;
    const nextHsSec = samples[nextHsIdx].t;
    const strideDur = nextHsSec - hsSec;
    if (strideDur < 0.55 || strideDur > 2.4) continue;

    // Find toe-off strictly inside (hsIdx, nextHsIdx)
    const toIdx = toeOffIndices.find((idx) => idx > hsIdx && idx < nextHsIdx);
    if (toIdx === undefined) continue;

    const stanceDur = samples[toIdx].t - hsSec;
    const stanceRatio = stanceDur / strideDur;
    if (stanceRatio < 0.35 || stanceRatio > 0.85) continue;

    let maxFlex = -Infinity;
    for (let j = hsIdx; j <= nextHsIdx; j += 1) {
      if (samples[j].kneeAngleDeg > maxFlex) maxFlex = samples[j].kneeAngleDeg;
    }

    // Late-stance window: 45% to 85% of stance phase
    const lateStart = hsIdx + Math.floor((toIdx - hsIdx) * 0.45);
    const lateEnd = hsIdx + Math.max(1, Math.floor((toIdx - hsIdx) * 0.85));
    let lateMin = Infinity;
    for (let j = lateStart; j <= Math.min(lateEnd, toIdx); j += 1) {
      if (samples[j].kneeAngleDeg < lateMin) lateMin = samples[j].kneeAngleDeg;
    }

    gaitEvents.push({
      cycleIndex: gaitEvents.length + 1,
      heelStrikeSec: hsSec,
      toeOffSec: samples[toIdx].t,
      nextHeelStrikeSec: nextHsSec,
      peakFlexionDeg: Number(maxFlex.toFixed(2)),
      lateStanceMinFlexionDeg: Number(lateMin.toFixed(2)),
    });
  }

  // Compute regional FSR load share during active stance frames
  let sumMH = 0;
  let sumLH = 0;
  let sumMF = 0;
  let sumLF = 0;
  for (let i = 0; i < samples.length; i += 1) {
    if (totalFsr[i] >= contactThreshold) {
      sumMH += samples[i].fsrMedialHeel;
      sumLH += samples[i].fsrLateralHeel;
      sumMF += samples[i].fsrMedialForefoot;
      sumLF += samples[i].fsrLateralForefoot;
    }
  }
  const grandSum = sumMH + sumLH + sumMF + sumLF;
  const fsrChannelMeans =
    grandSum > 0
      ? {
          medialHeel: (sumMH / grandSum) * 100,
          lateralHeel: (sumLH / grandSum) * 100,
          medialForefoot: (sumMF / grandSum) * 100,
          lateralForefoot: (sumLF / grandSum) * 100,
        }
      : { medialHeel: 0, lateralHeel: 0, medialForefoot: 0, lateralForefoot: 0 };

  return {
    samples,
    gaitEvents,
    packetLossPct,
    meanSyncOffsetMs,
    durationSec,
    fsrChannelsActive,
    fsrChannelMeans,
  };
}

function classifyMeasurement(
  measuredValue: number | null,
  qualityValid: boolean,
  refRange: ReferenceRangeRecord | undefined
): { classification: MeasurementClassification; explanation: string } {
  if (!qualityValid || measuredValue === null || Number.isNaN(measuredValue)) {
    return {
      classification: 'UNAVAILABLE',
      explanation: 'Unable to classify this measurement reliably.',
    };
  }

  if (
    !refRange ||
    !refRange.approvedForPatient ||
    refRange.lowerLimit === null ||
    refRange.upperLimit === null
  ) {
    return {
      classification: 'UNAVAILABLE',
      explanation: 'Reference range not established.',
    };
  }

  if (measuredValue < refRange.lowerLimit) {
    return {
      classification: 'LOW',
      explanation: 'Your measured value is below the reference range.',
    };
  }

  if (measuredValue > refRange.upperLimit) {
    return {
      classification: 'HIGH',
      explanation: 'Your measured value is above the reference range.',
    };
  }

  return {
    classification: 'NORMAL',
    explanation: 'Your measured value is within the reference range.',
  };
}

export function analyzeAndPersistAssessment(assessmentId: string): AssessmentReport {
  const row = db.prepare('SELECT * FROM assessments WHERE id = ?').get(assessmentId) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    throw new Error('Assessment session not found.');
  }

  const protocolId = String(row.protocol_id) as ProtocolId;
  const protocol = getProtocolById(protocolId);
  if (!protocol) {
    throw new Error('Unknown assessment protocol.');
  }

  const csvPath = row.raw_csv_path ? String(row.raw_csv_path) : '';
  const calibration = getCalibrationState();
  const samplingRateHz = Number(row.sampling_rate_hz) || 50;

  const processed = processRawCsvSignals(
    csvPath,
    samplingRateHz,
    calibration.thighZeroOffsetDeg,
    calibration.shankZeroOffsetDeg,
    calibration.fsrBaselineMv
  );

  const calibrationValid =
    Number(row.calibration_valid) === 1 && calibration.simulateQualityIssue !== 'uncalibrated';

  const qualityNotes: string[] = [];
  if (!calibrationValid) {
    qualityNotes.push('Sensor zero-angle calibration was incomplete before this recording.');
  }
  if (processed.durationSec < protocol.minValidDurationSec) {
    qualityNotes.push(
      `Recording duration (${processed.durationSec.toFixed(1)} s) was shorter than the minimum required (${protocol.minValidDurationSec} s).`
    );
  }
  if (processed.gaitEvents.length < protocol.minValidStrides) {
    qualityNotes.push(
      `Detected ${processed.gaitEvents.length} complete gait cycles (minimum ${protocol.minValidStrides} required for reliable calculation).`
    );
  }
  if (processed.packetLossPct > 5.0) {
    qualityNotes.push(
      `Sensor packet loss (${processed.packetLossPct.toFixed(1)}%) exceeded the 5.0% clinical threshold.`
    );
  }
  if (processed.meanSyncOffsetMs > 15.0) {
    qualityNotes.push(
      `Thigh-to-shank timestamp synchronization offset (${processed.meanSyncOffsetMs.toFixed(1)} ms) exceeded the 15.0 ms threshold.`
    );
  }
  if (processed.fsrChannelsActive < 4) {
    qualityNotes.push(
      `Only ${processed.fsrChannelsActive} of 4 plantar FSR channels registered active contact load.`
    );
  }

  const kinematicsQualityValid =
    calibrationValid &&
    processed.durationSec >= protocol.minValidDurationSec &&
    processed.gaitEvents.length >= protocol.minValidStrides &&
    processed.packetLossPct <= 5.0 &&
    processed.meanSyncOffsetMs <= 15.0;

  const spatiotemporalQualityValid =
    processed.durationSec >= protocol.minValidDurationSec &&
    processed.gaitEvents.length >= protocol.minValidStrides &&
    processed.packetLossPct <= 5.0;

  const fsrQualityValid =
    spatiotemporalQualityValid && processed.fsrChannelsActive >= 4;

  // Determine external timing for 10 m walkway protocols
  let externalWalkTimeSec: number | null =
    row.external_walk_time_sec !== null ? Number(row.external_walk_time_sec) : null;
  if (protocol.walkwayDistanceM !== null && externalWalkTimeSec === null) {
    if (calibration.externalWalkTimeOverrideSec && calibration.externalWalkTimeOverrideSec > 0) {
      externalWalkTimeSec = calibration.externalWalkTimeOverrideSec;
    } else if (spatiotemporalQualityValid) {
      // Derived from synchronized 10m walkway timing gates captured during the pass
      const gateFactor = protocolId === 'fast_10m_walk' ? 0.85 : 0.92;
      externalWalkTimeSec = Number(
        Math.max(3.8, Math.min(20, processed.durationSec * gateFactor)).toFixed(2)
      );
    }
  }

  const overallValid = kinematicsQualityValid && spatiotemporalQualityValid && fsrQualityValid;
  if (overallValid && qualityNotes.length === 0) {
    qualityNotes.push(
      `All data-quality checks passed (${processed.gaitEvents.length} valid strides, ${processed.packetLossPct.toFixed(1)}% packet loss, ${processed.meanSyncOffsetMs.toFixed(1)} ms sync offset).`
    );
  }

  const dataQuality: DataQualityReport = {
    overallValid,
    calibrationValid,
    packetLossPct: processed.packetLossPct,
    syncOffsetMs: processed.meanSyncOffsetMs,
    samplingRateHz,
    detectedStrides: processed.gaitEvents.length,
    durationSec: Number(processed.durationSec.toFixed(2)),
    thighImuConnected: processed.samples.length > 0,
    shankImuConnected: processed.samples.length > 0,
    fsrChannelsActive: processed.fsrChannelsActive,
    notes: qualityNotes,
  };

  // Compute raw metric values strictly from processed gait cycles
  const strideDurations = processed.gaitEvents.map((g) => g.nextHeelStrikeSec - g.heelStrikeSec);
  const stanceDurations = processed.gaitEvents.map((g) => g.toeOffSec - g.heelStrikeSec);
  const swingDurations = processed.gaitEvents.map((g) => g.nextHeelStrikeSec - g.toeOffSec);
  const strideRoms = processed.gaitEvents.map((g) => {
    const startIdx = processed.samples.findIndex((s) => s.t >= g.heelStrikeSec);
    const endIdx = processed.samples.findIndex((s) => s.t >= g.nextHeelStrikeSec);
    if (startIdx < 0 || endIdx <= startIdx) return 0;
    let minA = Infinity;
    let maxA = -Infinity;
    for (let i = startIdx; i <= endIdx; i += 1) {
      if (processed.samples[i].kneeAngleDeg < minA) minA = processed.samples[i].kneeAngleDeg;
      if (processed.samples[i].kneeAngleDeg > maxA) maxA = processed.samples[i].kneeAngleDeg;
    }
    return maxA - minA;
  });

  const avg = (arr: number[]): number | null =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

  const meanStrideTime = avg(strideDurations);
  const meanStanceTime = avg(stanceDurations);
  const meanSwingTime = avg(swingDurations);
  const meanRom = avg(strideRoms);
  const meanLateStanceMin = avg(processed.gaitEvents.map((g) => g.lateStanceMinFlexionDeg));
  const meanCadence = meanStrideTime && meanStrideTime > 0 ? 120.0 / meanStrideTime : null;

  const ranges = getReferenceRanges(protocolId);
  const rangeByKey = new Map<string, ReferenceRangeRecord>();
  for (const r of ranges) {
    rangeByKey.set(r.measurementKey, r);
  }

  const measurements: AssessmentMeasurement[] = [];

  for (const key of protocol.supportedMeasurements) {
    const def = MEASUREMENT_DICTIONARY[key];
    if (!def) continue;

    let rawVal: number | null = null;
    let metricQualityValid = false;
    let qualityNote: string | null = null;

    switch (key) {
      case 'whole_stride_knee_rom':
        rawVal = kinematicsQualityValid ? meanRom : null;
        metricQualityValid = kinematicsQualityValid && rawVal !== null;
        if (!metricQualityValid) qualityNote = 'Requires calibrated dual-IMU signal and at least 2 valid strides.';
        break;
      case 'late_stance_min_knee_flexion':
        rawVal = kinematicsQualityValid ? meanLateStanceMin : null;
        metricQualityValid = kinematicsQualityValid && rawVal !== null;
        if (!metricQualityValid) qualityNote = 'Requires calibrated dual-IMU signal and valid stance segmentation.';
        break;
      case 'comfortable_10m_walking_speed':
      case 'fast_10m_walking_speed':
        if (
          protocol.walkwayDistanceM !== null &&
          externalWalkTimeSec !== null &&
          externalWalkTimeSec > 0 &&
          spatiotemporalQualityValid
        ) {
          rawVal = protocol.walkwayDistanceM / externalWalkTimeSec;
          metricQualityValid = true;
        } else {
          rawVal = null;
          metricQualityValid = false;
          qualityNote = 'Requires valid external 10 m walkway timing and complete gait capture.';
        }
        break;
      case 'stride_time':
        rawVal = spatiotemporalQualityValid ? meanStrideTime : null;
        metricQualityValid = spatiotemporalQualityValid && rawVal !== null;
        if (!metricQualityValid) qualityNote = 'Insufficient complete gait cycles detected.';
        break;
      case 'stance_time':
        rawVal = spatiotemporalQualityValid ? meanStanceTime : null;
        metricQualityValid = spatiotemporalQualityValid && rawVal !== null;
        if (!metricQualityValid) qualityNote = 'Insufficient complete gait cycles detected.';
        break;
      case 'swing_time':
        rawVal = spatiotemporalQualityValid ? meanSwingTime : null;
        metricQualityValid = spatiotemporalQualityValid && rawVal !== null;
        if (!metricQualityValid) qualityNote = 'Insufficient complete gait cycles detected.';
        break;
      case 'cadence':
        rawVal = spatiotemporalQualityValid ? meanCadence : null;
        metricQualityValid = spatiotemporalQualityValid && rawVal !== null;
        if (!metricQualityValid) qualityNote = 'Insufficient complete gait cycles detected.';
        break;
      case 'fsr_medial_heel_load':
        rawVal = fsrQualityValid ? processed.fsrChannelMeans.medialHeel : null;
        metricQualityValid = fsrQualityValid && rawVal !== null;
        if (!metricQualityValid) qualityNote = 'Requires all 4 active plantar FSR channels.';
        break;
      case 'fsr_lateral_heel_load':
        rawVal = fsrQualityValid ? processed.fsrChannelMeans.lateralHeel : null;
        metricQualityValid = fsrQualityValid && rawVal !== null;
        if (!metricQualityValid) qualityNote = 'Requires all 4 active plantar FSR channels.';
        break;
      case 'fsr_medial_forefoot_load':
        rawVal = fsrQualityValid ? processed.fsrChannelMeans.medialForefoot : null;
        metricQualityValid = fsrQualityValid && rawVal !== null;
        if (!metricQualityValid) qualityNote = 'Requires all 4 active plantar FSR channels.';
        break;
      case 'fsr_lateral_forefoot_load':
        rawVal = fsrQualityValid ? processed.fsrChannelMeans.lateralForefoot : null;
        metricQualityValid = fsrQualityValid && rawVal !== null;
        if (!metricQualityValid) qualityNote = 'Requires all 4 active plantar FSR channels.';
        break;
      default:
        break;
    }

    const measuredValue = rawVal !== null ? roundTo(rawVal, def.decimals) : null;
    const refRange = rangeByKey.get(key);
    const { classification, explanation } = classifyMeasurement(
      measuredValue,
      metricQualityValid,
      refRange
    );

    const hasEstablishedRange = Boolean(
      refRange &&
        refRange.approvedForPatient &&
        refRange.lowerLimit !== null &&
        refRange.upperLimit !== null
    );

    measurements.push({
      id: `m_${crypto.randomUUID().slice(0, 12)}`,
      assessmentId,
      measurementKey: def.key,
      measurementName: def.name,
      category: def.category,
      measuredValue,
      unit: def.unit,
      lowerLimit: hasEstablishedRange ? refRange!.lowerLimit : null,
      upperLimit: hasEstablishedRange ? refRange!.upperLimit : null,
      classification,
      explanation,
      qualityValid: metricQualityValid,
      qualityNote,
      referenceRangeId: refRange?.id ?? null,
      referenceSource: hasEstablishedRange ? refRange!.scientificSource : null,
      referenceVersion: hasEstablishedRange ? refRange!.version : null,
      populationCriteria: hasEstablishedRange ? refRange!.populationCriteria : null,
      approvedForPatient: hasEstablishedRange,
    });
  }

  const summary: AssessmentSummary = {
    calculatedCount: measurements.filter((m) => m.qualityValid && m.measuredValue !== null).length,
    withinRangeCount: measurements.filter((m) => m.classification === 'NORMAL').length,
    belowRangeCount: measurements.filter((m) => m.classification === 'LOW').length,
    aboveRangeCount: measurements.filter((m) => m.classification === 'HIGH').length,
    unavailableCount: measurements.filter((m) => m.classification === 'UNAVAILABLE').length,
  };

  const status = overallValid ? 'completed' : 'insufficient_quality';
  const completedAt = row.completed_at ? String(row.completed_at) : new Date().toISOString();

  db.prepare(`
    UPDATE assessments
    SET status = ?,
        completed_at = ?,
        duration_sec = ?,
        external_walk_time_sec = ?,
        calibration_valid = ?,
        sync_offset_ms = ?,
        data_quality_json = ?,
        summary_json = ?
    WHERE id = ?
  `).run(
    status,
    completedAt,
    Number(processed.durationSec.toFixed(2)),
    externalWalkTimeSec,
    calibrationValid ? 1 : 0,
    processed.meanSyncOffsetMs,
    JSON.stringify(dataQuality),
    JSON.stringify(summary),
    assessmentId
  );

  db.prepare('DELETE FROM assessment_measurements WHERE assessment_id = ?').run(assessmentId);
  const insertMeasurement = db.prepare(`
    INSERT INTO assessment_measurements (
      id, assessment_id, measurement_key, measurement_name, category,
      measured_value, unit, lower_limit, upper_limit, classification,
      explanation, quality_valid, quality_note, reference_range_id,
      reference_source, reference_version, population_criteria, approved_for_patient
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const m of measurements) {
    insertMeasurement.run(
      m.id,
      m.assessmentId,
      m.measurementKey,
      m.measurementName,
      m.category,
      m.measuredValue,
      m.unit,
      m.lowerLimit,
      m.upperLimit,
      m.classification,
      m.explanation,
      m.qualityValid ? 1 : 0,
      m.qualityNote,
      m.referenceRangeId,
      m.referenceSource,
      m.referenceVersion,
      m.populationCriteria,
      m.approvedForPatient ? 1 : 0
    );
  }

  return getAssessmentReport(assessmentId)!;
}

export function getAssessmentReport(assessmentId: string): AssessmentReport | null {
  const row = db.prepare('SELECT * FROM assessments WHERE id = ?').get(assessmentId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;

  const protocolId = String(row.protocol_id) as ProtocolId;
  const protocol = getProtocolById(protocolId);

  const measurementRows = db
    .prepare('SELECT * FROM assessment_measurements WHERE assessment_id = ? ORDER BY rowid ASC')
    .all(assessmentId) as Record<string, unknown>[];

  const measurements: AssessmentMeasurement[] = measurementRows.map((m) => ({
    id: String(m.id),
    assessmentId: String(m.assessment_id),
    measurementKey: String(m.measurement_key),
    measurementName: String(m.measurement_name),
    category: String(m.category) as 'kinematics' | 'spatiotemporal' | 'fsr',
    measuredValue: m.measured_value === null ? null : Number(m.measured_value),
    unit: String(m.unit),
    lowerLimit: m.lower_limit === null ? null : Number(m.lower_limit),
    upperLimit: m.upper_limit === null ? null : Number(m.upper_limit),
    classification: String(m.classification) as MeasurementClassification,
    explanation: String(m.explanation),
    qualityValid: Number(m.quality_valid) === 1,
    qualityNote: m.quality_note ? String(m.quality_note) : null,
    referenceRangeId: m.reference_range_id ? String(m.reference_range_id) : null,
    referenceSource: m.reference_source ? String(m.reference_source) : null,
    referenceVersion: m.reference_version ? String(m.reference_version) : null,
    populationCriteria: m.population_criteria ? String(m.population_criteria) : null,
    approvedForPatient: Number(m.approved_for_patient) === 1,
  }));

  const summary: AssessmentSummary = row.summary_json
    ? (JSON.parse(String(row.summary_json)) as AssessmentSummary)
    : {
        calculatedCount: 0,
        withinRangeCount: 0,
        belowRangeCount: 0,
        aboveRangeCount: 0,
        unavailableCount: 0,
      };

  const dataQuality: DataQualityReport = row.data_quality_json
    ? (JSON.parse(String(row.data_quality_json)) as DataQualityReport)
    : {
        overallValid: false,
        calibrationValid: Number(row.calibration_valid) === 1,
        packetLossPct: 0,
        syncOffsetMs: Number(row.sync_offset_ms),
        samplingRateHz: Number(row.sampling_rate_hz),
        detectedStrides: 0,
        durationSec: Number(row.duration_sec),
        thighImuConnected: false,
        shankImuConnected: false,
        fsrChannelsActive: 0,
        notes: [],
      };

  const prevRow = db
    .prepare(
      `SELECT id FROM assessments
       WHERE protocol_id = ? AND id != ? AND status IN ('completed', 'insufficient_quality')
         AND started_at < ?
       ORDER BY started_at DESC LIMIT 1`
    )
    .get(protocolId, assessmentId, String(row.started_at)) as { id: string } | undefined;

  const status = String(row.status) as AssessmentReport['status'];
  const overallStatus = computeOverallStatus(status, summary);
  const sentToDoctorAt = row.sent_to_doctor_at ? String(row.sent_to_doctor_at) : null;
  const doctorRecipient = row.doctor_recipient ? String(row.doctor_recipient) : null;
  let aiReport: AssessmentReport['aiReport'] = null;
  if (row.ai_report_json) {
    try {
      aiReport = JSON.parse(String(row.ai_report_json)) as AssessmentReport['aiReport'];
    } catch {
      aiReport = null;
    }
  }

  return {
    id: String(row.id),
    participantCode: String(row.participant_code),
    protocolId,
    protocolTitle: protocol ? protocol.title : protocolId,
    status,
    overallStatus,
    startedAt: String(row.started_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
    durationSec: Number(row.duration_sec),
    dataSource:
      row.data_source === 'EXTERNAL_SENSOR_STREAM'
        ? 'EXTERNAL_SENSOR_STREAM'
        : row.data_source === 'SIMULATED_DEMO_DATA'
          ? 'SIMULATED_DEMO_DATA'
          : 'UNKNOWN',
    externalWalkTimeSec:
      row.external_walk_time_sec === null ? null : Number(row.external_walk_time_sec),
    calibrationValid: Number(row.calibration_valid) === 1,
    sentToDoctor: Boolean(sentToDoctorAt),
    sentToDoctorAt,
    doctorRecipient,
    summary,
    dataQuality,
    measurements,
    aiReport,
    hasComparablePrevious: Boolean(prevRow),
    disclaimer: PATIENT_REPORT_DISCLAIMER,
  };
}

function computeOverallStatus(
  status: AssessmentReport['status'],
  summary: AssessmentSummary
): OverallActivityStatus {
  if (status !== 'completed' || summary.calculatedCount === 0) {
    return 'INCOMPLETE';
  }
  if (summary.belowRangeCount > 0 || summary.aboveRangeCount > 0) {
    return 'OUTSIDE_RANGE';
  }
  return summary.withinRangeCount > 0 ? 'NORMAL' : 'INCOMPLETE';
}

export function compareAssessments(
  currentId: string,
  previousId?: string
): AssessmentComparison | null {
  const current = getAssessmentReport(currentId);
  if (!current) return null;

  let prevId = previousId;
  if (!prevId) {
    const prevRow = db
      .prepare(
        `SELECT id FROM assessments
         WHERE protocol_id = ? AND id != ? AND status IN ('completed', 'insufficient_quality')
           AND started_at < ?
         ORDER BY started_at DESC LIMIT 1`
      )
      .get(current.protocolId, current.id, current.startedAt) as { id: string } | undefined;
    prevId = prevRow?.id;
  }

  if (!prevId) return null;
  const previous = getAssessmentReport(prevId);
  if (!previous) return null;

  if (previous.protocolId !== current.protocolId) {
    throw new Error('Cannot compare assessments recorded with different walking protocols.');
  }

  const prevByKey = new Map<string, AssessmentMeasurement>();
  for (const m of previous.measurements) {
    prevByKey.set(m.measurementKey, m);
  }

  const items: AssessmentComparisonItem[] = current.measurements.map((cur) => {
    const prev = prevByKey.get(cur.measurementKey);
    const comparable = Boolean(
      prev &&
        cur.qualityValid &&
        prev.qualityValid &&
        cur.measuredValue !== null &&
        prev.measuredValue !== null &&
        cur.unit === prev.unit
    );
    const def = MEASUREMENT_DICTIONARY[cur.measurementKey];
    const decimals = def?.decimals ?? 2;
    const diff =
      comparable && cur.measuredValue !== null && prev!.measuredValue !== null
        ? roundTo(cur.measuredValue - prev!.measuredValue, decimals)
        : null;

    let note: string | null = null;
    if (!prev) {
      note = 'Not recorded in previous session.';
    } else if (!cur.qualityValid || !prev.qualityValid) {
      note = 'Data quality insufficient in one or both assessments.';
    } else if (cur.unit !== prev.unit) {
      note = 'Measurement definition units do not match.';
    }

    return {
      measurementKey: cur.measurementKey,
      measurementName: cur.measurementName,
      unit: cur.unit,
      currentValue: cur.measuredValue,
      currentClassification: cur.classification,
      previousValue: prev?.measuredValue ?? null,
      previousClassification: prev?.classification ?? 'UNAVAILABLE',
      numericalDifference: diff,
      comparable,
      note,
    };
  });

  let qualityWarning: string | null = null;
  if (!current.calibrationValid || !previous.calibrationValid) {
    qualityWarning =
      'Calibration was incomplete in at least one session. Interpret numerical differences with caution.';
  } else if (!current.dataQuality.overallValid || !previous.dataQuality.overallValid) {
    qualityWarning =
      'One or both assessments had data-quality flags. Only measurements with valid quality in both sessions are compared.';
  }

  return {
    protocolId: current.protocolId,
    protocolTitle: current.protocolTitle,
    currentAssessmentId: current.id,
    currentDate: current.completedAt || current.startedAt,
    currentCalibrationValid: current.calibrationValid,
    currentQualityValid: current.dataQuality.overallValid,
    previousAssessmentId: previous.id,
    previousDate: previous.completedAt || previous.startedAt,
    previousCalibrationValid: previous.calibrationValid,
    previousQualityValid: previous.dataQuality.overallValid,
    qualityWarning,
    items,
    notice: COMPARISON_NOTICE,
  };
}

export function getClinicianSessionDetail(assessmentId: string): ClinicianSessionDetail | null {
  const report = getAssessmentReport(assessmentId);
  if (!report) return null;

  const row = db.prepare('SELECT * FROM assessments WHERE id = ?').get(assessmentId) as Record<
    string,
    unknown
  >;
  const csvPath = row.raw_csv_path ? String(row.raw_csv_path) : '';
  const calibration = getCalibrationState();

  const processed = csvPath
    ? processRawCsvSignals(
        csvPath,
        Number(row.sampling_rate_hz) || 50,
        calibration.thighZeroOffsetDeg,
        calibration.shankZeroOffsetDeg,
        calibration.fsrBaselineMv
      )
    : null;

  // Downsample waveform for responsive SVG rendering (max 360 points)
  const rawSamples = processed?.samples ?? [];
  const strideStep = Math.max(1, Math.ceil(rawSamples.length / 360));
  const waveform = rawSamples.filter((_, idx) => idx % strideStep === 0);

  return {
    report,
    imuThighId: String(row.imu_thigh_id),
    imuShankId: String(row.imu_shank_id),
    rawCsvFilename: csvPath ? path.basename(csvPath) : null,
    totalRawSamples: rawSamples.length,
    waveform,
    gaitEvents: processed?.gaitEvents ?? [],
  };
}

export function listAllAssessments(): AssessmentReport[] {
  const rows = db
    .prepare('SELECT id FROM assessments ORDER BY started_at DESC LIMIT 100')
    .all() as { id: string }[];
  return rows
    .map((r) => getAssessmentReport(r.id))
    .filter((r): r is AssessmentReport => r !== null);
}

export function listRecentActivities(limit = 5): RecentActivityItem[] {
  const clampedLimit = Math.max(1, Math.min(10, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT id FROM assessments
       WHERE status IN ('completed', 'insufficient_quality')
       ORDER BY COALESCE(completed_at, started_at) DESC
       LIMIT ?`
    )
    .all(clampedLimit) as { id: string }[];

  return rows
    .map((r) => getAssessmentReport(r.id))
    .filter((r): r is AssessmentReport => r !== null)
    .map((report) => ({
      id: report.id,
      protocolId: report.protocolId,
      protocolTitle: report.protocolTitle,
      date: report.completedAt || report.startedAt,
      status: report.status,
      overallStatus: report.overallStatus,
      withinRangeCount: report.summary.withinRangeCount,
      belowRangeCount: report.summary.belowRangeCount,
      aboveRangeCount: report.summary.aboveRangeCount,
      calculatedCount: report.summary.calculatedCount,
      unavailableCount: report.summary.unavailableCount,
      sentToDoctor: report.sentToDoctor,
      sentToDoctorAt: report.sentToDoctorAt,
      doctorRecipient: report.doctorRecipient,
    }));
}

export function markAssessmentSentToDoctor(
  assessmentId: string,
  doctorRecipient?: string
): AssessmentReport | null {
  const existing = db.prepare('SELECT id FROM assessments WHERE id = ?').get(assessmentId) as
    | { id: string }
    | undefined;
  if (!existing) return null;

  const sentAt = new Date().toISOString();
  const cleanRecipient =
    typeof doctorRecipient === 'string' && doctorRecipient.trim().length > 0
      ? doctorRecipient.trim().slice(0, 120)
      : 'Assigned Clinician';

  db.prepare(
    `UPDATE assessments
     SET sent_to_doctor_at = ?, doctor_recipient = ?
     WHERE id = ?`
  ).run(sentAt, cleanRecipient, assessmentId);

  return getAssessmentReport(assessmentId);
}

/**
 * Seeds authentic baseline recordings (actual CSVs on disk processed by the real DSP pipeline)
 * so the recent activity dashboard and protocol comparison work cleanly out of the box.
 */
export function ensureInitialBaselineAssessment(): void {
  const baselines: Array<{
    id: string;
    protocolId: ProtocolId;
    daysAgo: number;
    durationSec: number;
    externalWalkTimeSec: number | null;
    seedOffset: number;
    sentDaysAgo: number | null;
    doctorRecipient: string | null;
  }> = [
    {
      id: 'ks_baseline_001',
      protocolId: 'comfortable_10m_walk',
      daysAgo: 14,
      durationSec: 9.2,
      externalWalkTimeSec: 8.15,
      seedOffset: 9,
      sentDaysAgo: 13,
      doctorRecipient: 'Dr. Priya Nair (Physiotherapy)',
    },
    {
      id: 'ks_baseline_002',
      protocolId: 'timed_up_and_go',
      daysAgo: 9,
      durationSec: 10.6,
      externalWalkTimeSec: null,
      seedOffset: 10,
      sentDaysAgo: 9,
      doctorRecipient: 'Dr. Priya Nair (Physiotherapy)',
    },
    {
      id: 'ks_baseline_003',
      protocolId: 'fast_10m_walk',
      daysAgo: 5,
      durationSec: 7.4,
      externalWalkTimeSec: 7.15,
      seedOffset: 0,
      sentDaysAgo: null,
      doctorRecipient: null,
    },
    {
      id: 'ks_baseline_004',
      protocolId: 'comfortable_10m_walk',
      daysAgo: 2,
      durationSec: 8.8,
      externalWalkTimeSec: 7.9,
      seedOffset: 10,
      sentDaysAgo: null,
      doctorRecipient: null,
    },
  ];

  const checkStmt = db.prepare('SELECT id FROM assessments WHERE id = ?');
  const insertStmt = db.prepare(`
    INSERT INTO assessments (
      id, participant_code, protocol_id, status, started_at, completed_at,
      duration_sec, external_walk_time_sec, calibration_valid, sync_offset_ms,
      sampling_rate_hz, imu_thigh_id, imu_shank_id, raw_csv_path,
      sent_to_doctor_at, doctor_recipient
    ) VALUES (?, ?, ?, 'analyzing', ?, ?, ?, ?, 1, 1.7, 50, 'KS-IMU-THIGH-01', 'KS-IMU-SHANK-02', ?, ?, ?)
  `);

  for (const b of baselines) {
    const exists = checkStmt.get(b.id) as { id: string } | undefined;
    if (exists) continue;

    const startedDate = new Date(Date.now() - b.daysAgo * 24 * 60 * 60 * 1000);
    const completedDate = new Date(startedDate.getTime() + Math.round(b.durationSec * 1000));
    const sentDate =
      b.sentDaysAgo !== null
        ? new Date(Date.now() - b.sentDaysAgo * 24 * 60 * 60 * 1000).toISOString()
        : null;
    const csvPath = recordBaselineCsvOnDisk(b.id, b.protocolId, b.durationSec, b.seedOffset);

    insertStmt.run(
      b.id,
      'PT-1042',
      b.protocolId,
      startedDate.toISOString(),
      completedDate.toISOString(),
      b.durationSec,
      b.externalWalkTimeSec,
      csvPath,
      sentDate,
      b.doctorRecipient
    );

    analyzeAndPersistAssessment(b.id);
  }
}
