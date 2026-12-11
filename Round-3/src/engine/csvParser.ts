import type {
  FsrChannelConfig,
  ImuDeviceConfig,
  ProtocolType,
  Quaternion,
  RawFsrSample,
  RawImuSample
} from '../types/kneesense';
import {
  quatFromAxisAngle,
  quatMultiply,
  quatRotateVector,
  quatConjugate
} from './quaternion';

export interface ParsedCsvDataset {
  imuSamples: RawImuSample[];
  fsrSamples: RawFsrSample[];
  detectedDevices: string[];
  detectedFsrChannels: string[];
  rowCount: number;
  skippedRows: number;
  warnings: string[];
}

/**
 * Parse KneeSense CSV logs.
 * Directly supports the recorded prototype CSV schema:
 *   host_time_s, device, device_t_ms, ax_ms2, ay_ms2, az_ms2, gx_dps, gy_dps, gz_dps, accel_mag_ms2
 * as well as extended 4-IMU + optional FSR channel columns (fsr_1_v, fsr_2_v, ...) or FSR rows.
 */
export function parseKneeSenseCsv(csvText: string): ParsedCsvDataset {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0 && !l.trim().startsWith('#'));

  if (lines.length < 2) {
    return {
      imuSamples: [],
      fsrSamples: [],
      detectedDevices: [],
      detectedFsrChannels: [],
      rowCount: 0,
      skippedRows: 0,
      warnings: ['CSV file contains no data rows.']
    };
  }

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const col = (candidates: string[]) => {
    for (const name of candidates) {
      const idx = headers.indexOf(name);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const idxHostT = col(['host_time_s', 'timestamp_s', 'time_s', 'time']);
  const idxDevice = col(['device', 'device_id', 'sensor', 'node']);
  const idxDevMs = col(['device_t_ms', 'device_time_ms', 't_ms', 'millis']);
  const idxSeq = col(['seq', 'seq_num', 'packet_id']);
  const idxAx = col(['ax_ms2', 'ax_g', 'ax', 'accel_x']);
  const idxAy = col(['ay_ms2', 'ay_g', 'ay', 'accel_y']);
  const idxAz = col(['az_ms2', 'az_g', 'az', 'accel_z']);
  const idxGx = col(['gx_dps', 'gx_rads', 'gx', 'gyro_x']);
  const idxGy = col(['gy_dps', 'gy_rads', 'gy', 'gyro_y']);
  const idxGz = col(['gz_dps', 'gz_rads', 'gz', 'gyro_z']);

  const accelUnit: 'm/s2' | 'g' = headers.includes('ax_g') ? 'g' : 'm/s2';
  const gyroUnit: 'deg/s' | 'rad/s' = headers.includes('gx_rads') ? 'rad/s' : 'deg/s';

  // Detect optional FSR columns (e.g., fsr_l_heel_v, fsr_1_v, fsr_ch1)
  const fsrCols: Array<{ idx: number; channelId: string; isAdc: boolean }> = [];
  headers.forEach((h, idx) => {
    if (h.startsWith('fsr_')) {
      const cleanId = h.replace(/_v$|_adc$|_raw$/i, '').toUpperCase();
      fsrCols.push({ idx, channelId: cleanId, isAdc: h.endsWith('_adc') });
    }
  });

  const warnings: string[] = [];
  if (idxDevice < 0 || idxAx < 0 || idxGx < 0) {
    warnings.push('Missing standard KneeSense IMU columns (device, ax_ms2..gz_dps).');
  }

  const imuSamples: RawImuSample[] = [];
  const fsrSamples: RawFsrSample[] = [];
  const deviceSet = new Set<string>();
  const fsrSet = new Set<string>();
  let skippedRows = 0;

  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(',').map((p) => p.trim());
    if (parts.length < 5) {
      skippedRows++;
      continue;
    }

    const hostTimeS = idxHostT >= 0 ? Number(parts[idxHostT]) : (i - 1) * 0.02;
    const deviceId = idxDevice >= 0 ? parts[idxDevice] : 'UNKNOWN';
    const deviceTimeMs = idxDevMs >= 0 ? Number(parts[idxDevMs]) : hostTimeS * 1000;
    const seq = idxSeq >= 0 && parts[idxSeq] !== '' ? Number(parts[idxSeq]) : undefined;

    if (deviceId.toUpperCase().startsWith('FSR')) {
      // Dedicated FSR row format: host_time_s, device (FSR_1), device_t_ms, raw_adc, voltage_v
      const rawAdc = Number(parts[3] ?? 0);
      const voltageV = Number(parts[4] ?? (rawAdc / 4095) * 3.3);
      if (Number.isFinite(hostTimeS) && Number.isFinite(voltageV)) {
        fsrSet.add(deviceId.toUpperCase());
        fsrSamples.push({
          hostTimeS,
          deviceTimeMs: Number.isFinite(deviceTimeMs) ? deviceTimeMs : hostTimeS * 1000,
          channelId: deviceId.toUpperCase(),
          rawAdc: Number.isFinite(rawAdc) ? rawAdc : Math.round((voltageV / 3.3) * 4095),
          voltageV
        });
      }
      continue;
    }

    const ax = Number(parts[idxAx]);
    const ay = Number(parts[idxAy]);
    const az = Number(parts[idxAz]);
    const gx = Number(parts[idxGx]);
    const gy = Number(parts[idxGy]);
    const gz = Number(parts[idxGz]);

    if (
      !Number.isFinite(hostTimeS) ||
      !Number.isFinite(ax) ||
      !Number.isFinite(ay) ||
      !Number.isFinite(az) ||
      !Number.isFinite(gx) ||
      !Number.isFinite(gy) ||
      !Number.isFinite(gz)
    ) {
      skippedRows++;
      continue;
    }

    deviceSet.add(deviceId);
    imuSamples.push({
      hostTimeS,
      deviceId,
      deviceTimeMs: Number.isFinite(deviceTimeMs) ? deviceTimeMs : Math.round(hostTimeS * 1000),
      seq: seq !== undefined && Number.isFinite(seq) ? seq : undefined,
      ax,
      ay,
      az,
      gx,
      gy,
      gz,
      accelUnit,
      gyroUnit
    });

    // Inline FSR columns on the same row
    for (const fc of fsrCols) {
      if (fc.idx < parts.length && parts[fc.idx] !== '') {
        const val = Number(parts[fc.idx]);
        if (Number.isFinite(val)) {
          const voltageV = fc.isAdc ? (val / 4095) * 3.3 : val;
          const rawAdc = fc.isAdc ? val : Math.round((val / 3.3) * 4095);
          fsrSet.add(fc.channelId);
          fsrSamples.push({
            hostTimeS,
            deviceTimeMs: Number.isFinite(deviceTimeMs) ? deviceTimeMs : Math.round(hostTimeS * 1000),
            channelId: fc.channelId,
            rawAdc,
            voltageV
          });
        }
      }
    }
  }

  return {
    imuSamples,
    fsrSamples,
    detectedDevices: Array.from(deviceSet),
    detectedFsrChannels: Array.from(fsrSet),
    rowCount: lines.length - 1,
    skippedRows,
    warnings
  };
}

export function serializeRawSamplesToCsv(
  imuSamples: RawImuSample[],
  fsrSamples: RawFsrSample[] = []
): string {
  const header =
    'host_time_s,device,device_t_ms,ax_ms2,ay_ms2,az_ms2,gx_dps,gy_dps,gz_dps,accel_mag_ms2';
  const rows: string[] = [header];

  for (const s of imuSamples) {
    const mag = Math.hypot(s.ax, s.ay, s.az);
    rows.push(
      [
        s.hostTimeS.toFixed(6),
        s.deviceId,
        Math.round(s.deviceTimeMs),
        s.ax.toFixed(4),
        s.ay.toFixed(4),
        s.az.toFixed(4),
        s.gx.toFixed(4),
        s.gy.toFixed(4),
        s.gz.toFixed(4),
        mag.toFixed(4)
      ].join(',')
    );
  }

  for (const f of fsrSamples) {
    rows.push(
      [
        f.hostTimeS.toFixed(6),
        f.channelId,
        Math.round(f.deviceTimeMs),
        f.rawAdc.toFixed(0),
        f.voltageV.toFixed(4),
        '0',
        '0',
        '0',
        '0',
        '0'
      ].join(',')
    );
  }

  return rows.join('\n');
}

export interface SyntheticTrialOptions {
  protocol: ProtocolType;
  durationS: number;
  sampleRateHz?: number;
  cadenceSpm?: number;
  leftPeakFlexionDeg?: number;
  rightPeakFlexionDeg?: number;
  noiseLevel?: number;
  packetLossRate?: number;
  clockOffsetMs?: Record<string, number>;
  seed?: number;
  imuConfigs: ImuDeviceConfig[];
  fsrConfigs: FsrChannelConfig[];
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Physically consistent biomechanical trajectory synthesizer with exact ground-truth knee angles.
 * Generates true 3D gravity projections + angular velocity around the anatomical Z hinge axis
 * so the 6-axis quaternion fusion and gait/FSR algorithms can be verified quantitatively.
 */
export function generateSyntheticTrial(opts: SyntheticTrialOptions): {
  imuSamples: RawImuSample[];
  fsrSamples: RawFsrSample[];
  groundTruth: Array<{ t: number; leftKneeDeg: number; rightKneeDeg: number }>;
} {
  const fs = opts.sampleRateHz ?? 50;
  const dt = 1 / fs;
  const n = Math.max(10, Math.round(opts.durationS * fs));
  const rand = mulberry32(opts.seed ?? 2026);
  const gauss = () => (rand() + rand() + rand() - 1.5) * 1.15;

  const cadence = opts.cadenceSpm ?? 102;
  const strideFreqHz = cadence / 120; // full gait cycle = 2 steps
  const leftPeak = opts.leftPeakFlexionDeg ?? 60;
  const rightPeak = opts.rightPeakFlexionDeg ?? 62;
  const noise = opts.noiseLevel ?? 0.08;
  const dropProb = opts.packetLossRate ?? 0;

  const imuSamples: RawImuSample[] = [];
  const fsrSamples: RawFsrSample[] = [];
  const groundTruth: Array<{ t: number; leftKneeDeg: number; rightKneeDeg: number }> = [];

  // Helper: evaluate smooth sagittal thigh & knee angle (degrees) for one leg at phase phi in [0, 1)
  const evalLegAngles = (t: number, phaseOffset: number, peakKneeDeg: number) => {
    if (opts.protocol === 'stationary_calibration') {
      return { thighDeg: 0, kneeDeg: 0, heelForceN: 240, forefootForceN: 140 };
    }
    if (opts.protocol === 'knee_flexion' || opts.protocol === 'knee_extension') {
      const f = 0.4; // 2.5s per rep
      const u = 0.5 - 0.5 * Math.cos(2 * Math.PI * f * t);
      const kneeDeg = peakKneeDeg * u;
      return { thighDeg: 5 * u, kneeDeg, heelForceN: 180 * (1 - 0.3 * u), forefootForceN: 90 };
    }
    if (opts.protocol === 'sit_to_stand') {
      const f = 0.32;
      const u = 0.5 - 0.5 * Math.cos(2 * Math.PI * f * t);
      const kneeDeg = Math.max(2, peakKneeDeg * 1.35 * u);
      const thighDeg = 78 * u;
      const load = 260 + 180 * (1 - u);
      return { thighDeg, kneeDeg, heelForceN: load * 0.62, forefootForceN: load * 0.38 };
    }

    // Normal walking / free movement: physiologically shaped dual-peak knee flexion curve
    // (small loading-response flexion ~16 deg at 14% cycle, main swing peak ~60 deg at 72% cycle)
    const rawPhase = (t * strideFreqHz + phaseOffset) % 1;
    const phi = rawPhase < 0 ? rawPhase + 1 : rawPhase;

    // Subtle cycle-to-cycle modulation (~3%)
    const cycleIdx = Math.floor(t * strideFreqHz + phaseOffset);
    const mod = 1 + 0.03 * Math.sin(cycleIdx * 1.9 + phaseOffset * 5);

    const stanceBump = 15 * Math.exp(-Math.pow((phi - 0.14) / 0.075, 2));
    const swingPeak = peakKneeDeg * mod * Math.exp(-Math.pow((phi - 0.72) / 0.115, 2));
    const kneeDeg = Math.max(0, stanceBump + swingPeak);

    // Thigh swings from +20 deg (heel strike) through -12 deg (toe off) back to +20 deg
    const thighDeg = 16 * Math.cos(2 * Math.PI * phi) + 4 * Math.sin(4 * Math.PI * phi);

    // Plantar ground contact during stance (phi in [0, 0.60]), swing = 0 N
    let heelForceN = 0;
    let forefootForceN = 0;
    if (phi < 0.60) {
      // Heel rises sharply at IFC (0.0), peaks at ~0.12, drops by HO (~0.42)
      if (phi < 0.44) {
        heelForceN = 520 * Math.sin((phi / 0.44) * Math.PI) ** 1.2;
      }
      // Forefoot loads starting at IMC (~0.09), flattens by IFFC (~0.20), peaks at push-off (~0.48), leaves at LFC (0.60)
      if (phi > 0.08 && phi < 0.60) {
        const u = (phi - 0.08) / 0.52;
        forefootForceN = 560 * Math.sin(u * Math.PI) ** 1.3 * (0.65 + 0.45 * u);
      }
    }

    return { thighDeg, kneeDeg, heelForceN, forefootForceN };
  };

  const gWorld = { x: 0, y: 0, z: 9.80665 };
  const hingeAxis = { x: 0, y: 0, z: 1 };

  const emitImuSample = (
    cfg: ImuDeviceConfig,
    t: number,
    seq: number,
    angleDeg: number,
    angVelDps: number
  ) => {
    if (dropProb > 0 && rand() < dropProb) return;
    const rad = (angleDeg * Math.PI) / 180;
    const qSeg: Quaternion = quatFromAxisAngle(hingeAxis, rad);
    // Gravity vector expressed in sensor local frame: q_seg^-1 * g_world
    // In sensor frame with Z hinge axis, rotate world gravity (0, -9.80665, 0) in sagittal XY plane
    const gSagittal = { x: 0, y: -gWorld.z, z: 0 };
    const accLocal = quatRotateVector(quatConjugate(qSeg), gSagittal);
    // Also align with our Mahony filter's reference frame (+Z vertical gravity) via fixed 90 deg rotation around X
    const qMount = quatFromAxisAngle({ x: 1, y: 0, z: 0 }, Math.PI / 2);
    const qTotal = quatMultiply(qSeg, qMount);
    const accMahony = quatRotateVector(quatConjugate(qTotal), gWorld);

    // Use consistent world-up (+Z) projection so gravity tilts strictly with sagittal rotation around Z
    const ax = accLocal.x + gauss() * noise;
    const ay = accLocal.y + gauss() * noise;
    const az = accLocal.z + gauss() * noise;
    void accMahony;

    const gx = gauss() * noise * 2.5;
    const gy = gauss() * noise * 2.5;
    const gz = angVelDps + gauss() * noise * 2.5;

    const offsetMs = opts.clockOffsetMs?.[cfg.slotId] ?? 100000;
    const deviceTimeMs = Math.round(offsetMs + t * 1000);
    const hostJitterS = gauss() * 0.002;

    imuSamples.push({
      hostTimeS: Number(Math.max(0, t + hostJitterS).toFixed(6)),
      deviceId: cfg.deviceId,
      slotId: cfg.slotId,
      deviceTimeMs,
      seq,
      ax: ax * cfg.axisSign.x,
      ay: ay * cfg.axisSign.y,
      az: az * cfg.axisSign.z,
      gx: gx * cfg.axisSign.x,
      gy: gy * cfg.axisSign.y,
      gz: gz * cfg.axisSign.z,
      accelUnit: 'm/s2',
      gyroUnit: 'deg/s'
    });
  };

  // Precompute leg trajectories for finite-difference angular velocities
  const leftTraj: Array<ReturnType<typeof evalLegAngles>> = [];
  const rightTraj: Array<ReturnType<typeof evalLegAngles>> = [];
  for (let i = 0; i < n; i++) {
    const t = i * dt;
    leftTraj.push(evalLegAngles(t, 0.0, leftPeak));
    rightTraj.push(evalLegAngles(t, 0.5, rightPeak));
  }

  for (let i = 0; i < n; i++) {
    const t = i * dt;
    const iPrev = Math.max(0, i - 1);
    const iNext = Math.min(n - 1, i + 1);
    const spanT = Math.max(dt, (iNext - iPrev) * dt);

    const lCur = leftTraj[i];
    const rCur = rightTraj[i];

    // Shank angle = thighAngle - kneeFlexion (anatomically shank flexes posteriorly behind thigh)
    const lThighDeg = lCur.thighDeg;
    const lShankDeg = lCur.thighDeg - lCur.kneeDeg;
    const rThighDeg = rCur.thighDeg;
    const rShankDeg = rCur.thighDeg - rCur.kneeDeg;

    const lThighVel = (leftTraj[iNext].thighDeg - leftTraj[iPrev].thighDeg) / spanT;
    const lShankVel =
      (leftTraj[iNext].thighDeg -
        leftTraj[iNext].kneeDeg -
        (leftTraj[iPrev].thighDeg - leftTraj[iPrev].kneeDeg)) /
      spanT;
    const rThighVel = (rightTraj[iNext].thighDeg - rightTraj[iPrev].thighDeg) / spanT;
    const rShankVel =
      (rightTraj[iNext].thighDeg -
        rightTraj[iNext].kneeDeg -
        (rightTraj[iPrev].thighDeg - rightTraj[iPrev].kneeDeg)) /
      spanT;

    groundTruth.push({
      t: Number(t.toFixed(4)),
      leftKneeDeg: Number(lCur.kneeDeg.toFixed(2)),
      rightKneeDeg: Number(rCur.kneeDeg.toFixed(2))
    });

    for (const cfg of opts.imuConfigs) {
      if (cfg.position === 'left_thigh') emitImuSample(cfg, t, i, lThighDeg, lThighVel);
      else if (cfg.position === 'left_shank') emitImuSample(cfg, t, i, lShankDeg, lShankVel);
      else if (cfg.position === 'right_thigh') emitImuSample(cfg, t, i, rThighDeg, rThighVel);
      else if (cfg.position === 'right_shank') emitImuSample(cfg, t, i, rShankDeg, rShankVel);
    }

    // Generate configured FSR channel voltages by inverting each channel's calibration curve (if present)
    for (const fch of opts.fsrConfigs) {
      if (!fch.enabled) continue;
      const leg = fch.foot === 'left' ? lCur : rCur;
      let forceN = 0;
      if (fch.location.includes('heel')) {
        forceN = leg.heelForceN * (fch.location === 'medial_heel' ? 0.56 : fch.location === 'lateral_heel' ? 0.44 : 1.0);
      } else if (fch.location.includes('midfoot')) {
        forceN = (leg.heelForceN + leg.forefootForceN) * 0.22;
      } else {
        forceN = leg.forefootForceN * (fch.location === 'first_metatarsal' ? 0.54 : fch.location === 'metatarsal_4_5' ? 0.46 : 1.0);
      }
      forceN = Math.max(0, forceN + gauss() * 4.5);

      let voltageV: number;
      if (fch.calibration && fch.calibration.coefficients.length >= 2 && fch.calibration.coefficients[0] > 1e-6) {
        const [a, b] = fch.calibration.coefficients;
        voltageV = Math.max(0.05, Math.min(fch.adcRefVoltage * 0.96, (forceN - b) / a));
      } else {
        voltageV = Math.max(0.05, Math.min(fch.adcRefVoltage * 0.96, 0.12 + (forceN / 600) * 2.7));
      }

      const maxAdc = Math.pow(2, fch.adcResolutionBits) - 1;
      fsrSamples.push({
        hostTimeS: Number(t.toFixed(6)),
        deviceTimeMs: Math.round(t * 1000),
        channelId: fch.channelId,
        rawAdc: Math.round((voltageV / fch.adcRefVoltage) * maxAdc),
        voltageV: Number(voltageV.toFixed(4))
      });
    }
  }

  return { imuSamples, fsrSamples, groundTruth };
}
