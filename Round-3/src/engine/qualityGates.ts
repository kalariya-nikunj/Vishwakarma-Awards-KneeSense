import type {
  GaitSummary,
  ImuCalibrationParams,
  ImuDeviceConfig,
  LegKinematicSummary,
  PressureSummary,
  ProtocolType,
  QualityGateResult,
  QualityReport,
  QualityStatus,
  SyncReport
} from '../types/kneesense';

export function evaluateQualityGates(params: {
  protocol: ProtocolType;
  imuConfigs: ImuDeviceConfig[];
  calibrations: ImuCalibrationParams[];
  syncReport: SyncReport;
  leftKnee: LegKinematicSummary;
  rightKnee: LegKinematicSummary;
  gait: GaitSummary;
  pressure: PressureSummary;
}): QualityReport {
  const { protocol, imuConfigs, calibrations, syncReport, leftKnee, rightKnee, gait, pressure } =
    params;

  const connected = syncReport.devices.filter((d) => d.connected);
  const maxLoss = connected.length > 0 ? Math.max(...connected.map((d) => d.packetLossPct)) : 100;

  // Gate 1: Packet completeness
  const gate1Status: QualityStatus =
    connected.length < 2
      ? 'WITHHELD'
      : maxLoss <= 5 && connected.length >= 2
        ? 'COMPLETE'
        : maxLoss <= 15
          ? 'REPEAT_REQUIRED'
          : 'WITHHELD';

  const gate1: QualityGateResult = {
    gateNumber: 1,
    id: 'packet_completeness',
    name: 'Packet Completeness',
    status: gate1Status,
    metricValue: `${connected.length}/4 nodes · max loss ${maxLoss.toFixed(1)}%`,
    summary:
      connected.length === 4 && maxLoss <= 5
        ? 'All four IMU nodes delivered complete packet streams within loss tolerance.'
        : connected.length >= 2 && maxLoss <= 5
          ? `${connected.length} of 4 IMU nodes active (unilateral configuration); packet loss within tolerance.`
          : connected.length < 2
            ? 'Fewer than two IMU nodes received packets; thigh-shank pair unavailable.'
            : `Elevated packet loss (${maxLoss.toFixed(1)}%) detected across active BLE links.`,
    details: syncReport.devices.map(
      (d) =>
        `${d.slotId} (${d.deviceId}): ${d.sampleCount} samples, ${d.effectiveRateHz.toFixed(1)} Hz, ${d.packetLossPct.toFixed(1)}% loss`
    )
  };

  // Gate 2: Timestamp alignment
  const gate2Status: QualityStatus =
    !syncReport.synchronized || syncReport.frameCount < 25
      ? connected.length >= 2
        ? 'REPEAT_REQUIRED'
        : 'WITHHELD'
      : syncReport.maxInterNodeSkewMs <= 20
        ? 'COMPLETE'
        : syncReport.maxInterNodeSkewMs <= 40
          ? 'REPEAT_REQUIRED'
          : 'WITHHELD';

  const gate2: QualityGateResult = {
    gateNumber: 2,
    id: 'timestamp_alignment',
    name: 'Timestamp Alignment',
    status: gate2Status,
    metricValue: `max skew ${syncReport.maxInterNodeSkewMs.toFixed(1)} ms · ${syncReport.frameCount} frames`,
    summary:
      gate2Status === 'COMPLETE'
        ? `Streams aligned onto ${syncReport.resampledRateHz} Hz common grid with ${syncReport.maxInterNodeSkewMs.toFixed(1)} ms estimated skew.`
        : 'Inter-node timestamp skew or short overlap duration degrades relative angle alignment.',
    details: [
      `Common overlap duration: ${syncReport.durationS.toFixed(2)} s`,
      `Resampled grid rate: ${syncReport.resampledRateHz} Hz`,
      ...connected.map(
        (d) =>
          `${d.slotId}: offset ${d.clockOffsetMs.toFixed(1)} ms, drift ${d.clockDriftPpm.toFixed(1)} ppm, max gap ${d.maxGapMs.toFixed(0)} ms`
      )
    ]
  };

  // Gate 3: Calibration validity & unique anatomical mapping
  const posCounts = new Map<string, number>();
  for (const cfg of imuConfigs) {
    if (cfg.position !== 'unassigned') {
      posCounts.set(cfg.position, (posCounts.get(cfg.position) ?? 0) + 1);
    }
  }
  const hasDuplicateAssignments = Array.from(posCounts.values()).some((c) => c > 1);
  const activeSlotIds = new Set(connected.map((d) => d.slotId));
  const validCalCount = calibrations.filter(
    (c) => activeSlotIds.has(c.slotId) && c.valid
  ).length;

  const gate3Status: QualityStatus = hasDuplicateAssignments
    ? 'WITHHELD'
    : connected.length >= 2 && validCalCount === connected.length
      ? 'COMPLETE'
      : 'REPEAT_REQUIRED';

  const gate3: QualityGateResult = {
    gateNumber: 3,
    id: 'calibration_validity',
    name: 'Calibration Validity',
    status: gate3Status,
    metricValue: `${validCalCount}/${connected.length} active nodes calibrated`,
    summary: hasDuplicateAssignments
      ? 'Duplicate anatomical position assignment detected. Reassign IMUs before computing knee angles.'
      : validCalCount === connected.length && connected.length >= 2
        ? 'All active IMU nodes have valid stationary gyro-bias and neutral-standing calibration.'
        : 'One or more active nodes lack validated neutral calibration for current mounting.',
    details: connected.map((d) => {
      const cal = calibrations.find((c) => c.slotId === d.slotId);
      return cal?.valid
        ? `${d.slotId} (${d.position}): calibrated (stationary SD ${cal.stationaryStdDps.toFixed(2)} deg/s)`
        : `${d.slotId} (${d.position}): uncalibrated or rejected`;
    })
  };

  // Gate 4: Signal quality (flatline, noise, saturation, spikes)
  const failedNodes = connected.filter((d) => d.signalHealth === 'FAILED');
  const degradedNodes = connected.filter((d) => d.signalHealth === 'DEGRADED');
  const badFsr = pressure.channels.filter(
    (c) => c.healthStatus === 'FLATLINE' || c.healthStatus === 'SATURATED'
  );

  const gate4Status: QualityStatus =
    failedNodes.length > 0 || connected.length === 0
      ? 'WITHHELD'
      : degradedNodes.length > 0 || badFsr.length > 0
        ? 'REPEAT_REQUIRED'
        : 'COMPLETE';

  const gate4: QualityGateResult = {
    gateNumber: 4,
    id: 'signal_quality',
    name: 'Signal Quality',
    status: gate4Status,
    metricValue: `${connected.length - failedNodes.length - degradedNodes.length}/${connected.length} IMUs nominal`,
    summary:
      gate4Status === 'COMPLETE'
        ? 'No flatlines, excessive spikes, or FSR channel saturation detected.'
        : 'Signal anomalies detected on one or more channels; review sensor waveforms before interpretation.',
    details: [
      ...connected.flatMap((d) =>
        d.issues.length > 0
          ? d.issues.map((iss) => `${d.slotId}: ${iss}`)
          : [`${d.slotId}: nominal signal range`]
      ),
      ...badFsr.map((f) => `${f.channelId} (${f.label}): ${f.healthStatus.toLowerCase()}`)
    ]
  };

  // Gate 5: Movement validity (did participant execute selected protocol?)
  const maxRom = Math.max(leftKnee.romDeg ?? 0, rightKnee.romDeg ?? 0);
  let movementValid = false;
  let movementSummary = '';
  if (protocol === 'stationary_calibration') {
    movementValid = maxRom < 10 && syncReport.durationS >= 2;
    movementSummary = movementValid
      ? `Stationary hold confirmed (knee excursion ${maxRom.toFixed(1)}° < 10°).`
      : `Movement exceeded stationary limit (${maxRom.toFixed(1)}°). Repeat hold still.`;
  } else if (protocol === 'normal_walking') {
    movementValid = gait.totalSteps >= 4 && maxRom >= 15;
    movementSummary = movementValid
      ? `Walking protocol confirmed (${gait.totalSteps} detected steps, peak ROM ${maxRom.toFixed(1)}°).`
      : `Insufficient walking activity detected (${gait.totalSteps} steps, ROM ${maxRom.toFixed(1)}°).`;
  } else if (
    protocol === 'sit_to_stand' ||
    protocol === 'knee_flexion' ||
    protocol === 'knee_extension'
  ) {
    movementValid = maxRom >= 20 && syncReport.durationS >= 3;
    movementSummary = movementValid
      ? `Targeted knee excursion verified (ROM ${maxRom.toFixed(1)}° over ${syncReport.durationS.toFixed(1)} s).`
      : `Measured knee ROM (${maxRom.toFixed(1)}°) below expected protocol threshold (20°).`;
  } else {
    movementValid = syncReport.durationS >= 2;
    movementSummary = `Free movement recording captured (${syncReport.durationS.toFixed(1)} s).`;
  }

  const gate5Status: QualityStatus =
    syncReport.frameCount < 20 ? 'WITHHELD' : movementValid ? 'COMPLETE' : 'REPEAT_REQUIRED';

  const gate5: QualityGateResult = {
    gateNumber: 5,
    id: 'movement_validity',
    name: 'Movement Validity',
    status: gate5Status,
    metricValue:
      protocol === 'normal_walking'
        ? `${gait.totalSteps} steps · ROM ${maxRom.toFixed(1)}°`
        : `ROM ${maxRom.toFixed(1)}° · ${syncReport.durationS.toFixed(1)} s`,
    summary: movementSummary,
    details: [
      `Selected protocol: ${protocol.replace(/_/g, ' ')}`,
      `Left knee ROM: ${leftKnee.romDeg !== null ? `${leftKnee.romDeg.toFixed(1)}°` : 'unavailable'}`,
      `Right knee ROM: ${rightKnee.romDeg !== null ? `${rightKnee.romDeg.toFixed(1)}°` : 'unavailable'}`
    ]
  };

  // Gate 6: Repeatability (sufficient valid cycles for comparison)
  const validCycles = gait.cycles.filter((c) => c.valid).length;
  let gate6Status: QualityStatus;
  let gate6Summary: string;
  if (protocol === 'stationary_calibration' || protocol === 'free_movement') {
    gate6Status = syncReport.durationS >= 2 ? 'COMPLETE' : 'REPEAT_REQUIRED';
    gate6Summary = 'Cycle repeatability gate not required for stationary/free protocol.';
  } else if (protocol === 'normal_walking') {
    gate6Status =
      validCycles >= 4 ? 'COMPLETE' : validCycles >= 2 ? 'REPEAT_REQUIRED' : 'WITHHELD';
    gate6Summary =
      validCycles >= 4
        ? `${validCycles} valid gait cycles analyzed; sufficient for cycle-to-cycle variability and baseline comparison.`
        : `Only ${validCycles} valid gait cycles detected (target >= 4 for reliable comparison).`;
  } else {
    const cv = leftKnee.cycleVariabilityCvPct ?? rightKnee.cycleVariabilityCvPct;
    gate6Status = maxRom >= 20 && syncReport.durationS >= 5 ? 'COMPLETE' : 'REPEAT_REQUIRED';
    gate6Summary =
      cv !== null
        ? `Repeated excursion variability CV = ${cv.toFixed(1)}%.`
        : 'Record at least 3 repetitions to assess cycle-to-cycle repeatability.';
  }

  const gate6: QualityGateResult = {
    gateNumber: 6,
    id: 'repeatability',
    name: 'Cycle Repeatability',
    status: gate6Status,
    metricValue:
      protocol === 'normal_walking' ? `${validCycles} valid cycles` : `${syncReport.durationS.toFixed(1)} s trial`,
    summary: gate6Summary,
    details: [
      `Valid left gait cycles: ${gait.cycles.filter((c) => c.side === 'left' && c.valid).length}`,
      `Valid right gait cycles: ${gait.cycles.filter((c) => c.side === 'right' && c.valid).length}`
    ]
  };

  const gates: QualityGateResult[] = [gate1, gate2, gate3, gate4, gate5, gate6];
  const passedCount = gates.filter((g) => g.status === 'COMPLETE').length;
  const anyWithheld = gates.some((g) => g.status === 'WITHHELD');
  const anyRepeat = gates.some((g) => g.status === 'REPEAT_REQUIRED');

  const overallStatus: QualityStatus = anyWithheld
    ? 'WITHHELD'
    : anyRepeat
      ? 'REPEAT_REQUIRED'
      : 'COMPLETE';

  const canInterpretKneeAngles =
    gate1Status !== 'WITHHELD' && gate2Status !== 'WITHHELD' && gate3Status !== 'WITHHELD';
  const canInterpretGait = gate1Status !== 'WITHHELD' && gate5Status !== 'WITHHELD';
  const canInterpretPressure = pressure.available && pressure.qualityStatus !== 'WITHHELD';

  const guidance =
    overallStatus === 'COMPLETE'
      ? 'All six signal quality gates passed. Derived movement and gait measurements are ready for research review.'
      : overallStatus === 'REPEAT_REQUIRED'
        ? 'One or more quality checks flagged caution. Inspect calibration, packet loss, or cycle count before comparing across sessions.'
        : 'Critical acquisition or mapping prerequisites failed. Affected derived metrics are withheld to prevent invalid interpretation.';

  return {
    overallStatus,
    passedCount,
    totalGates: 6,
    gates,
    canInterpretKneeAngles,
    canInterpretGait,
    canInterpretPressure,
    guidance
  };
}
