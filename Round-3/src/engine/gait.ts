import type {
  FootSide,
  FsrChannelConfig,
  FsrLocation,
  GaitCycle,
  GaitEvent,
  GaitSummary,
  KneeAnglePoint,
  SynchronizedFrame
} from '../types/kneesense';
import { adaptiveWeightedSlidingFilter, butterworthBandpass } from './filters';

const HEEL_LOCS = new Set<FsrLocation>(['heel', 'medial_heel', 'lateral_heel']);
const FOREFOOT_LOCS = new Set<FsrLocation>([
  'forefoot',
  'first_metatarsal',
  'metatarsal_2_3',
  'metatarsal_4_5',
  'toe'
]);

interface SideFsrAvailability {
  hasHeel: boolean;
  hasForefoot: boolean;
  heelIds: string[];
  forefootIds: string[];
  allIds: string[];
  calibrated: boolean;
}

function inspectFootFsr(
  side: FootSide,
  fsrConfigs: FsrChannelConfig[],
  frames: SynchronizedFrame[]
): SideFsrAvailability {
  const footChannels = fsrConfigs.filter(
    (c) =>
      c.enabled &&
      c.foot === side &&
      frames.some((f) => Number.isFinite(f.fsrRaw[c.channelId]))
  );
  const heelIds = footChannels.filter((c) => HEEL_LOCS.has(c.location)).map((c) => c.channelId);
  const forefootIds = footChannels
    .filter((c) => FOREFOOT_LOCS.has(c.location))
    .map((c) => c.channelId);
  const calibrated =
    footChannels.length > 0 && footChannels.every((c) => Boolean(c.calibration));

  return {
    hasHeel: heelIds.length > 0,
    hasForefoot: forefootIds.length > 0,
    heelIds,
    forefootIds,
    allIds: footChannels.map((c) => c.channelId),
    calibrated
  };
}

function sumChannelSeries(
  frames: SynchronizedFrame[],
  channelIds: string[],
  useForce: boolean
): number[] {
  const raw = frames.map((f) => {
    let sum = 0;
    for (const id of channelIds) {
      const val = useForce ? f.fsrForceN[id] : f.fsrRaw[id];
      if (val !== null && val !== undefined && Number.isFinite(val)) {
        sum += val;
      }
    }
    return sum;
  });
  return adaptiveWeightedSlidingFilter(raw, 2, 1.8);
}

/**
 * Detect foot contact / lift events using FSR with hysteresis & refractory gating,
 * or fall back cleanly to sagittal shank angular velocity (Butterworth 0.3–5 Hz) when FSR is unavailable.
 */
function detectLegGaitCycles(
  side: FootSide,
  frames: SynchronizedFrame[],
  kneeWaveform: KneeAnglePoint[],
  fsrConfigs: FsrChannelConfig[],
  sampleRateHz: number,
  options: {
    contactThresholdN: number;
    hysteresisN: number;
    refractoryPeriodMs: number;
    bandpassLowHz: number;
    bandpassHighHz: number;
  }
): {
  events: GaitEvent[];
  cycles: GaitCycle[];
  modelUsed: 'FULL_5_EVENT' | 'REDUCED_2_EVENT' | 'UNAVAILABLE';
} {
  if (frames.length < Math.round(sampleRateHz * 1.2)) {
    return { events: [], cycles: [], modelUsed: 'UNAVAILABLE' };
  }

  const fsrInfo = inspectFootFsr(side, fsrConfigs, frames);
  const refractoryS = Math.max(0.25, options.refractoryPeriodMs / 1000);
  const events: GaitEvent[] = [];
  const cycles: GaitCycle[] = [];

  const getKneeMetricsForWindow = (startT: number, endT: number) => {
    const vals: number[] = [];
    for (const p of kneeWaveform) {
      if (p.t >= startT && p.t <= endT) {
        const v = side === 'left' ? p.leftFlexionDeg : p.rightFlexionDeg;
        if (v !== null && Number.isFinite(v)) vals.push(v);
      }
    }
    if (vals.length < 3) {
      return { peak: null, min: null, rom: null };
    }
    const peak = Math.max(...vals);
    const min = Math.min(...vals);
    return {
      peak: Number(peak.toFixed(1)),
      min: Number(min.toFixed(1)),
      rom: Number((peak - min).toFixed(1))
    };
  };

  // Mode 1: FSR-based detection (Full 5-event if heel + forefoot exist, Reduced 2-event if single-zone)
  if (fsrInfo.allIds.length > 0) {
    const totalSeries = sumChannelSeries(frames, fsrInfo.allIds, fsrInfo.calibrated);
    const maxTotal = Math.max(...totalSeries, 0);
    if (maxTotal > (fsrInfo.calibrated ? options.contactThresholdN * 1.4 : 0.2)) {
      const onThresh = fsrInfo.calibrated
        ? options.contactThresholdN
        : Math.max(0.18, maxTotal * 0.22);
      const offThresh = fsrInfo.calibrated
        ? Math.max(1.5, options.contactThresholdN - options.hysteresisN)
        : Math.max(0.08, onThresh * 0.6);

      const heelSeries = fsrInfo.hasHeel
        ? sumChannelSeries(frames, fsrInfo.heelIds, fsrInfo.calibrated)
        : [];
      const forefootSeries = fsrInfo.hasForefoot
        ? sumChannelSeries(frames, fsrInfo.forefootIds, fsrInfo.calibrated)
        : [];
      const heelPeak = heelSeries.length ? Math.max(...heelSeries, 1e-6) : 1;
      const forefootPeak = forefootSeries.length ? Math.max(...forefootSeries, 1e-6) : 1;

      const isFullModel = fsrInfo.hasHeel && fsrInfo.hasForefoot;
      const source = isFullModel ? 'FSR_MULTI' : 'FSR_SINGLE';

      let inStance = totalSeries[0] >= onThresh;
      let lastIcS = -999;
      const contacts: Array<{ icIdx: number; toIdx: number }> = [];
      let currentIcIdx = -1;

      for (let i = 1; i < frames.length; i++) {
        const t = frames[i].t;
        if (!inStance && totalSeries[i] >= onThresh && t - lastIcS >= refractoryS) {
          inStance = true;
          currentIcIdx = i;
          lastIcS = t;
          events.push({
            timeS: t,
            side,
            type: 'IFC',
            label: isFullModel ? 'Initial Heel Contact (IFC)' : 'Initial Contact (IC)',
            source,
            confidence: 0.92
          });
        } else if (inStance && totalSeries[i] <= offThresh) {
          inStance = false;
          if (currentIcIdx >= 0 && t - frames[currentIcIdx].t >= 0.18) {
            contacts.push({ icIdx: currentIcIdx, toIdx: i });
            events.push({
              timeS: t,
              side,
              type: 'LFC',
              label: isFullModel ? 'Last Foot Contact (LFC)' : 'Toe-Off (TO)',
              source,
              confidence: 0.9
            });
          }
          currentIcIdx = -1;
        }
      }

      for (let c = 0; c < contacts.length - 1; c++) {
        const startIdx = contacts[c].icIdx;
        const toIdx = contacts[c].toIdx;
        const nextIcIdx = contacts[c + 1].icIdx;
        const startT = frames[startIdx].t;
        const toT = frames[toIdx].t;
        const endT = frames[nextIcIdx].t;
        const dur = endT - startT;
        const stanceDur = toT - startT;
        const swingDur = endT - toT;
        const valid = dur >= 0.55 && dur <= 2.4 && stanceDur > 0.2 && swingDur > 0.12;

        let subPhases: GaitCycle['subPhases'] = undefined;
        if (isFullModel && valid) {
          const ffOn = forefootPeak * 0.18;
          const ffFlat = forefootPeak * 0.48;
          const heelOff = heelPeak * 0.22;

          let imcIdx = startIdx;
          for (let j = startIdx; j <= toIdx; j++) {
            if (forefootSeries[j] >= ffOn) {
              imcIdx = j;
              break;
            }
          }
          let iffcIdx = imcIdx;
          for (let j = imcIdx; j <= toIdx; j++) {
            if (forefootSeries[j] >= ffFlat) {
              iffcIdx = j;
              break;
            }
          }
          let hoIdx = iffcIdx;
          for (let j = iffcIdx; j <= toIdx; j++) {
            if (heelSeries[j] <= heelOff) {
              hoIdx = j;
              break;
            }
          }

          const tImc = frames[imcIdx].t;
          const tIffc = frames[iffcIdx].t;
          const tHo = frames[hoIdx].t;

          events.push(
            { timeS: tImc, side, type: 'IMC', label: 'Initial Metatarsal Contact (IMC)', source, confidence: 0.85 },
            { timeS: tIffc, side, type: 'IFFC', label: 'Initial Forefoot Flat Contact (IFFC)', source, confidence: 0.83 },
            { timeS: tHo, side, type: 'HO', label: 'Heel Off (HO)', source, confidence: 0.86 }
          );

          const icpS = Math.max(0, tImc - startT);
          const ffcpS = Math.max(0, tIffc - tImc);
          const ffpS = Math.max(0, tHo - tIffc);
          const ffpopS = Math.max(0, toT - tHo);
          const safeStance = Math.max(1e-6, stanceDur);

          subPhases = {
            icpS: Number(icpS.toFixed(3)),
            ffcpS: Number(ffcpS.toFixed(3)),
            ffpS: Number(ffpS.toFixed(3)),
            ffpopS: Number(ffpopS.toFixed(3)),
            icpPct: Number(((icpS / safeStance) * 100).toFixed(1)),
            ffcpPct: Number(((ffcpS / safeStance) * 100).toFixed(1)),
            ffpPct: Number(((ffpS / safeStance) * 100).toFixed(1)),
            ffpopPct: Number(((ffpopS / safeStance) * 100).toFixed(1))
          };
        }

        const km = getKneeMetricsForWindow(startT, endT);
        cycles.push({
          cycleIndex: c + 1,
          side,
          startTimeS: Number(startT.toFixed(3)),
          toeOffTimeS: Number(toT.toFixed(3)),
          endTimeS: Number(endT.toFixed(3)),
          durationS: Number(dur.toFixed(3)),
          stanceDurationS: Number(stanceDur.toFixed(3)),
          swingDurationS: Number(swingDur.toFixed(3)),
          stancePct: Number(((stanceDur / Math.max(1e-6, dur)) * 100).toFixed(1)),
          swingPct: Number(((swingDur / Math.max(1e-6, dur)) * 100).toFixed(1)),
          subPhases,
          peakKneeFlexionDeg: km.peak,
          minKneeAngleDeg: km.min,
          kneeRomDeg: km.rom,
          valid,
          confidence: valid ? 0.91 : 0.45,
          eventModel: isFullModel ? 'FULL_5_EVENT' : 'REDUCED_2_EVENT'
        });
      }

      events.sort((a, b) => a.timeS - b.timeS);
      return { events, cycles, modelUsed: isFullModel ? 'FULL_5_EVENT' : 'REDUCED_2_EVENT' };
    }
  }

  // Mode 2: Reduced IMU-only gait event detection via Butterworth bandpass-filtered shank angular velocity
  const shankKey = side === 'left' ? 'leftShank' : 'rightShank';
  const hasShank = frames.filter((f) => f[shankKey]).length > sampleRateHz;
  if (!hasShank) {
    return { events: [], cycles: [], modelUsed: 'UNAVAILABLE' };
  }

  // Select dominant sagittal gyro axis dynamically (axis with largest RMS angular velocity)
  const gx = frames.map((f) => f[shankKey]?.gx ?? 0);
  const gy = frames.map((f) => f[shankKey]?.gy ?? 0);
  const gz = frames.map((f) => f[shankKey]?.gz ?? 0);
  const rms = (arr: number[]) =>
    Math.sqrt(arr.reduce((s, v) => s + v * v, 0) / Math.max(1, arr.length));
  const axes = [gx, gy, gz];
  const rmsVals = axes.map(rms);
  const bestIdx = rmsVals.indexOf(Math.max(...rmsVals));
  if (rmsVals[bestIdx] < 18) {
    // Stationary / insufficient cyclic gait motion
    return { events: [], cycles: [], modelUsed: 'REDUCED_2_EVENT' };
  }

  const filteredGyro = butterworthBandpass(
    axes[bestIdx],
    sampleRateHz,
    options.bandpassLowHz,
    options.bandpassHighHz
  );

  // Align swing peaks to positive polarity
  const maxPos = Math.max(...filteredGyro);
  const maxNeg = Math.abs(Math.min(...filteredGyro));
  const oriented = maxNeg > maxPos * 1.15 ? filteredGyro.map((v) => -v) : filteredGyro;
  const peakAmp = Math.max(...oriented, 1);
  const swingThresh = Math.max(35, peakAmp * 0.42);
  const minDistSamples = Math.max(10, Math.round(refractoryS * sampleRateHz));

  // Locate mid-swing peaks, then find preceding Toe-Off trough and subsequent Heel-Strike trough
  const midSwings: number[] = [];
  for (let i = 2; i < oriented.length - 2; i++) {
    if (
      oriented[i] >= swingThresh &&
      oriented[i] >= oriented[i - 1] &&
      oriented[i] >= oriented[i + 1]
    ) {
      if (midSwings.length === 0 || i - midSwings[midSwings.length - 1] >= minDistSamples) {
        midSwings.push(i);
      } else if (oriented[i] > oriented[midSwings.length - 1]) {
        midSwings[midSwings.length - 1] = i;
      }
    }
  }

  const searchWin = Math.round(sampleRateHz * 0.4);
  const icIndices: number[] = [];
  const toIndices: number[] = [];

  for (const msIdx of midSwings) {
    // Toe-off precedes mid-swing peak (local minimum)
    let toIdx = msIdx;
    let toMin = oriented[msIdx];
    for (let j = Math.max(0, msIdx - searchWin); j < msIdx; j++) {
      if (oriented[j] < toMin) {
        toMin = oriented[j];
        toIdx = j;
      }
    }
    // Initial contact follows mid-swing peak (local minimum)
    let icIdx = msIdx;
    let icMin = oriented[msIdx];
    for (let j = msIdx + 1; j <= Math.min(oriented.length - 1, msIdx + searchWin); j++) {
      if (oriented[j] < icMin) {
        icMin = oriented[j];
        icIdx = j;
      }
    }
    toIndices.push(toIdx);
    icIndices.push(icIdx);
    events.push(
      { timeS: frames[toIdx].t, side, type: 'LFC', label: 'Toe-Off (IMU est.)', source: 'IMU_GYRO', confidence: 0.74 },
      { timeS: frames[icIdx].t, side, type: 'IFC', label: 'Initial Contact (IMU est.)', source: 'IMU_GYRO', confidence: 0.78 }
    );
  }

  for (let k = 0; k < icIndices.length - 1; k++) {
    const startIdx = icIndices[k];
    const nextToIdx = toIndices[k + 1];
    const endIdx = icIndices[k + 1];
    if (nextToIdx <= startIdx || endIdx <= nextToIdx) continue;
    const startT = frames[startIdx].t;
    const toT = frames[nextToIdx].t;
    const endT = frames[endIdx].t;
    const dur = endT - startT;
    const stanceDur = toT - startT;
    const swingDur = endT - toT;
    const valid = dur >= 0.55 && dur <= 2.4 && stanceDur > 0.2 && swingDur > 0.12;
    const km = getKneeMetricsForWindow(startT, endT);

    cycles.push({
      cycleIndex: k + 1,
      side,
      startTimeS: Number(startT.toFixed(3)),
      toeOffTimeS: Number(toT.toFixed(3)),
      endTimeS: Number(endT.toFixed(3)),
      durationS: Number(dur.toFixed(3)),
      stanceDurationS: Number(stanceDur.toFixed(3)),
      swingDurationS: Number(swingDur.toFixed(3)),
      stancePct: Number(((stanceDur / Math.max(1e-6, dur)) * 100).toFixed(1)),
      swingPct: Number(((swingDur / Math.max(1e-6, dur)) * 100).toFixed(1)),
      peakKneeFlexionDeg: km.peak,
      minKneeAngleDeg: km.min,
      kneeRomDeg: km.rom,
      valid,
      confidence: valid ? 0.76 : 0.4,
      eventModel: 'REDUCED_2_EVENT'
    });
  }

  events.sort((a, b) => a.timeS - b.timeS);
  return { events, cycles, modelUsed: 'REDUCED_2_EVENT' };
}

export function analyzeGait(
  frames: SynchronizedFrame[],
  kneeWaveform: KneeAnglePoint[],
  fsrConfigs: FsrChannelConfig[],
  sampleRateHz: number,
  referenceDistanceM: number | null,
  options: {
    contactThresholdN: number;
    hysteresisN: number;
    refractoryPeriodMs: number;
    bandpassLowHz: number;
    bandpassHighHz: number;
  }
): GaitSummary {
  const left = detectLegGaitCycles('left', frames, kneeWaveform, fsrConfigs, sampleRateHz, options);
  const right = detectLegGaitCycles('right', frames, kneeWaveform, fsrConfigs, sampleRateHz, options);

  const allEvents = [...left.events, ...right.events].sort((a, b) => a.timeS - b.timeS);
  const allCycles = [...left.cycles, ...right.cycles].sort((a, b) => a.startTimeS - b.startTimeS);

  const leftIcEvents = left.events.filter((e) => e.type === 'IFC');
  const rightIcEvents = right.events.filter((e) => e.type === 'IFC');
  const leftSteps = leftIcEvents.length;
  const rightSteps = rightIcEvents.length;
  const totalSteps = leftSteps + rightSteps;

  const validLeftCycles = left.cycles.filter((c) => c.valid);
  const validRightCycles = right.cycles.filter((c) => c.valid);
  const validAllCycles = allCycles.filter((c) => c.valid);

  const allIcTimes = [...leftIcEvents, ...rightIcEvents].map((e) => e.timeS).sort((a, b) => a - b);
  const activeWalkDurationS =
    allIcTimes.length >= 2 ? Math.max(0.5, allIcTimes[allIcTimes.length - 1] - allIcTimes[0]) : 0;

  // Cadence: (N_steps - 1) intervals over active span, or total steps if bilateral span valid
  const cadenceSpm =
    allIcTimes.length >= 2 && activeWalkDurationS > 0.5
      ? Number((((allIcTimes.length - 1) / activeWalkDurationS) * 60).toFixed(1))
      : null;

  // Rolling cadence across sliding 4-step windows
  const rollingCadence: Array<{ t: number; cadenceSpm: number }> = [];
  for (let i = 2; i < allIcTimes.length; i++) {
    const dtWin = allIcTimes[i] - allIcTimes[Math.max(0, i - 3)];
    const stepsWin = i - Math.max(0, i - 3);
    if (dtWin > 0.4) {
      rollingCadence.push({
        t: Number(allIcTimes[i].toFixed(2)),
        cadenceSpm: Number(((stepsWin / dtWin) * 60).toFixed(1))
      });
    }
  }

  const avg = (arr: number[]) =>
    arr.length > 0 ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(3)) : null;
  const avg1 = (arr: number[]) =>
    arr.length > 0 ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(1)) : null;

  const meanStrideDurationS = avg(validAllCycles.map((c) => c.durationS));
  const stepIntervals: number[] = [];
  for (let i = 1; i < allIcTimes.length; i++) {
    const dtStep = allIcTimes[i] - allIcTimes[i - 1];
    if (dtStep >= 0.25 && dtStep <= 1.5) stepIntervals.push(dtStep);
  }
  const meanStepDurationS =
    avg(stepIntervals) ?? (meanStrideDurationS ? Number((meanStrideDurationS / 2).toFixed(3)) : null);

  // Reference-distance validated speed and step/stride length
  const hasRefDist = referenceDistanceM !== null && Number.isFinite(referenceDistanceM) && referenceDistanceM > 0;
  let walkingSpeedMs: number | null = null;
  let meanStepLengthM: number | null = null;
  let meanStrideLengthM: number | null = null;

  if (hasRefDist && activeWalkDurationS > 0.5 && totalSteps >= 2) {
    walkingSpeedMs = Number((referenceDistanceM / activeWalkDurationS).toFixed(2));
    // If bilateral, steps = totalSteps; if unilateral (2-node), each ipsilateral strike is 1 full stride (2 steps)
    const effectiveStepCount =
      leftSteps > 0 && rightSteps > 0 ? totalSteps - 1 : Math.max(1, (totalSteps - 1) * 2);
    meanStepLengthM = Number((referenceDistanceM / effectiveStepCount).toFixed(3));
    meanStrideLengthM = Number((meanStepLengthM * 2).toFixed(3));
  }

  // Experimental IMU-only step-length heuristic (inverted pendulum shank swing range — explicitly marked experimental!)
  let experimentalImuStepLengthM: number | null = null;
  if (validAllCycles.length >= 2) {
    const meanRom =
      validAllCycles
        .map((c) => c.kneeRomDeg)
        .filter((v): v is number => v !== null)
        .reduce((s, v, _, a) => s + v / a.length, 0) || 0;
    if (meanRom > 15 && meanStepDurationS) {
      // Rough biomechanical scaling proxy (uncalibrated for subject leg length — strictly experimental)
      const est = Math.max(0.35, Math.min(0.95, 0.32 + (meanRom / 65) * 0.34));
      experimentalImuStepLengthM = Number(est.toFixed(3));
    }
  }

  const eventModel: GaitSummary['eventModel'] =
    left.modelUsed === 'FULL_5_EVENT' || right.modelUsed === 'FULL_5_EVENT'
      ? 'FULL_5_EVENT'
      : left.modelUsed === 'REDUCED_2_EVENT' || right.modelUsed === 'REDUCED_2_EVENT'
        ? 'REDUCED_2_EVENT'
        : 'UNAVAILABLE';

  const eventModelExplanation =
    eventModel === 'FULL_5_EVENT'
      ? 'Full 5-event / 4-subphase stance model (IFC, IMC, IFFC, HO, LFC) supported by distinct calibrated heel and forefoot FSR channels.'
      : eventModel === 'REDUCED_2_EVENT'
        ? 'Reduced 2-event model (Initial Contact & Toe-Off only). Detailed stance sub-phases (ICP, FFCP, FFP, FFPOP) are withheld because separate heel and forefoot FSR sensors are not active on the same foot.'
        : 'Gait event detection unavailable: insufficient shank IMU or FSR foot-contact data.';

  const qualityStatus =
    validAllCycles.length >= 3
      ? 'COMPLETE'
      : totalSteps >= 2
        ? 'REPEAT_REQUIRED'
        : 'WITHHELD';

  return {
    eventModel,
    eventModelExplanation,
    qualityStatus,
    totalSteps,
    leftSteps,
    rightSteps,
    cadenceSpm,
    rollingCadence,
    meanStepDurationS,
    meanStrideDurationS,
    leftStancePct: avg1(validLeftCycles.map((c) => c.stancePct)),
    rightStancePct: avg1(validRightCycles.map((c) => c.stancePct)),
    leftSwingPct: avg1(validLeftCycles.map((c) => c.swingPct)),
    rightSwingPct: avg1(validRightCycles.map((c) => c.swingPct)),
    leftStanceDurationS: avg(validLeftCycles.map((c) => c.stanceDurationS)),
    rightStanceDurationS: avg(validRightCycles.map((c) => c.stanceDurationS)),
    leftSwingDurationS: avg(validLeftCycles.map((c) => c.swingDurationS)),
    rightSwingDurationS: avg(validRightCycles.map((c) => c.swingDurationS)),
    referenceDistanceM: hasRefDist ? referenceDistanceM : null,
    walkingSpeedMs,
    walkingSpeedValidation: hasRefDist ? 'REFERENCE_VALIDATED' : 'UNVALIDATED_ESTIMATE',
    meanStepLengthM,
    meanStrideLengthM,
    stepLengthValidation: hasRefDist ? 'REFERENCE_VALIDATED' : 'EXPERIMENTAL',
    experimentalImuStepLengthM,
    events: allEvents,
    cycles: allCycles
  };
}
