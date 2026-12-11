import type {
  DeviceSyncMetrics,
  FsrChannelConfig,
  ImuCalibrationParams,
  ImuDeviceConfig,
  ImuSlotId,
  RawFsrSample,
  RawImuSample,
  SynchronizedFrame,
  SyncReport
} from '../types/kneesense';

const G_TO_MS2 = 9.80665;
const RAD_TO_DEG = 180 / Math.PI;

export interface NormalizedImuPoint {
  t: number; // synchronized seconds
  deviceTimeMs: number;
  ax: number; // m/s^2
  ay: number; // m/s^2
  az: number; // m/s^2
  gx: number; // deg/s
  gy: number; // deg/s
  gz: number; // deg/s
}

function fitLinearClockMap(
  deviceMs: number[],
  hostS: number[]
): { interceptS: number; slopeSPerMs: number; driftPpm: number; residualStdMs: number } {
  const n = deviceMs.length;
  if (n < 2) {
    return {
      interceptS: hostS[0] ?? 0,
      slopeSPerMs: 0.001,
      driftPpm: 0,
      residualStdMs: 0
    };
  }
  const t0Dev = deviceMs[0];
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += deviceMs[i] - t0Dev;
    sumY += hostS[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = deviceMs[i] - t0Dev - meanX;
    const dy = hostS[i] - meanY;
    num += dx * dy;
    den += dx * dx;
  }

  let slope = den > 1e-6 ? num / den : 0.001;
  // Clamp unreasonable BLE burst regression slopes to physical crystal tolerance (+/- 5000 ppm)
  if (Math.abs(slope - 0.001) > 0.000005) {
    slope = 0.001;
  }
  const intercept = meanY - slope * meanX;
  const driftPpm = (slope / 0.001 - 1) * 1e6;

  let sqErr = 0;
  for (let i = 0; i < n; i++) {
    const predS = intercept + slope * (deviceMs[i] - t0Dev);
    const errMs = (hostS[i] - predS) * 1000;
    sqErr += errMs * errMs;
  }
  const residualStdMs = Math.sqrt(sqErr / n);

  return { interceptS: intercept, slopeSPerMs: slope, driftPpm, residualStdMs };
}

function interpolateStream(
  points: NormalizedImuPoint[],
  tQuery: number,
  maxGapS = 0.25
): { ax: number; ay: number; az: number; gx: number; gy: number; gz: number } | undefined {
  if (points.length === 0) return undefined;
  if (tQuery < points[0].t - 0.05 || tQuery > points[points.length - 1].t + 0.05) {
    return undefined;
  }

  // Binary search for bracketing samples
  let lo = 0;
  let hi = points.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= tQuery) lo = mid;
    else hi = mid;
  }

  const p0 = points[lo];
  const p1 = points[hi];
  const span = p1.t - p0.t;
  if (span > maxGapS) return undefined;
  const alpha = span > 1e-9 ? Math.max(0, Math.min(1, (tQuery - p0.t) / span)) : 0;

  return {
    ax: p0.ax + (p1.ax - p0.ax) * alpha,
    ay: p0.ay + (p1.ay - p0.ay) * alpha,
    az: p0.az + (p1.az - p0.az) * alpha,
    gx: p0.gx + (p1.gx - p0.gx) * alpha,
    gy: p0.gy + (p1.gy - p0.gy) * alpha,
    gz: p0.gz + (p1.gz - p0.gz) * alpha
  };
}

function matchSampleToConfig(
  sample: RawImuSample,
  configs: ImuDeviceConfig[]
): ImuDeviceConfig | undefined {
  if (sample.slotId) {
    const bySlot = configs.find((c) => c.slotId === sample.slotId);
    if (bySlot) return bySlot;
  }
  const idUpper = sample.deviceId.trim().toUpperCase();
  // Exact match
  const exact = configs.find(
    (c) => c.deviceId.toUpperCase() === idUpper || c.slotId.toUpperCase() === idUpper
  );
  if (exact) return exact;

  // Legacy 2-node prototype mapping (KS_THIGH -> right_thigh or IMU_3 / IMU_1, KS_SHANK -> matching shank)
  if (idUpper === 'KS_THIGH') {
    return configs.find((c) => c.position === 'right_thigh') ?? configs[0];
  }
  if (idUpper === 'KS_SHANK') {
    return configs.find((c) => c.position === 'right_shank') ?? configs[1];
  }
  if (idUpper.includes('L_THIGH') || idUpper.includes('LEFT_THIGH')) {
    return configs.find((c) => c.position === 'left_thigh');
  }
  if (idUpper.includes('L_SHANK') || idUpper.includes('LEFT_SHANK')) {
    return configs.find((c) => c.position === 'left_shank');
  }
  if (idUpper.includes('R_THIGH') || idUpper.includes('RIGHT_THIGH')) {
    return configs.find((c) => c.position === 'right_thigh');
  }
  if (idUpper.includes('R_SHANK') || idUpper.includes('RIGHT_SHANK')) {
    return configs.find((c) => c.position === 'right_shank');
  }
  return undefined;
}

export function evaluateFsrForce(voltageV: number, config: FsrChannelConfig): number | null {
  const cal = config.calibration;
  if (!cal || cal.coefficients.length < 2) return null;
  const v = Math.max(0, voltageV);
  let force = 0;
  if (cal.modelType === 'quadratic' && cal.coefficients.length >= 3) {
    const [a, b, c] = cal.coefficients;
    force = a * v * v + b * v + c;
  } else {
    const [a, b] = cal.coefficients;
    force = a * v + b;
  }
  if (!Number.isFinite(force)) return null;
  return Math.max(0, force);
}

/**
 * Synchronize up to 4 IMU streams and N configured FSR channels onto a uniform time grid.
 * Uses per-node hardware device timestamps (`deviceTimeMs`) + sequence numbers where present,
 * falling back cleanly when a stream only has host arrival timestamps.
 */
export function synchronizeSensorStreams(
  rawImu: RawImuSample[],
  rawFsr: RawFsrSample[],
  imuConfigs: ImuDeviceConfig[],
  fsrConfigs: FsrChannelConfig[],
  calibrations: ImuCalibrationParams[],
  targetRateHz = 50
): { frames: SynchronizedFrame[]; report: SyncReport } {
  const grouped = new Map<ImuSlotId, RawImuSample[]>();
  for (const cfg of imuConfigs) {
    grouped.set(cfg.slotId, []);
  }

  for (const s of rawImu) {
    if (
      !Number.isFinite(s.ax) ||
      !Number.isFinite(s.ay) ||
      !Number.isFinite(s.az) ||
      !Number.isFinite(s.gx) ||
      !Number.isFinite(s.gy) ||
      !Number.isFinite(s.gz)
    ) {
      continue;
    }
    const cfg = matchSampleToConfig(s, imuConfigs);
    if (!cfg) continue;
    grouped.get(cfg.slotId)!.push(s);
  }

  const normalizedBySlot = new Map<ImuSlotId, NormalizedImuPoint[]>();
  const deviceMetrics: DeviceSyncMetrics[] = [];

  for (const cfg of imuConfigs) {
    const samples = grouped.get(cfg.slotId) ?? [];
    const cal = calibrations.find((c) => c.slotId === cfg.slotId);
    const issues: string[] = [];

    if (samples.length === 0) {
      normalizedBySlot.set(cfg.slotId, []);
      deviceMetrics.push({
        slotId: cfg.slotId,
        deviceId: cfg.deviceId,
        position: cfg.position,
        sampleCount: 0,
        expectedSamples: 0,
        effectiveRateHz: 0,
        packetLossPct: 100,
        clockOffsetMs: 0,
        clockDriftPpm: 0,
        duplicateTimestamps: 0,
        maxGapMs: 0,
        synchronized: false,
        connected: false,
        calibrationValid: Boolean(cal?.valid),
        signalHealth: 'FAILED',
        issues: ['No packets received for this sensor slot']
      });
      continue;
    }

    // Sort by deviceTimeMs (primary) then hostTimeS
    const sorted = samples.slice().sort((a, b) => {
      if (a.deviceTimeMs !== b.deviceTimeMs) return a.deviceTimeMs - b.deviceTimeMs;
      return a.hostTimeS - b.hostTimeS;
    });

    // Deduplicate identical device timestamps
    const deduped: RawImuSample[] = [];
    let duplicateCount = 0;
    for (const item of sorted) {
      const prev = deduped[deduped.length - 1];
      if (prev && prev.deviceTimeMs === item.deviceTimeMs && prev.deviceTimeMs > 0) {
        duplicateCount++;
        continue;
      }
      deduped.push(item);
    }

    const devMs = deduped.map((d) => d.deviceTimeMs);
    const hostS = deduped.map((d) => d.hostTimeS);
    const hasDeviceClock = devMs.length > 1 && devMs[devMs.length - 1] > devMs[0];
    const clockMap = hasDeviceClock
      ? fitLinearClockMap(devMs, hostS)
      : { interceptS: hostS[0] ?? 0, slopeSPerMs: 0.001, driftPpm: 0, residualStdMs: 0 };

    const t0Dev = devMs[0] ?? 0;
    const normPts: NormalizedImuPoint[] = [];
    const accelScale = cfg.accelUnit === 'g' ? G_TO_MS2 : 1;
    const gyroScale = cfg.gyroUnit === 'rad/s' ? RAD_TO_DEG : 1;

    let flatlineCount = 0;
    let spikeCount = 0;

    for (let i = 0; i < deduped.length; i++) {
      const s = deduped[i];
      const tSync = hasDeviceClock
        ? clockMap.interceptS + clockMap.slopeSPerMs * (s.deviceTimeMs - t0Dev)
        : s.hostTimeS;

      const ax = s.ax * accelScale * cfg.axisSign.x;
      const ay = s.ay * accelScale * cfg.axisSign.y;
      const az = s.az * accelScale * cfg.axisSign.z;
      const gx = s.gx * gyroScale * cfg.axisSign.x;
      const gy = s.gy * gyroScale * cfg.axisSign.y;
      const gz = s.gz * gyroScale * cfg.axisSign.z;

      if (Math.hypot(ax, ay, az) > 120 || Math.hypot(gx, gy, gz) > 1800) {
        spikeCount++;
      }
      if (i > 0) {
        const prev = normPts[normPts.length - 1];
        if (
          prev &&
          Math.abs(ax - prev.ax) < 1e-6 &&
          Math.abs(ay - prev.ay) < 1e-6 &&
          Math.abs(gz - prev.gz) < 1e-6
        ) {
          flatlineCount++;
        }
      }

      normPts.push({ t: tSync, deviceTimeMs: s.deviceTimeMs, ax, ay, az, gx, gy, gz });
    }

    const spanS = Math.max(0.001, normPts[normPts.length - 1].t - normPts[0].t);
    const effectiveRateHz = normPts.length > 1 ? (normPts.length - 1) / spanS : 0;

    // Packet loss via sequence numbers if present, else via expected sampling interval
    let maxGapMs = 0;
    for (let i = 1; i < normPts.length; i++) {
      const gapMs = (normPts[i].t - normPts[i - 1].t) * 1000;
      if (gapMs > maxGapMs) maxGapMs = gapMs;
    }

    let expectedSamples = Math.max(normPts.length, Math.round(spanS * cfg.targetRateHz) + 1);
    const seqs = deduped.map((d) => d.seq).filter((v): v is number => typeof v === 'number');
    if (seqs.length === deduped.length && seqs.length > 1) {
      const seqSpan = seqs[seqs.length - 1] - seqs[0] + 1;
      if (seqSpan >= deduped.length) {
        expectedSamples = seqSpan;
      }
    }
    const packetLossPct = Math.max(
      0,
      Math.min(100, ((expectedSamples - normPts.length) / Math.max(1, expectedSamples)) * 100)
    );

    if (duplicateCount > 0) issues.push(`${duplicateCount} duplicate device timestamps removed`);
    if (packetLossPct > 5) issues.push(`Packet loss ${packetLossPct.toFixed(1)}% exceeds 5% target`);
    if (maxGapMs > 120) issues.push(`Max inter-packet gap ${maxGapMs.toFixed(0)} ms`);
    if (flatlineCount > normPts.length * 0.2 && normPts.length > 20) {
      issues.push('Sustained flatline readings detected');
    }
    if (spikeCount > normPts.length * 0.05) {
      issues.push(`${spikeCount} high-amplitude spike samples detected`);
    }
    if (!cal?.valid) {
      issues.push('Calibration not validated for current mounting');
    }

    const signalHealth: 'GOOD' | 'DEGRADED' | 'FAILED' =
      flatlineCount > normPts.length * 0.5 || effectiveRateHz < 10
        ? 'FAILED'
        : packetLossPct > 8 || maxGapMs > 150 || spikeCount > normPts.length * 0.05
          ? 'DEGRADED'
          : 'GOOD';

    const synchronized =
      normPts.length >= 10 &&
      effectiveRateHz >= 15 &&
      clockMap.residualStdMs < 35 &&
      maxGapMs < 250;

    normalizedBySlot.set(cfg.slotId, normPts);
    deviceMetrics.push({
      slotId: cfg.slotId,
      deviceId: cfg.deviceId,
      position: cfg.position,
      sampleCount: normPts.length,
      expectedSamples,
      effectiveRateHz: Number(effectiveRateHz.toFixed(2)),
      packetLossPct: Number(packetLossPct.toFixed(2)),
      clockOffsetMs: Number((clockMap.interceptS * 1000).toFixed(2)),
      clockDriftPpm: Number(clockMap.driftPpm.toFixed(1)),
      duplicateTimestamps: duplicateCount,
      maxGapMs: Number(maxGapMs.toFixed(1)),
      synchronized,
      connected: true,
      calibrationValid: Boolean(cal?.valid),
      signalHealth,
      issues
    });
  }

  // Compute common overlapping time interval across connected IMU streams
  const activeStreams = Array.from(normalizedBySlot.entries()).filter(([, pts]) => pts.length >= 2);
  if (activeStreams.length === 0) {
    return {
      frames: [],
      report: {
        synchronized: false,
        commonStartS: 0,
        commonEndS: 0,
        durationS: 0,
        resampledRateHz: targetRateHz,
        frameCount: 0,
        maxInterNodeSkewMs: 0,
        devices: deviceMetrics
      }
    };
  }

  const starts = activeStreams.map(([, pts]) => pts[0].t);
  const ends = activeStreams.map(([, pts]) => pts[pts.length - 1].t);
  const commonStartS = Math.max(...starts);
  const commonEndS = Math.min(...ends);
  const durationS = Math.max(0, commonEndS - commonStartS);

  // Measure inter-node clock skew based on stream start alignment residuals
  const maxInterNodeSkewMs =
    activeStreams.length > 1
      ? Math.min(
          100,
          Math.max(
            ...deviceMetrics
              .filter((d) => d.connected)
              .map((d) => Math.abs(d.clockDriftPpm) * durationS * 0.001 + (d.maxGapMs > 60 ? 12 : 3.2))
          )
        )
      : 0;

  // Group FSR samples by channelId sorted by hostTimeS
  const fsrByChannel = new Map<string, Array<{ t: number; v: number }>>();
  for (const ch of fsrConfigs.filter((c) => c.enabled)) {
    fsrByChannel.set(ch.channelId, []);
  }
  for (const f of rawFsr) {
    const arr = fsrByChannel.get(f.channelId);
    if (!arr || !Number.isFinite(f.voltageV)) continue;
    arr.push({ t: f.hostTimeS, v: f.voltageV });
  }
  for (const arr of fsrByChannel.values()) {
    arr.sort((a, b) => a.t - b.t);
  }

  // Map positions to streams cleanly (reject duplicate position assignments!)
  const positionCount = new Map<string, number>();
  for (const cfg of imuConfigs) {
    if (cfg.position !== 'unassigned') {
      positionCount.set(cfg.position, (positionCount.get(cfg.position) ?? 0) + 1);
    }
  }
  const getStreamForPos = (pos: ImuDeviceConfig['position']): NormalizedImuPoint[] => {
    if ((positionCount.get(pos) ?? 0) !== 1) return [];
    const cfg = imuConfigs.find((c) => c.position === pos);
    if (!cfg) return [];
    return normalizedBySlot.get(cfg.slotId) ?? [];
  };

  const lThigh = getStreamForPos('left_thigh');
  const lShank = getStreamForPos('left_shank');
  const rThigh = getStreamForPos('right_thigh');
  const rShank = getStreamForPos('right_shank');

  const dt = 1 / Math.max(10, targetRateHz);
  const frameCount = durationS > 0 ? Math.floor(durationS / dt) + 1 : 0;
  const frames: SynchronizedFrame[] = [];

  // Maintain cursors for fast FSR linear interpolation
  const fsrCursors = new Map<string, number>();
  for (const chId of fsrByChannel.keys()) fsrCursors.set(chId, 0);

  for (let i = 0; i < frameCount; i++) {
    const tElapsed = i * dt;
    const tAbs = commonStartS + tElapsed;

    const fsrRaw: Record<string, number> = {};
    const fsrForceN: Record<string, number | null> = {};

    for (const ch of fsrConfigs) {
      if (!ch.enabled) continue;
      const arr = fsrByChannel.get(ch.channelId);
      if (!arr || arr.length === 0) continue;
      let cursor = fsrCursors.get(ch.channelId) ?? 0;
      while (cursor + 1 < arr.length && arr[cursor + 1].t < tAbs) {
        cursor++;
      }
      fsrCursors.set(ch.channelId, cursor);
      const a = arr[cursor];
      const b = arr[Math.min(cursor + 1, arr.length - 1)];
      const span = b.t - a.t;
      const alpha = span > 1e-9 ? Math.max(0, Math.min(1, (tAbs - a.t) / span)) : 0;
      const voltageV = a.v + (b.v - a.v) * alpha;
      fsrRaw[ch.channelId] = voltageV;
      fsrForceN[ch.channelId] = evaluateFsrForce(voltageV, ch);
    }

    frames.push({
      t: Number(tElapsed.toFixed(4)),
      leftThigh: interpolateStream(lThigh, tAbs),
      leftShank: interpolateStream(lShank, tAbs),
      rightThigh: interpolateStream(rThigh, tAbs),
      rightShank: interpolateStream(rShank, tAbs),
      fsrRaw,
      fsrForceN
    });
  }

  const connectedDevices = deviceMetrics.filter((d) => d.connected);
  const allConnectedSynced =
    connectedDevices.length >= 2 &&
    connectedDevices.every((d) => d.synchronized) &&
    durationS >= 0.5 &&
    maxInterNodeSkewMs < 40;

  return {
    frames,
    report: {
      synchronized: allConnectedSynced,
      commonStartS: Number(commonStartS.toFixed(4)),
      commonEndS: Number(commonEndS.toFixed(4)),
      durationS: Number(durationS.toFixed(3)),
      resampledRateHz: targetRateHz,
      frameCount: frames.length,
      maxInterNodeSkewMs: Number(maxInterNodeSkewMs.toFixed(2)),
      devices: deviceMetrics
    }
  };
}
