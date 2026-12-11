import { describe, expect, it } from 'vitest';
import {
  generateSyntheticTrial,
  parseKneeSenseCsv,
  serializeRawSamplesToCsv
} from '../src/engine/csvParser';
import { adaptiveWeightedSlidingFilter, butterworthBandpass } from '../src/engine/filters';
import { compareSessionsWithinSubject } from '../src/engine/insights';
import { computeStationaryImuCalibration, hasValidLegAssignment } from '../src/engine/kinematics';
import {
  createDefaultCalibrations,
  createDefaultSystemConfig,
  processSessionData
} from '../src/engine/pipeline';
import { fitFsrCalibrationCurve } from '../src/engine/pressure';
import {
  extractTwistAngleRad,
  quatFromAxisAngle,
  quatInverse,
  quatMultiply,
  quatNormalize
} from '../src/engine/quaternion';
import { runSyntheticValidationSuite } from '../src/engine/validation';
import { KneeSenseDatabase } from '../src/server/db';

describe('KneeSense Quaternion & 6-Axis Kinematics', () => {
  it('normalizes quaternions and recovers exact relative twist angle', () => {
    const axis = { x: 0, y: 0, z: 1 };
    const qThigh = quatFromAxisAngle(axis, (15 * Math.PI) / 180);
    const qShank = quatFromAxisAngle(axis, (-45 * Math.PI) / 180); // 60 deg knee flexion
    const qRel = quatNormalize(quatMultiply(quatInverse(qThigh), qShank));
    const deg = (extractTwistAngleRad(qRel, axis) * 180) / Math.PI;
    expect(Math.abs(Math.abs(deg) - 60)).toBeLessThan(0.05);
  });

  it('rejects duplicate anatomical leg assignments', () => {
    const cfg = createDefaultSystemConfig();
    cfg.imuDevices[0].position = 'left_thigh';
    cfg.imuDevices[1].position = 'left_thigh';
    const check = hasValidLegAssignment('left', cfg.imuDevices);
    expect(check.valid).toBe(false);
  });

  it('accepts stationary calibration and rejects excessive movement during calibration', () => {
    const cfg = createDefaultSystemConfig();
    const quiet = generateSyntheticTrial({
      protocol: 'stationary_calibration',
      durationS: 2.0,
      sampleRateHz: 50,
      noiseLevel: 0.05,
      seed: 11,
      imuConfigs: [cfg.imuDevices[0]],
      fsrConfigs: []
    });
    const okRes = computeStationaryImuCalibration(cfg.imuDevices[0], quiet.imuSamples);
    expect(okRes.accepted).toBe(true);
    expect(okRes.params.stationaryStdDps).toBeLessThan(2);

    const noisy = generateSyntheticTrial({
      protocol: 'stationary_calibration',
      durationS: 2.0,
      sampleRateHz: 50,
      noiseLevel: 6.0,
      seed: 12,
      imuConfigs: [cfg.imuDevices[0]],
      fsrConfigs: []
    });
    const badRes = computeStationaryImuCalibration(cfg.imuDevices[0], noisy.imuSamples);
    expect(badRes.accepted).toBe(false);
  });

  it('tracks synthetic known walking knee angles with low RMSE and zero-movement stays near zero', () => {
    const suite = runSyntheticValidationSuite();
    expect(suite.angleValidation.maeDeg).toBeLessThan(3.0);
    expect(suite.angleValidation.rmseDeg).toBeLessThan(3.5);
    expect(suite.gaitValidation.passed).toBe(true);
    expect(suite.fsrValidation.passed).toBe(true);

    const cfg = createDefaultSystemConfig();
    const cals = createDefaultCalibrations(cfg);
    const still = generateSyntheticTrial({
      protocol: 'stationary_calibration',
      durationS: 4,
      sampleRateHz: 50,
      noiseLevel: 0.03,
      seed: 19,
      imuConfigs: cfg.imuDevices,
      fsrConfigs: cfg.fsrChannels
    });
    const processed = processSessionData({
      rawImu: still.imuSamples,
      rawFsr: still.fsrSamples,
      protocol: 'stationary_calibration',
      config: cfg,
      calibrations: cals,
      referenceDistanceM: null
    });
    expect(processed.kneeKinematics.left.romDeg ?? 99).toBeLessThan(2.5);
    expect(processed.kneeKinematics.right.romDeg ?? 99).toBeLessThan(2.5);
  });
});

describe('KneeSense Synchronization, Packet Loss & Filters', () => {
  it('synchronizes four IMUs with distinct startup offsets and measures packet loss', () => {
    const cfg = createDefaultSystemConfig();
    const cals = createDefaultCalibrations(cfg);
    const trial = generateSyntheticTrial({
      protocol: 'normal_walking',
      durationS: 10,
      sampleRateHz: 50,
      packetLossRate: 0.08,
      clockOffsetMs: {
        IMU_1: 1585000,
        IMU_2: 1602800,
        IMU_3: 240100,
        IMU_4: 991200
      },
      seed: 55,
      imuConfigs: cfg.imuDevices,
      fsrConfigs: cfg.fsrChannels
    });

    const processed = processSessionData({
      rawImu: trial.imuSamples,
      rawFsr: trial.fsrSamples,
      protocol: 'normal_walking',
      config: cfg,
      calibrations: cals,
      referenceDistanceM: 10
    });

    expect(processed.syncReport.devices.every((d) => d.connected)).toBe(true);
    expect(processed.syncReport.devices.some((d) => d.packetLossPct > 3)).toBe(true);
    expect(processed.qualityReport.gates[0].status).not.toBe('COMPLETE');
  });

  it('preserves sharp step peaks in adaptive weighted sliding filter and attenuates noise in bandpass', () => {
    const stepSignal = [0, 0, 0, 0, 100, 100, 100, 100, 0, 0, 0];
    const filtered = adaptiveWeightedSlidingFilter(stepSignal, 2, 2.0);
    // Sharp peak plateau should remain close to 100
    expect(filtered[5]).toBeGreaterThan(95);

    // 1.5 Hz walking sine + 18 Hz high-frequency noise at 50 Hz sampling
    const sig = Array.from({ length: 200 }, (_, i) => {
      const t = i / 50;
      return Math.sin(2 * Math.PI * 1.5 * t) + 0.5 * Math.sin(2 * Math.PI * 18 * t);
    });
    const bp = butterworthBandpass(sig, 50, 0.3, 5.0);
    const rmsOut = Math.sqrt(bp.slice(40, 160).reduce((s, v) => s + v * v, 0) / 120);
    // Pure 1.5 Hz sine RMS is ~0.707; 18 Hz noise should be strongly suppressed
    expect(rmsOut).toBeGreaterThan(0.55);
    expect(rmsOut).toBeLessThan(0.82);
  });
});

describe('KneeSense Gait Model & FSR Calibration', () => {
  it('uses FULL_5_EVENT with heel+forefoot FSR and REDUCED_2_EVENT with single FSR or IMU-only', () => {
    const cfg = createDefaultSystemConfig();
    const cals = createDefaultCalibrations(cfg);
    const trial = generateSyntheticTrial({
      protocol: 'normal_walking',
      durationS: 10,
      sampleRateHz: 50,
      cadenceSpm: 100,
      seed: 77,
      imuConfigs: cfg.imuDevices,
      fsrConfigs: cfg.fsrChannels
    });

    const fullRes = processSessionData({
      rawImu: trial.imuSamples,
      rawFsr: trial.fsrSamples,
      protocol: 'normal_walking',
      config: cfg,
      calibrations: cals,
      referenceDistanceM: 8.5
    });
    expect(fullRes.gait.eventModel).toBe('FULL_5_EVENT');
    expect(fullRes.gait.walkingSpeedValidation).toBe('REFERENCE_VALIDATED');
    expect(fullRes.gait.cycles.some((c) => Boolean(c.subPhases))).toBe(true);

    // Now disable forefoot sensors (only 1 channel per foot) -> must downgrade cleanly to REDUCED_2_EVENT
    const reducedCfg = createDefaultSystemConfig();
    reducedCfg.fsrChannels.forEach((c) => {
      if (c.location === 'forefoot') c.enabled = false;
    });
    const reducedRes = processSessionData({
      rawImu: trial.imuSamples,
      rawFsr: trial.fsrSamples,
      protocol: 'normal_walking',
      config: reducedCfg,
      calibrations: cals,
      referenceDistanceM: null
    });
    expect(reducedRes.gait.eventModel).toBe('REDUCED_2_EVENT');
    expect(reducedRes.gait.walkingSpeedMs).toBeNull();
    expect(reducedRes.gait.cycles.every((c) => c.subPhases === undefined)).toBe(true);
  });

  it('fits FSR calibration curves and withholds kPa if contact area is absent', () => {
    const fit = fitFsrCalibrationCurve(
      'FSR_TEST',
      [
        { loadN: 0, voltageV: 0.1, trialIndex: 1 },
        { loadN: 50, voltageV: 0.6, trialIndex: 1 },
        { loadN: 100, voltageV: 1.1, trialIndex: 1 }
      ],
      'linear',
      'flexible_insole'
    );
    expect(fit.rSquared).toBeGreaterThan(0.999);
    expect(fit.contactAreaCm2).toBeUndefined();
  });
});

describe('KneeSense CSV Parser & SQLite Persistence', () => {
  it('parses the legacy 2-node KneeSense CSV format (KS_THIGH & KS_SHANK)', () => {
    const sampleCsv = [
      'host_time_s,device,device_t_ms,ax_ms2,ay_ms2,az_ms2,gx_dps,gy_dps,gz_dps,accel_mag_ms2',
      '0.102567,KS_THIGH,1585099,-1.89,-9.33,2.39,24.18,-43.4,1.42,9.707265',
      '0.122567,KS_THIGH,1585119,-2.02,-9.05,2.33,25.93,-41.89,3.45,9.560952',
      '0.102798,KS_SHANK,160288,1.79,9.93,-2.09,-49.97,64.48,49.94,10.30423',
      '0.122798,KS_SHANK,160308,1.37,10.0,-1.8,-57.6,59.02,58.76,10.25265'
    ].join('\n');

    const parsed = parseKneeSenseCsv(sampleCsv);
    expect(parsed.imuSamples.length).toBe(4);
    expect(parsed.detectedDevices).toContain('KS_THIGH');
    expect(parsed.detectedDevices).toContain('KS_SHANK');
    expect(parsed.skippedRows).toBe(0);
  });

  it('persists sessions in SQLite, preserves raw CSV, and supports within-subject comparison', () => {
    const memDb = new KneeSenseDatabase(':memory:');
    const sessions = memDb.listSessions();
    expect(sessions.length).toBeGreaterThanOrEqual(2);

    const walking = sessions.filter((s) => s.protocol === 'normal_walking');
    const baseline = walking.find((s) => s.isBaseline)!;
    const followup = walking.find((s) => !s.isBaseline)!;

    const rawCsv = memDb.getRawCsv(baseline.id);
    expect(rawCsv).toContain('host_time_s,device,device_t_ms');

    const comparison = compareSessionsWithinSubject(baseline, followup);
    expect(comparison.compatible).toBe(true);
    expect(comparison.deltas.length).toBeGreaterThan(5);

    // Cross-protocol comparison must be rejected
    const sts = sessions.find((s) => s.protocol === 'sit_to_stand')!;
    const invalidComp = compareSessionsWithinSubject(baseline, sts);
    expect(invalidComp.compatible).toBe(false);

    // Roundtrip CSV serialization check
    const parsed = parseKneeSenseCsv(rawCsv!);
    const reserialized = serializeRawSamplesToCsv(parsed.imuSamples, parsed.fsrSamples);
    expect(reserialized.split('\n').length).toBeGreaterThan(100);

    memDb.close();
  });
});
