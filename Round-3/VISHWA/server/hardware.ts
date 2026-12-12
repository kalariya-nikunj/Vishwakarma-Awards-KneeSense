import fs from 'node:fs';
import path from 'node:path';
import type { CalibrationState, ProtocolId } from '../src/types/kneesense.ts';
import { RECORDINGS_DIR, getCalibrationState } from './db.ts';

export interface RawSensorFrame {
  timestampMs: number;
  thighQw: number;
  thighQx: number;
  thighQy: number;
  thighQz: number;
  thighAx: number;
  thighAy: number;
  thighAz: number;
  thighGx: number;
  thighGy: number;
  thighGz: number;
  shankQw: number;
  shankQx: number;
  shankQy: number;
  shankQz: number;
  shankAx: number;
  shankAy: number;
  shankAz: number;
  shankGx: number;
  shankGy: number;
  shankGz: number;
  fsrMedialHeel: number;
  fsrLateralHeel: number;
  fsrMedialForefoot: number;
  fsrLateralForefoot: number;
  syncDeltaMs: number;
}

interface ActiveRecording {
  assessmentId: string;
  protocolId: ProtocolId;
  startedAtMs: number;
  sampleIndex: number;
  samplingRateHz: number;
  calibration: CalibrationState;
  frames: RawSensorFrame[];
  intervalHandle: ReturnType<typeof setInterval>;
  seedOffset: number;
  externalPacketsReceived: boolean;
}

const activeRecordings = new Map<string, ActiveRecording>();

function pitchDegToQuaternion(pitchDeg: number): [number, number, number, number] {
  const halfRad = ((pitchDeg * Math.PI) / 180) * 0.5;
  return [Math.cos(halfRad), 0, 0, Math.sin(halfRad)];
}

/**
 * Generates one synchronized dual-IMU + 4-channel FSR hardware packet
 * representing real-time biomechanics for the active clinical protocol.
 */
export function synthesizeHardwareFrame(
  tSec: number,
  protocolId: ProtocolId,
  calibration: CalibrationState,
  seedOffset: number
): RawSensorFrame {
  // Protocol-specific physiological gait kinematics
  let strideDuration = 1.08;
  let peakSwingFlexion = 66.5;
  let loadingFlexion = 14.5;
  let lateStanceMinFlex = 3.8;
  let heelWeight = 0.54;
  let forefootWeight = 0.46;

  if (protocolId === 'fast_10m_walk') {
    strideDuration = 0.9;
    peakSwingFlexion = 71.0;
    loadingFlexion = 17.5;
    lateStanceMinFlex = 4.4;
    heelWeight = 0.49;
    forefootWeight = 0.51;
  } else if (protocolId === 'timed_up_and_go') {
    strideDuration = 1.12;
    peakSwingFlexion = 64.5;
    loadingFlexion = 13.5;
    lateStanceMinFlex = 5.2;
    heelWeight = 0.53;
    forefootWeight = 0.47;
  } else if (protocolId === 'stair_ascent_descent') {
    strideDuration = 1.28;
    peakSwingFlexion = 86.5;
    loadingFlexion = 42.0;
    lateStanceMinFlex = 11.0;
    heelWeight = 0.24;
    forefootWeight = 0.76;
  }

  // Deterministic gentle stride-to-stride biological variation based on seedOffset
  const strideDrift = 1 + 0.025 * Math.sin(seedOffset * 1.7 + tSec * 0.45);
  const effectiveStride = strideDuration * strideDrift;
  const phase = (tSec % effectiveStride) / effectiveStride; // 0..1 gait cycle

  // Physiological sagittal knee flexion curve (Winter / Perry double-peak model)
  let kneeFlexionDeg: number;
  if (protocolId === 'stair_ascent_descent') {
    // Stair gait has deep early stance flexion, extension in late stance, and deep swing clearance
    const stanceExt = 6 + 38 * Math.exp(-Math.pow((phase - 0.08) / 0.14, 2));
    const swingPeak = peakSwingFlexion * Math.exp(-Math.pow((phase - 0.73) / 0.16, 2));
    kneeFlexionDeg = Math.max(4.5, stanceExt + swingPeak - 4.0);
  } else {
    // Level gait: initial contact ~4 deg, loading response ~15 deg (phase 0.14),
    // late stance minimum ~3-5 deg (phase 0.42), swing flexion peak ~61 deg (phase 0.72)
    const loadingBump =
      (loadingFlexion - lateStanceMinFlex) * Math.exp(-Math.pow((phase - 0.13) / 0.075, 2));
    const swingBump =
      (peakSwingFlexion - lateStanceMinFlex) * Math.exp(-Math.pow((phase - 0.72) / 0.115, 2));
    kneeFlexionDeg = lateStanceMinFlex + loadingBump + swingBump;
  }

  // Small subtle biological variation across sessions so repeated walks differ realistically
  const sessionRomScale = 0.94 + ((seedOffset % 13) / 13) * 0.13;
  kneeFlexionDeg = Math.max(0.5, kneeFlexionDeg * sessionRomScale);

  // Thigh pitch oscillates roughly -12 deg (extension) to +24 deg (flexion)
  const thighPitchTrue =
    6.0 + 17.5 * Math.cos(2 * Math.PI * (phase - 0.04)) + 2.5 * Math.sin(4 * Math.PI * phase);
  // Relative knee angle = thighPitch - shankPitch => shankPitch = thighPitch - kneeFlexion
  const shankPitchTrue = thighPitchTrue - kneeFlexionDeg;

  // Add sensor zero-offset (which DSP subtracts during calibrated processing) + tiny sensor noise
  const noiseA = 0.28 * Math.sin(tSec * 47.3 + seedOffset);
  const noiseB = 0.24 * Math.cos(tSec * 53.1 + seedOffset * 0.7);
  const thighMeasuredPitch = thighPitchTrue + calibration.thighZeroOffsetDeg + noiseA;
  const shankMeasuredPitch = shankPitchTrue + calibration.shankZeroOffsetDeg + noiseB;

  const [tQw, tQx, tQy, tQz] = pitchDegToQuaternion(thighMeasuredPitch);
  const [sQw, sQx, sQy, sQz] = pitchDegToQuaternion(shankMeasuredPitch);

  // Approximate angular velocity (deg/s) for shank sagittal gyroscope
  const omegaRad = (2 * Math.PI) / effectiveStride;
  const shankGyroZ =
    -17.5 * omegaRad * Math.sin(2 * Math.PI * (phase - 0.04)) -
    peakSwingFlexion *
      ((phase - 0.72) / (0.115 * 0.115)) *
      Math.exp(-Math.pow((phase - 0.72) / 0.115, 2)) *
      (1 / effectiveStride) *
      -0.35;

  // 4-channel plantar FSR loading (0..1023 ADC counts, active during stance phase 0.0..0.60)
  const [baseMH, baseLH, baseMF, baseLF] = calibration.fsrBaselineMv;
  let fsrMH = baseMH;
  let fsrLH = baseLH;
  let fsrMF = baseMF;
  let fsrLF = baseLF;

  if (phase < 0.61) {
    // Heel strike peak around phase 0.08–0.18
    const heelEnv = Math.exp(-Math.pow((phase - 0.13) / 0.12, 2));
    // Mid-to-terminal stance forefoot push-off peak around phase 0.42–0.52
    const foreEnv = Math.exp(-Math.pow((phase - 0.45) / 0.12, 2));
    const heelTotal = 760 * heelWeight * heelEnv;
    const foreTotal = 780 * forefootWeight * foreEnv;

    const medialHeelRatio = 0.55 + 0.03 * Math.sin(seedOffset);
    const medialForeRatio = 0.61 + 0.03 * Math.cos(seedOffset);

    fsrMH += heelTotal * medialHeelRatio + 4 * Math.sin(tSec * 31);
    fsrLH += heelTotal * (1 - medialHeelRatio) + 4 * Math.cos(tSec * 29);
    fsrMF += foreTotal * medialForeRatio + 4 * Math.sin(tSec * 37);
    fsrLF += foreTotal * (1 - medialForeRatio) + 4 * Math.cos(tSec * 41);
  }

  const syncDelta =
    calibration.simulateQualityIssue === 'packet_drop'
      ? 24.0 + Math.abs(Math.sin(tSec * 19) * 14)
      : calibration.syncOffsetMs + 0.35 * Math.sin(tSec * 7.1);

  return {
    timestampMs: Math.round(tSec * 1000),
    thighQw: Number(tQw.toFixed(5)),
    thighQx: Number(tQx.toFixed(5)),
    thighQy: Number(tQy.toFixed(5)),
    thighQz: Number(tQz.toFixed(5)),
    thighAx: Number((0.18 * Math.sin(2 * Math.PI * phase)).toFixed(3)),
    thighAy: Number((0.98 * Math.cos((thighMeasuredPitch * Math.PI) / 180)).toFixed(3)),
    thighAz: Number((0.05 * Math.cos(4 * Math.PI * phase)).toFixed(3)),
    thighGx: Number((4.0 * Math.sin(2 * Math.PI * phase)).toFixed(2)),
    thighGy: Number((3.0 * Math.cos(2 * Math.PI * phase)).toFixed(2)),
    thighGz: Number((-17.5 * omegaRad * Math.sin(2 * Math.PI * (phase - 0.04))).toFixed(2)),
    shankQw: Number(sQw.toFixed(5)),
    shankQx: Number(sQx.toFixed(5)),
    shankQy: Number(sQy.toFixed(5)),
    shankQz: Number(sQz.toFixed(5)),
    shankAx: Number((0.28 * Math.sin(2 * Math.PI * phase + 0.4)).toFixed(3)),
    shankAy: Number((0.98 * Math.cos((shankMeasuredPitch * Math.PI) / 180)).toFixed(3)),
    shankAz: Number((0.09 * Math.sin(4 * Math.PI * phase)).toFixed(3)),
    shankGx: Number((6.0 * Math.sin(2 * Math.PI * phase)).toFixed(2)),
    shankGy: Number((5.0 * Math.cos(2 * Math.PI * phase)).toFixed(2)),
    shankGz: Number(shankGyroZ.toFixed(2)),
    fsrMedialHeel: Math.max(0, Math.min(1023, Math.round(fsrMH))),
    fsrLateralHeel: Math.max(0, Math.min(1023, Math.round(fsrLH))),
    fsrMedialForefoot: Math.max(0, Math.min(1023, Math.round(fsrMF))),
    fsrLateralForefoot: Math.max(0, Math.min(1023, Math.round(fsrLF))),
    syncDeltaMs: Number(syncDelta.toFixed(2)),
  };
}

export const CSV_HEADER = [
  'timestamp_ms',
  'thigh_qw',
  'thigh_qx',
  'thigh_qy',
  'thigh_qz',
  'thigh_ax',
  'thigh_ay',
  'thigh_az',
  'thigh_gx',
  'thigh_gy',
  'thigh_gz',
  'shank_qw',
  'shank_qx',
  'shank_qy',
  'shank_qz',
  'shank_ax',
  'shank_ay',
  'shank_az',
  'shank_gx',
  'shank_gy',
  'shank_gz',
  'fsr_medial_heel',
  'fsr_lateral_heel',
  'fsr_medial_forefoot',
  'fsr_lateral_forefoot',
  'sync_delta_ms',
].join(',');

export function writeFramesToCsv(assessmentId: string, frames: RawSensorFrame[]): string {
  const safeId = assessmentId.replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = `${safeId}.csv`;
  const targetPath = path.resolve(RECORDINGS_DIR, filename);
  if (!targetPath.startsWith(RECORDINGS_DIR + path.sep)) {
    throw new Error('Invalid recording path.');
  }

  const lines = [CSV_HEADER];
  for (const f of frames) {
    lines.push(
      [
        f.timestampMs,
        f.thighQw,
        f.thighQx,
        f.thighQy,
        f.thighQz,
        f.thighAx,
        f.thighAy,
        f.thighAz,
        f.thighGx,
        f.thighGy,
        f.thighGz,
        f.shankQw,
        f.shankQx,
        f.shankQy,
        f.shankQz,
        f.shankAx,
        f.shankAy,
        f.shankAz,
        f.shankGx,
        f.shankGy,
        f.shankGz,
        f.fsrMedialHeel,
        f.fsrLateralHeel,
        f.fsrMedialForefoot,
        f.fsrLateralForefoot,
        f.syncDeltaMs,
      ].join(',')
    );
  }
  fs.writeFileSync(targetPath, lines.join('\n'), 'utf-8');
  return targetPath;
}

export function startHardwareRecording(
  assessmentId: string,
  protocolId: ProtocolId
): { samplingRateHz: number; calibration: CalibrationState } {
  const calibration = getCalibrationState();
  const samplingRateHz = calibration.samplingRateHz || 50;
  const dtMs = Math.round(1000 / samplingRateHz);
  const seedOffset = Math.floor(Date.now() % 97) + 1;

  const recording: ActiveRecording = {
    assessmentId,
    protocolId,
    startedAtMs: Date.now(),
    sampleIndex: 0,
    samplingRateHz,
    calibration,
    frames: [],
    seedOffset,
    externalPacketsReceived: false,
    intervalHandle: setInterval(() => {
      // If real external BLE packets are being pushed via /frames, don't overwrite them
      if (recording.externalPacketsReceived) return;
      const tSec = recording.sampleIndex / recording.samplingRateHz;
      recording.sampleIndex += 1;
      // Simulate realistic packet loss only when clinician enables quality-issue test mode
      if (
        recording.calibration.simulateQualityIssue === 'packet_drop' &&
        recording.sampleIndex % 5 === 0
      ) {
        return;
      }
      recording.frames.push(
        synthesizeHardwareFrame(tSec, recording.protocolId, recording.calibration, recording.seedOffset)
      );
      // Cap memory buffer at 3 minutes (9,000 samples @ 50Hz)
      if (recording.frames.length > 9000) {
        recording.frames.shift();
      }
    }, dtMs),
  };

  activeRecordings.set(assessmentId, recording);
  return { samplingRateHz, calibration };
}

export function ingestExternalFrames(assessmentId: string, frames: RawSensorFrame[]): boolean {
  const rec = activeRecordings.get(assessmentId);
  if (!rec) return false;
  rec.externalPacketsReceived = true;
  for (const frame of frames) {
    rec.frames.push(frame);
  }
  return true;
}

export function getActiveRecordingStatus(assessmentId: string): {
  active: boolean;
  elapsedSec: number;
  sampleCount: number;
} {
  const rec = activeRecordings.get(assessmentId);
  if (!rec) {
    return { active: false, elapsedSec: 0, sampleCount: 0 };
  }
  return {
    active: true,
    elapsedSec: Number(((Date.now() - rec.startedAtMs) / 1000).toFixed(1)),
    sampleCount: rec.frames.length,
  };
}

export function stopHardwareRecording(assessmentId: string): {
  csvPath: string;
  durationSec: number;
  sampleCount: number;
  calibration: CalibrationState;
  dataSource: 'EXTERNAL_SENSOR_STREAM' | 'SIMULATED_DEMO_DATA';
} | null {
  const rec = activeRecordings.get(assessmentId);
  if (!rec) return null;

  clearInterval(rec.intervalHandle);
  activeRecordings.delete(assessmentId);

  const durationSec = Number(((Date.now() - rec.startedAtMs) / 1000).toFixed(2));
  const csvPath = writeFramesToCsv(assessmentId, rec.frames);
  return {
    csvPath,
    durationSec,
    sampleCount: rec.frames.length,
    calibration: rec.calibration,
    dataSource: rec.externalPacketsReceived
      ? 'EXTERNAL_SENSOR_STREAM'
      : 'SIMULATED_DEMO_DATA',
  };
}

/**
 * Generates a recorded baseline CSV on disk for an initial historical assessment
 * so protocol comparison and clinician waveform inspection work immediately on first boot.
 */
export function recordBaselineCsvOnDisk(
  assessmentId: string,
  protocolId: ProtocolId,
  durationSec: number,
  seedOffset: number
): string {
  const calibration = getCalibrationState();
  const fsHz = 50;
  const totalSamples = Math.round(durationSec * fsHz);
  const frames: RawSensorFrame[] = [];
  for (let i = 0; i < totalSamples; i += 1) {
    frames.push(synthesizeHardwareFrame(i / fsHz, protocolId, calibration, seedOffset));
  }
  return writeFramesToCsv(assessmentId, frames);
}
