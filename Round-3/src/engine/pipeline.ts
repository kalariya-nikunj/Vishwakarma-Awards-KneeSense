import type {
  FsrCalibrationPoint,
  ImuCalibrationParams,
  ProcessedSessionResult,
  ProtocolType,
  RawFsrSample,
  RawImuSample,
  SystemConfig
} from '../types/kneesense';
import { analyzeGait } from './gait';
import { generateSessionInsights } from './insights';
import { computeKneeKinematics } from './kinematics';
import { analyzePlantarPressure, fitFsrCalibrationCurve } from './pressure';
import { IDENTITY_QUAT } from './quaternion';
import { evaluateQualityGates } from './qualityGates';
import { synchronizeSensorStreams } from './sync';

export const ALGORITHM_VERSION = 'kneesense-dsp-1.0.0';

export function createDefaultSystemConfig(): SystemConfig {
  // Default 4-channel FSR calibration fitted on flexible insole test points
  const sampleCalPoints = (slopeNPerV: number): FsrCalibrationPoint[] => [
    { loadN: 0, voltageV: 0.12, trialIndex: 1 },
    { loadN: 0, voltageV: 0.13, trialIndex: 2 },
    { loadN: 100, voltageV: Number((0.12 + 100 / slopeNPerV).toFixed(3)), trialIndex: 1 },
    { loadN: 100, voltageV: Number((0.13 + 100 / slopeNPerV).toFixed(3)), trialIndex: 2 },
    { loadN: 250, voltageV: Number((0.12 + 250 / slopeNPerV).toFixed(3)), trialIndex: 1 },
    { loadN: 250, voltageV: Number((0.14 + 250 / slopeNPerV).toFixed(3)), trialIndex: 2 },
    { loadN: 450, voltageV: Number((0.12 + 450 / slopeNPerV).toFixed(3)), trialIndex: 1 },
    { loadN: 450, voltageV: Number((0.15 + 450 / slopeNPerV).toFixed(3)), trialIndex: 2 },
    { loadN: 600, voltageV: Number((0.12 + 600 / slopeNPerV).toFixed(3)), trialIndex: 1 },
    { loadN: 600, voltageV: Number((0.14 + 600 / slopeNPerV).toFixed(3)), trialIndex: 2 }
  ];

  return {
    imuDevices: [
      {
        slotId: 'IMU_1',
        deviceId: 'KS_L_THIGH',
        position: 'left_thigh',
        targetRateHz: 50,
        axisSign: { x: 1, y: 1, z: 1 },
        firmwareVersion: 'XIAO-nRF52840-v1.2',
        accelUnit: 'm/s2',
        gyroUnit: 'deg/s'
      },
      {
        slotId: 'IMU_2',
        deviceId: 'KS_L_SHANK',
        position: 'left_shank',
        targetRateHz: 50,
        axisSign: { x: 1, y: 1, z: 1 },
        firmwareVersion: 'XIAO-nRF52840-v1.2',
        accelUnit: 'm/s2',
        gyroUnit: 'deg/s'
      },
      {
        slotId: 'IMU_3',
        deviceId: 'KS_R_THIGH',
        position: 'right_thigh',
        targetRateHz: 50,
        axisSign: { x: 1, y: 1, z: 1 },
        firmwareVersion: 'XIAO-nRF52840-v1.2',
        accelUnit: 'm/s2',
        gyroUnit: 'deg/s'
      },
      {
        slotId: 'IMU_4',
        deviceId: 'KS_R_SHANK',
        position: 'right_shank',
        targetRateHz: 50,
        axisSign: { x: 1, y: 1, z: 1 },
        firmwareVersion: 'XIAO-nRF52840-v1.2',
        accelUnit: 'm/s2',
        gyroUnit: 'deg/s'
      }
    ],
    fsrChannels: [
      {
        channelId: 'FSR_1',
        label: 'Left Heel',
        enabled: true,
        foot: 'left',
        location: 'heel',
        sensorType: 'Thin-film FSR (16 mm)',
        adcResolutionBits: 12,
        adcRefVoltage: 3.3,
        contactAreaCm2: 2.01,
        calibration: fitFsrCalibrationCurve('FSR_1', sampleCalPoints(220), 'linear', 'flexible_insole', 2.01)
      },
      {
        channelId: 'FSR_2',
        label: 'Left Forefoot',
        enabled: true,
        foot: 'left',
        location: 'forefoot',
        sensorType: 'Thin-film FSR (16 mm)',
        adcResolutionBits: 12,
        adcRefVoltage: 3.3,
        contactAreaCm2: 2.01,
        calibration: fitFsrCalibrationCurve('FSR_2', sampleCalPoints(215), 'linear', 'flexible_insole', 2.01)
      },
      {
        channelId: 'FSR_3',
        label: 'Right Heel',
        enabled: true,
        foot: 'right',
        location: 'heel',
        sensorType: 'Thin-film FSR (16 mm)',
        adcResolutionBits: 12,
        adcRefVoltage: 3.3,
        contactAreaCm2: 2.01,
        calibration: fitFsrCalibrationCurve('FSR_3', sampleCalPoints(222), 'linear', 'flexible_insole', 2.01)
      },
      {
        channelId: 'FSR_4',
        label: 'Right Forefoot',
        enabled: true,
        foot: 'right',
        location: 'forefoot',
        sensorType: 'Thin-film FSR (16 mm)',
        adcResolutionBits: 12,
        adcRefVoltage: 3.3,
        contactAreaCm2: 2.01,
        calibration: fitFsrCalibrationCurve('FSR_4', sampleCalPoints(218), 'linear', 'flexible_insole', 2.01)
      }
    ],
    fusionAlgorithm: 'mahony_6axis',
    samplingTargetHz: 50,
    bandpassLowHz: 0.3,
    bandpassHighHz: 5.0,
    fsrContactThresholdN: 18,
    fsrHysteresisN: 6,
    refractoryPeriodMs: 380
  };
}

export function createDefaultCalibrations(config: SystemConfig): ImuCalibrationParams[] {
  return config.imuDevices.map((d) => ({
    slotId: d.slotId,
    position: d.position,
    gyroBiasDps: { x: 0, y: 0, z: 0 },
    gravityRef: { x: 0, y: -9.80665, z: 0 },
    neutralQuaternion: { ...IDENTITY_QUAT },
    flexionAxisLocal: { x: 0, y: 0, z: 1 },
    neutralStandingOffsetDeg: 0,
    stationaryStdDps: 0.42,
    calibratedAt: new Date().toISOString(),
    valid: true,
    notes: 'Default neutral standing alignment (re-calibrate on physical participant mounting).'
  }));
}

/**
 * End-to-end deterministic biomechanical pipeline.
 * Preserves raw inputs untouched so sessions can be non-destructively reprocessed at any time.
 */
export function processSessionData(params: {
  rawImu: RawImuSample[];
  rawFsr: RawFsrSample[];
  protocol: ProtocolType;
  config: SystemConfig;
  calibrations: ImuCalibrationParams[];
  referenceDistanceM: number | null;
}): ProcessedSessionResult {
  const { rawImu, rawFsr, protocol, config, calibrations, referenceDistanceM } = params;

  // Stage 1: Multi-device clock synchronization and resampling
  const { frames, report: syncReport } = synchronizeSensorStreams(
    rawImu,
    rawFsr,
    config.imuDevices,
    config.fsrChannels,
    calibrations,
    config.samplingTargetHz
  );

  // Stage 2: 6-axis sensor fusion & bilateral relative knee kinematics
  const knee = computeKneeKinematics(
    frames,
    config.imuDevices,
    calibrations,
    config.samplingTargetHz,
    config.fusionAlgorithm
  );

  // Stage 3: FSR adaptive filtering, calibration force & impulse analysis
  const pressure = analyzePlantarPressure(
    frames,
    config.fsrChannels,
    config.samplingTargetHz,
    config.fsrContactThresholdN
  );

  // Stage 4: Dual-mode gait event detection & cycle analysis
  const gait = analyzeGait(
    frames,
    knee.waveform,
    config.fsrChannels,
    config.samplingTargetHz,
    referenceDistanceM,
    {
      contactThresholdN: config.fsrContactThresholdN,
      hysteresisN: config.fsrHysteresisN,
      refractoryPeriodMs: config.refractoryPeriodMs,
      bandpassLowHz: config.bandpassLowHz,
      bandpassHighHz: config.bandpassHighHz
    }
  );

  // Stage 5: 6-gate signal quality validation
  const qualityReport = evaluateQualityGates({
    protocol,
    imuConfigs: config.imuDevices,
    calibrations,
    syncReport,
    leftKnee: knee.left,
    rightKnee: knee.right,
    gait,
    pressure
  });

  // Enforce WITHHELD discipline if critical gates failed
  if (!qualityReport.canInterpretKneeAngles) {
    knee.left.qualityStatus = 'WITHHELD';
    knee.right.qualityStatus = 'WITHHELD';
  }

  // Stage 6: Transparent rule-based research insights
  const insights = generateSessionInsights({
    leftKnee: knee.left,
    rightKnee: knee.right,
    gait,
    pressure,
    quality: qualityReport
  });

  // Downsample preview waveforms (<= 450 points) so JSON payloads remain fast & responsive
  const stride = Math.max(1, Math.floor(frames.length / 450));
  const compactKneeWaveform = knee.waveform.filter((_, idx) => idx % stride === 0);
  const imuPreviewWaveforms = frames
    .filter((_, idx) => idx % stride === 0)
    .map((f) => ({
      t: f.t,
      lThighAy: f.leftThigh ? Number(f.leftThigh.ay.toFixed(2)) : undefined,
      lThighGz: f.leftThigh ? Number(f.leftThigh.gz.toFixed(1)) : undefined,
      lShankAy: f.leftShank ? Number(f.leftShank.ay.toFixed(2)) : undefined,
      lShankGz: f.leftShank ? Number(f.leftShank.gz.toFixed(1)) : undefined,
      rThighAy: f.rightThigh ? Number(f.rightThigh.ay.toFixed(2)) : undefined,
      rThighGz: f.rightThigh ? Number(f.rightThigh.gz.toFixed(1)) : undefined,
      rShankAy: f.rightShank ? Number(f.rightShank.ay.toFixed(2)) : undefined,
      rShankGz: f.rightShank ? Number(f.rightShank.gz.toFixed(1)) : undefined
    }));

  return {
    algorithmVersion: ALGORITHM_VERSION,
    processedAt: new Date().toISOString(),
    durationS: syncReport.durationS,
    syncReport,
    qualityReport,
    kneeKinematics: {
      left: knee.left,
      right: knee.right,
      waveform: compactKneeWaveform,
      bilateralRomDiffDeg: knee.bilateralRomDiffDeg
    },
    gait,
    pressure,
    insights,
    imuPreviewWaveforms
  };
}
