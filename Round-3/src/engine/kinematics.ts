import type {
  FootSide,
  ImuCalibrationParams,
  ImuDeviceConfig,
  KneeAnglePoint,
  LegKinematicSummary,
  Quaternion,
  RawImuSample,
  SynchronizedFrame,
  Vector3
} from '../types/kneesense';
import { butterworthLowpass } from './filters';
import {
  extractTwistAngleRad,
  IDENTITY_QUAT,
  quatConjugate,
  quatInverse,
  quatMultiply,
  quatNormalize,
  quaternionToPitchDeg,
  SixAxisImuFilter,
  vecNormalize
} from './quaternion';

const YAW_DRIFT_NOTE =
  'IMU-derived 6-axis estimate (accelerometer + gyroscope only, no magnetometer heading correction). Relative yaw/heading may drift during prolonged trials; sagittal flexion is anchored by gravity and neutral-standing calibration.';

export interface CalibrationCheckResult {
  accepted: boolean;
  reason: string;
  params: ImuCalibrationParams;
}

/**
 * Compute stationary gyroscope bias, initial gravity vector, and neutral standing reference quaternion.
 * Rejects calibration if participant moves excessively during the stationary window.
 */
export function computeStationaryImuCalibration(
  slotConfig: ImuDeviceConfig,
  stationarySamples: RawImuSample[],
  flexionSamples?: RawImuSample[]
): CalibrationCheckResult {
  if (stationarySamples.length < 15) {
    return {
      accepted: false,
      reason: `Insufficient stationary samples (${stationarySamples.length} < 15 minimum required).`,
      params: {
        slotId: slotConfig.slotId,
        position: slotConfig.position,
        gyroBiasDps: { x: 0, y: 0, z: 0 },
        gravityRef: { x: 0, y: -9.81, z: 0 },
        neutralQuaternion: { ...IDENTITY_QUAT },
        flexionAxisLocal: { x: 0, y: 0, z: 1 },
        neutralStandingOffsetDeg: 0,
        stationaryStdDps: 999,
        calibratedAt: new Date().toISOString(),
        valid: false,
        notes: 'Rejected: insufficient stationary samples.'
      }
    };
  }

  const accelScale = slotConfig.accelUnit === 'g' ? 9.80665 : 1;
  const gyroScale = slotConfig.gyroUnit === 'rad/s' ? 180 / Math.PI : 1;

  let sumAx = 0,
    sumAy = 0,
    sumAz = 0;
  let sumGx = 0,
    sumGy = 0,
    sumGz = 0;

  const gxArr: number[] = [];
  const gyArr: number[] = [];
  const gzArr: number[] = [];

  for (const s of stationarySamples) {
    const ax = s.ax * accelScale * slotConfig.axisSign.x;
    const ay = s.ay * accelScale * slotConfig.axisSign.y;
    const az = s.az * accelScale * slotConfig.axisSign.z;
    const gx = s.gx * gyroScale * slotConfig.axisSign.x;
    const gy = s.gy * gyroScale * slotConfig.axisSign.y;
    const gz = s.gz * gyroScale * slotConfig.axisSign.z;
    sumAx += ax;
    sumAy += ay;
    sumAz += az;
    sumGx += gx;
    sumGy += gy;
    sumGz += gz;
    gxArr.push(gx);
    gyArr.push(gy);
    gzArr.push(gz);
  }

  const n = stationarySamples.length;
  const meanAx = sumAx / n;
  const meanAy = sumAy / n;
  const meanAz = sumAz / n;
  const meanGx = sumGx / n;
  const meanGy = sumGy / n;
  const meanGz = sumGz / n;

  const variance = (arr: number[], mean: number) =>
    arr.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / Math.max(1, arr.length);

  const stationaryStdDps = Math.sqrt(
    variance(gxArr, meanGx) + variance(gyArr, meanGy) + variance(gzArr, meanGz)
  );
  const gravityMag = Math.hypot(meanAx, meanAy, meanAz);

  // Estimate dominant functional flexion hinge axis from guided flexion/extension movement if supplied
  let flexionAxisLocal: Vector3 = { x: 0, y: 0, z: 1 };
  if (flexionSamples && flexionSamples.length >= 15) {
    let sx = 0,
      sy = 0,
      sz = 0;
    for (const f of flexionSamples) {
      const gx = f.gx * gyroScale * slotConfig.axisSign.x - meanGx;
      const gy = f.gy * gyroScale * slotConfig.axisSign.y - meanGy;
      const gz = f.gz * gyroScale * slotConfig.axisSign.z - meanGz;
      const mag = Math.hypot(gx, gy, gz);
      if (mag > 15) {
        // Align sign with dominant component
        const sign = gz >= 0 ? 1 : -1;
        sx += gx * sign;
        sy += gy * sign;
        sz += gz * sign;
      }
    }
    if (Math.hypot(sx, sy, sz) > 10) {
      flexionAxisLocal = vecNormalize({ x: sx, y: sy, z: sz });
    }
  }

  const filter = new SixAxisImuFilter({ mode: 'mahony_6axis' });
  const neutralQuaternion = filter.alignToGravity(meanAx, meanAy, meanAz);

  // Reject if subject was moving during stationary phase or gravity vector is physically implausible
  const motionExcessive = stationaryStdDps > 6.5;
  const gravityInvalid = gravityMag < 6.0 || gravityMag > 14.0;
  const accepted = !motionExcessive && !gravityInvalid && slotConfig.position !== 'unassigned';

  const reason = !accepted
    ? motionExcessive
      ? `Calibration rejected: excessive motion detected during stationary hold (gyro SD ${stationaryStdDps.toFixed(2)} deg/s > 6.5 deg/s).`
      : gravityInvalid
        ? `Calibration rejected: abnormal gravity magnitude (${gravityMag.toFixed(2)} m/s²). Verify accelerometer units.`
        : 'Calibration rejected: sensor has no anatomical position assigned.'
    : 'Stationary gyro bias, gravity alignment, and neutral posture accepted.';

  return {
    accepted,
    reason,
    params: {
      slotId: slotConfig.slotId,
      position: slotConfig.position,
      gyroBiasDps: {
        x: Number(meanGx.toFixed(4)),
        y: Number(meanGy.toFixed(4)),
        z: Number(meanGz.toFixed(4))
      },
      gravityRef: {
        x: Number(meanAx.toFixed(4)),
        y: Number(meanAy.toFixed(4)),
        z: Number(meanAz.toFixed(4))
      },
      neutralQuaternion,
      flexionAxisLocal,
      neutralStandingOffsetDeg: 0,
      stationaryStdDps: Number(stationaryStdDps.toFixed(3)),
      calibratedAt: new Date().toISOString(),
      valid: accepted,
      notes: reason
    }
  };
}

/**
 * Validate that a thigh/shank sensor pair is uniquely and accurately assigned before computing knee angles.
 */
export function hasValidLegAssignment(
  side: FootSide,
  configs: ImuDeviceConfig[]
): { valid: boolean; thighCfg?: ImuDeviceConfig; shankCfg?: ImuDeviceConfig; reason?: string } {
  const thighPos = side === 'left' ? 'left_thigh' : 'right_thigh';
  const shankPos = side === 'left' ? 'left_shank' : 'right_shank';
  const thighs = configs.filter((c) => c.position === thighPos);
  const shanks = configs.filter((c) => c.position === shankPos);

  if (thighs.length === 0 || shanks.length === 0) {
    return { valid: false, reason: `Missing ${side} thigh or shank IMU assignment.` };
  }
  if (thighs.length > 1 || shanks.length > 1) {
    return {
      valid: false,
      reason: `Duplicate anatomical assignment detected for ${side} leg; knee angle computation withheld.`
    };
  }
  return { valid: true, thighCfg: thighs[0], shankCfg: shanks[0] };
}

/**
 * Compute bilateral relative knee flexion/extension angles from synchronized 6-axis IMU frames.
 * Uses quaternion relative orientation q_rel = inv(q_thigh_cal) * q_shank_cal and swing-twist extraction
 * around the calibrated sagittal flexion axis (never naive independent Euler subtraction).
 */
export function computeKneeKinematics(
  frames: SynchronizedFrame[],
  imuConfigs: ImuDeviceConfig[],
  calibrations: ImuCalibrationParams[],
  sampleRateHz: number,
  fusionMode: 'mahony_6axis' | 'madgwick_6axis' = 'mahony_6axis'
): {
  waveform: KneeAnglePoint[];
  left: LegKinematicSummary;
  right: LegKinematicSummary;
  bilateralRomDiffDeg: number | null;
} {
  const dt = 1 / Math.max(10, sampleRateHz);

  const computeSingleLeg = (side: FootSide) => {
    const check = hasValidLegAssignment(side, imuConfigs);
    if (!check.valid || !check.thighCfg || !check.shankCfg) {
      return {
        available: false,
        angles: frames.map(() => null as number | null),
        thighPitch: frames.map(() => null as number | null),
        shankPitch: frames.map(() => null as number | null),
        sourceSensors: [] as string[],
        calValid: false,
        neutralDeg: 0
      };
    }

    const thighCal = calibrations.find((c) => c.slotId === check.thighCfg!.slotId);
    const shankCal = calibrations.find((c) => c.slotId === check.shankCfg!.slotId);
    const thighKey = side === 'left' ? 'leftThigh' : 'rightThigh';
    const shankKey = side === 'left' ? 'leftShank' : 'rightShank';

    const validFrames = frames.filter((f) => f[thighKey] && f[shankKey]);
    if (validFrames.length < 10) {
      return {
        available: false,
        angles: frames.map(() => null as number | null),
        thighPitch: frames.map(() => null as number | null),
        shankPitch: frames.map(() => null as number | null),
        sourceSensors: [check.thighCfg.deviceId, check.shankCfg.deviceId],
        calValid: Boolean(thighCal?.valid && shankCal?.valid),
        neutralDeg: thighCal?.neutralStandingOffsetDeg ?? 0
      };
    }

    const thighFilter = new SixAxisImuFilter({ mode: fusionMode });
    const shankFilter = new SixAxisImuFilter({ mode: fusionMode });

    // Initialize to first valid gravity reading
    const firstT = validFrames[0][thighKey]!;
    const firstS = validFrames[0][shankKey]!;
    const qThigh0 = thighFilter.alignToGravity(firstT.ax, firstT.ay, firstT.az);
    const qShank0 = shankFilter.alignToGravity(firstS.ax, firstS.ay, firstS.az);

    // Reference relative quaternion at neutral posture (from saved calibration if available, else initial stance)
    const qRelRef: Quaternion =
      thighCal?.valid && shankCal?.valid
        ? quatMultiply(quatInverse(thighCal.neutralQuaternion), shankCal.neutralQuaternion)
        : quatMultiply(quatInverse(qThigh0), qShank0);
    const qRelRefInv = quatInverse(quatNormalize(qRelRef));

    const flexionAxis = vecNormalize(thighCal?.flexionAxisLocal ?? { x: 0, y: 0, z: 1 });
    const tBias = thighCal?.gyroBiasDps ?? { x: 0, y: 0, z: 0 };
    const sBias = shankCal?.gyroBiasDps ?? { x: 0, y: 0, z: 0 };
    const neutralOffset = thighCal?.neutralStandingOffsetDeg ?? 0;

    const rawAngles: number[] = [];
    const thighPitches: Array<number | null> = [];
    const shankPitches: Array<number | null> = [];
    const validMask: boolean[] = [];

    for (const f of frames) {
      const td = f[thighKey];
      const sd = f[shankKey];
      if (!td || !sd) {
        rawAngles.push(rawAngles.length > 0 ? rawAngles[rawAngles.length - 1] : 0);
        thighPitches.push(null);
        shankPitches.push(null);
        validMask.push(false);
        continue;
      }

      const qThigh = thighFilter.update(
        td.ax,
        td.ay,
        td.az,
        td.gx - tBias.x,
        td.gy - tBias.y,
        td.gz - tBias.z,
        dt
      );
      const qShank = shankFilter.update(
        sd.ax,
        sd.ay,
        sd.az,
        sd.gx - sBias.x,
        sd.gy - sBias.y,
        sd.gz - sBias.z,
        dt
      );

      // Relative segment quaternion: q_rel = inv(q_thigh) * q_shank
      const qRel = quatMultiply(quatConjugate(qThigh), qShank);
      // Remove neutral standing mounting offset: q_knee = q_rel_ref^-1 * q_rel
      const qKnee = quatMultiply(qRelRefInv, qRel);
      const angleRad = extractTwistAngleRad(qKnee, flexionAxis);
      const angleDeg = (angleRad * 180) / Math.PI + neutralOffset;

      rawAngles.push(angleDeg);
      thighPitches.push(Number(quaternionToPitchDeg(qThigh).toFixed(2)));
      shankPitches.push(Number(quaternionToPitchDeg(qShank).toFixed(2)));
      validMask.push(true);
    }

    // Ensure knee flexion convention is positive (anatomical flexion > extension)
    const sortedVals = rawAngles.slice().sort((a, b) => a - b);
    const p10 = sortedVals[Math.floor(sortedVals.length * 0.1)] ?? 0;
    const p90 = sortedVals[Math.floor(sortedVals.length * 0.9)] ?? 0;
    const signFlip = Math.abs(p10) > Math.abs(p90) && p10 < -12 ? -1 : 1;
    const oriented = rawAngles.map((a) => a * signFlip);

    // Zero-phase lowpass smoothing (8 Hz) to suppress sensor jitter while preserving flexion peaks
    const smoothed = butterworthLowpass(oriented, sampleRateHz, 8.0);

    // Shift baseline subtly only if uncalibrated so neutral extension sits near 0 deg
    const baselineShift =
      !(thighCal?.valid && shankCal?.valid)
        ? Math.min(0, sortedVals[Math.floor(sortedVals.length * 0.05)] * signFlip)
        : 0;

    const finalAngles = smoothed.map((val, idx) =>
      validMask[idx] ? Number((val - baselineShift).toFixed(2)) : null
    );

    return {
      available: true,
      angles: finalAngles,
      thighPitch: thighPitches,
      shankPitch: shankPitches,
      sourceSensors: [check.thighCfg.deviceId, check.shankCfg.deviceId],
      calValid: Boolean(thighCal?.valid && shankCal?.valid),
      neutralDeg: neutralOffset
    };
  };

  const leftData = computeSingleLeg('left');
  const rightData = computeSingleLeg('right');

  const waveform: KneeAnglePoint[] = frames.map((f, i) => ({
    t: f.t,
    leftFlexionDeg: leftData.angles[i],
    rightFlexionDeg: rightData.angles[i],
    leftThighPitchDeg: leftData.thighPitch[i],
    leftShankPitchDeg: leftData.shankPitch[i],
    rightThighPitchDeg: rightData.thighPitch[i],
    rightShankPitchDeg: rightData.shankPitch[i]
  }));

  const summarizeLeg = (
    side: FootSide,
    data: ReturnType<typeof computeSingleLeg>
  ): LegKinematicSummary => {
    const validVals = data.angles.filter((v): v is number => v !== null && Number.isFinite(v));
    if (!data.available || validVals.length < 10) {
      return {
        side,
        available: false,
        qualityStatus: 'WITHHELD',
        validationStatus: 'UNVALIDATED_ESTIMATE',
        sourceSensors: data.sourceSensors,
        neutralCalibrationDeg: data.neutralDeg,
        currentFlexionDeg: null,
        minAngleDeg: null,
        maxAngleDeg: null,
        romDeg: null,
        meanFlexionDeg: null,
        peakFlexionMeanDeg: null,
        peakFlexionSdDeg: null,
        extensionRangeDeg: null,
        flexionTimingPct: null,
        cycleVariabilityCvPct: null,
        yawDriftDisclaimer: YAW_DRIFT_NOTE
      };
    }

    const minA = Math.min(...validVals);
    const maxA = Math.max(...validVals);
    const rom = maxA - minA;
    const meanA = validVals.reduce((s, v) => s + v, 0) / validVals.length;
    const current = validVals[validVals.length - 1];

    // Identify local flexion peaks for movement cycle summary
    const peaks: number[] = [];
    const peakIndices: number[] = [];
    const minPeakDist = Math.max(8, Math.round(sampleRateHz * 0.55));
    const peakThreshold = minA + rom * 0.55;

    for (let i = 2; i < validVals.length - 2; i++) {
      if (
        validVals[i] > peakThreshold &&
        validVals[i] >= validVals[i - 1] &&
        validVals[i] >= validVals[i + 1] &&
        validVals[i] > validVals[i - 2] &&
        validVals[i] > validVals[i + 2]
      ) {
        if (peakIndices.length === 0 || i - peakIndices[peakIndices.length - 1] >= minPeakDist) {
          peaks.push(validVals[i]);
          peakIndices.push(i);
        } else if (validVals[i] > peaks[peaks.length - 1]) {
          peaks[peaks.length - 1] = validVals[i];
          peakIndices[peakIndices.length - 1] = i;
        }
      }
    }

    const peakMean =
      peaks.length > 0 ? peaks.reduce((s, v) => s + v, 0) / peaks.length : maxA;
    const peakSd =
      peaks.length > 1
        ? Math.sqrt(
            peaks.reduce((s, v) => s + (v - peakMean) * (v - peakMean), 0) / (peaks.length - 1)
          )
        : 0;
    const cvPct = peakMean > 1 ? (peakSd / peakMean) * 100 : null;

    // Flexion timing (% of cycle spent flexing from trough to peak)
    let flexionTimingPct: number | null = null;
    if (peakIndices.length >= 2) {
      const ratios: number[] = [];
      for (let k = 0; k < peakIndices.length - 1; k++) {
        const start = peakIndices[k];
        const end = peakIndices[k + 1];
        let minIdx = start;
        for (let j = start; j <= end; j++) {
          if (validVals[j] < validVals[minIdx]) minIdx = j;
        }
        const cycleLen = end - start;
        if (cycleLen > 4) {
          ratios.push(((end - minIdx) / cycleLen) * 100);
        }
      }
      if (ratios.length > 0) {
        flexionTimingPct = Number(
          (ratios.reduce((s, v) => s + v, 0) / ratios.length).toFixed(1)
        );
      }
    }

    return {
      side,
      available: true,
      qualityStatus: data.calValid ? 'COMPLETE' : 'REPEAT_REQUIRED',
      validationStatus: 'UNVALIDATED_ESTIMATE',
      sourceSensors: data.sourceSensors,
      neutralCalibrationDeg: data.neutralDeg,
      currentFlexionDeg: Number(current.toFixed(1)),
      minAngleDeg: Number(minA.toFixed(1)),
      maxAngleDeg: Number(maxA.toFixed(1)),
      romDeg: Number(rom.toFixed(1)),
      meanFlexionDeg: Number(meanA.toFixed(1)),
      peakFlexionMeanDeg: Number(peakMean.toFixed(1)),
      peakFlexionSdDeg: Number(peakSd.toFixed(2)),
      extensionRangeDeg: Number(Math.max(0, minA).toFixed(1)),
      flexionTimingPct,
      cycleVariabilityCvPct: cvPct !== null ? Number(cvPct.toFixed(2)) : null,
      yawDriftDisclaimer: YAW_DRIFT_NOTE
    };
  };

  const left = summarizeLeg('left', leftData);
  const right = summarizeLeg('right', rightData);
  const bilateralRomDiffDeg =
    left.romDeg !== null && right.romDeg !== null
      ? Number((left.romDeg - right.romDeg).toFixed(1))
      : null;

  return { waveform, left, right, bilateralRomDiffDeg };
}
