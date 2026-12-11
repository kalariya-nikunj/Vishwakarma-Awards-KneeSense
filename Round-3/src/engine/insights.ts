import type {
  ComparisonDelta,
  GaitSummary,
  LegKinematicSummary,
  PressureSummary,
  QualityReport,
  ResearchInsight,
  SessionComparisonResult,
  SessionRecord
} from '../types/kneesense';

/**
 * Generate transparent, data-backed observations for a single session.
 * Strictly avoids diagnostic claims, abnormality scores, or KOA classification.
 */
export function generateSessionInsights(params: {
  leftKnee: LegKinematicSummary;
  rightKnee: LegKinematicSummary;
  gait: GaitSummary;
  pressure: PressureSummary;
  quality: QualityReport;
}): ResearchInsight[] {
  const { leftKnee, rightKnee, gait, pressure, quality } = params;
  const insights: ResearchInsight[] = [];
  const validCycles = gait.cycles.filter((c) => c.valid).length;

  // 1. Bilateral Knee ROM comparison
  if (leftKnee.romDeg !== null && rightKnee.romDeg !== null) {
    const diff = Number((leftKnee.romDeg - rightKnee.romDeg).toFixed(1));
    const absDiff = Math.abs(diff);
    const meanRom = (leftKnee.romDeg + rightKnee.romDeg) / 2;
    const pctDiff = meanRom > 1 ? Number(((absDiff / meanRom) * 100).toFixed(1)) : 0;

    insights.push({
      id: 'bilateral-knee-rom',
      category: 'bilateral',
      severity: absDiff >= 8 ? 'notable' : 'info',
      title:
        absDiff >= 5
          ? `Left and right knee ROM differ by ${absDiff.toFixed(1)}°`
          : 'Left and right knee ROM are closely matched',
      whatChanged:
        absDiff >= 5
          ? `The ${diff > 0 ? 'left' : 'right'} knee showed a ${absDiff.toFixed(1)}° larger angular excursion than the contralateral knee during this trial.`
          : `Bilateral knee excursion remained within ${absDiff.toFixed(1)}° between left and right legs.`,
      supportingMetrics: [
        `Left knee ROM: ${leftKnee.romDeg.toFixed(1)}° (peak ${leftKnee.maxAngleDeg?.toFixed(1)}°)`,
        `Right knee ROM: ${rightKnee.romDeg.toFixed(1)}° (peak ${rightKnee.maxAngleDeg?.toFixed(1)}°)`
      ],
      magnitudeText: `${diff >= 0 ? '+' : ''}${diff.toFixed(1)}° (${pctDiff}% relative difference)`,
      baselineContext: 'Within-session left vs. right leg comparison',
      validCyclesAnalyzed: validCycles,
      signalQualityStatus: quality.overallStatus,
      limitations:
        'IMU-derived relative flexion estimates; verify identical strap tightness and neutral standing calibration on both legs.'
    });
  }

  // 2. Bilateral Stance Duration Symmetry
  if (gait.leftStancePct !== null && gait.rightStancePct !== null) {
    const stanceDiff = Number((gait.leftStancePct - gait.rightStancePct).toFixed(1));
    const absDiff = Math.abs(stanceDiff);
    insights.push({
      id: 'bilateral-stance-proportion',
      category: 'gait',
      severity: absDiff >= 4 ? 'notable' : 'info',
      title:
        absDiff >= 4
          ? `Stance proportion differs by ${absDiff.toFixed(1)}% between legs`
          : 'Bilateral stance-to-swing timing is symmetric',
      whatChanged:
        absDiff >= 4
          ? `The ${stanceDiff > 0 ? 'left' : 'right'} leg remained in ground contact for a larger fraction of its gait cycle.`
          : 'Left and right stance phase proportions remained within 4 percentage points.',
      supportingMetrics: [
        `Left stance: ${gait.leftStancePct.toFixed(1)}% (${gait.leftStanceDurationS?.toFixed(2)} s)`,
        `Right stance: ${gait.rightStancePct.toFixed(1)}% (${gait.rightStanceDurationS?.toFixed(2)} s)`
      ],
      magnitudeText: `${stanceDiff >= 0 ? '+' : ''}${stanceDiff.toFixed(1)} percentage points`,
      baselineContext: 'Within-session bilateral temporal symmetry',
      validCyclesAnalyzed: validCycles,
      signalQualityStatus: gait.qualityStatus,
      limitations:
        gait.eventModel === 'REDUCED_2_EVENT'
          ? 'Derived from reduced 2-event model; sub-phase contact timing requires separate heel and forefoot FSR sensors.'
          : 'Derived from configured heel and forefoot FSR contact transitions.'
    });
  }

  // 3. Gait variability / cadence consistency
  const cv = leftKnee.cycleVariabilityCvPct ?? rightKnee.cycleVariabilityCvPct;
  if (cv !== null && validCycles >= 3) {
    insights.push({
      id: 'cycle-variability',
      category: 'gait',
      severity: cv >= 10 ? 'caution' : 'info',
      title:
        cv >= 10
          ? `Elevated cycle-to-cycle knee flexion variability (CV ${cv.toFixed(1)}%)`
          : `Consistent cycle-to-cycle knee flexion repeatability (CV ${cv.toFixed(1)}%)`,
      whatChanged:
        cv >= 10
          ? 'Peak knee flexion angles varied substantially across consecutive gait cycles.'
          : 'Peak knee flexion angles remained repeatable across consecutive cycles.',
      supportingMetrics: [
        `Cadence: ${gait.cadenceSpm !== null ? `${gait.cadenceSpm.toFixed(1)} steps/min` : 'unavailable'}`,
        `Mean stride duration: ${gait.meanStrideDurationS !== null ? `${gait.meanStrideDurationS.toFixed(2)} s` : 'unavailable'}`
      ],
      magnitudeText: `Peak flexion CV = ${cv.toFixed(1)}%`,
      baselineContext: 'Cross-cycle repeatability within current recording',
      validCyclesAnalyzed: validCycles,
      signalQualityStatus: quality.overallStatus,
      limitations: 'Turning, acceleration, or deceleration segments within short walkways increase apparent cycle variability.'
    });
  }

  // 4. Plantar load distribution
  if (pressure.available && pressure.channels.length >= 2) {
    const sorted = pressure.channels
      .slice()
      .sort((a, b) => (b.relativeContributionPct ?? 0) - (a.relativeContributionPct ?? 0));
    const top = sorted[0];
    const unitLabel = pressure.compatibleUnitsForContribution ? 'calibrated force impulse (N·s)' : 'raw voltage impulse (V·s)';

    insights.push({
      id: 'pressure-distribution-summary',
      category: 'pressure',
      severity: pressure.bilateralLoadSymmetryPct !== null && pressure.bilateralLoadSymmetryPct < 88 ? 'notable' : 'info',
      title: `Highest plantar load impulse recorded at ${top.label}`,
      whatChanged: `${top.label} (${top.foot} foot) accounted for ${top.relativeContributionPct?.toFixed(1)}% of total configured channel impulse.`,
      supportingMetrics: sorted.slice(0, 4).map((ch) =>
        ch.calibrated && ch.peakForceN !== null && ch.impulseNs !== null
          ? `${ch.label}: peak ${ch.peakForceN.toFixed(1)} N, impulse ${ch.impulseNs.toFixed(1)} N·s (${ch.relativeContributionPct?.toFixed(1)}%)`
          : `${ch.label}: raw peak ${ch.rawPeakV.toFixed(2)} V (${ch.relativeContributionPct?.toFixed(1)}% raw)`
      ),
      magnitudeText:
        pressure.bilateralLoadSymmetryPct !== null
          ? `Bilateral load symmetry ${pressure.bilateralLoadSymmetryPct.toFixed(1)}%`
          : `${top.relativeContributionPct?.toFixed(1)}% share of ${unitLabel}`,
      baselineContext: `${pressure.configuredChannelCount} configured FSR channel(s), ${pressure.calibratedChannelCount} calibrated`,
      validCyclesAnalyzed: validCycles,
      signalQualityStatus: pressure.qualityStatus,
      limitations:
        'Plantar load reflects only configured foot-insole contact sites and does not measure internal knee joint contact force.'
    });
  }

  // 5. Quality gate advisory if not complete
  if (quality.overallStatus !== 'COMPLETE') {
    const flagged = quality.gates.filter((g) => g.status !== 'COMPLETE');
    insights.push({
      id: 'quality-advisory',
      category: 'quality',
      severity: 'caution',
      title: `Session quality status: ${quality.overallStatus.replace('_', ' ')}`,
      whatChanged: `${flagged.length} of 6 quality gates require attention before drawing longitudinal conclusions.`,
      supportingMetrics: flagged.map((g) => `Gate ${g.gateNumber} (${g.name}): ${g.status} — ${g.summary}`),
      magnitudeText: `${quality.passedCount}/6 gates passed`,
      baselineContext: 'Pre-interpretation quality verification',
      validCyclesAnalyzed: validCycles,
      signalQualityStatus: quality.overallStatus,
      limitations: 'Withheld or repeat-required trials should not be used to establish a personal reference baseline.'
    });
  }

  return insights;
}

/**
 * Compare a follow-up session against a personal baseline session for the same participant and protocol.
 * Rejects cross-protocol comparisons cleanly.
 */
export function compareSessionsWithinSubject(
  baseline: SessionRecord,
  followup: SessionRecord
): SessionComparisonResult {
  if (baseline.protocol !== followup.protocol) {
    return {
      compatible: false,
      incompatibilityReason: `Cannot compare different protocols (${baseline.protocol} vs. ${followup.protocol}). Within-subject longitudinal analysis requires matching protocols.`,
      participantId: followup.participantId,
      protocol: followup.protocol,
      baselineSessionId: baseline.id,
      followupSessionId: followup.id,
      baselineDate: baseline.recordedAt,
      followupDate: followup.recordedAt,
      deltas: [],
      insights: []
    };
  }

  const makeDelta = (
    metric: string,
    unit: string,
    bVal: number | null,
    fVal: number | null,
    qualityNote: string
  ): ComparisonDelta => {
    if (bVal === null || fVal === null || !Number.isFinite(bVal) || !Number.isFinite(fVal)) {
      return {
        metric,
        unit,
        baselineValue: bVal,
        followupValue: fVal,
        absoluteDelta: null,
        percentDelta: null,
        qualityNote
      };
    }
    const abs = Number((fVal - bVal).toFixed(2));
    const pct = Math.abs(bVal) > 1e-4 ? Number(((abs / bVal) * 100).toFixed(2)) : null;
    return {
      metric,
      unit,
      baselineValue: Number(bVal.toFixed(2)),
      followupValue: Number(fVal.toFixed(2)),
      absoluteDelta: abs,
      percentDelta: pct,
      qualityNote
    };
  };

  const bK = baseline.processed.kneeKinematics;
  const fK = followup.processed.kneeKinematics;
  const bG = baseline.processed.gait;
  const fG = followup.processed.gait;
  const bP = baseline.processed.pressure;
  const fP = followup.processed.pressure;

  const deltas: ComparisonDelta[] = [
    makeDelta('Left Knee ROM', 'deg', bK.left.romDeg, fK.left.romDeg, `IMU estimate (${fK.left.qualityStatus})`),
    makeDelta('Right Knee ROM', 'deg', bK.right.romDeg, fK.right.romDeg, `IMU estimate (${fK.right.qualityStatus})`),
    makeDelta('Left Peak Flexion', 'deg', bK.left.peakFlexionMeanDeg, fK.left.peakFlexionMeanDeg, 'Mean cycle peak'),
    makeDelta('Right Peak Flexion', 'deg', bK.right.peakFlexionMeanDeg, fK.right.peakFlexionMeanDeg, 'Mean cycle peak'),
    makeDelta('Cadence', 'steps/min', bG.cadenceSpm, fG.cadenceSpm, fG.eventModel),
    makeDelta('Mean Stride Duration', 's', bG.meanStrideDurationS, fG.meanStrideDurationS, fG.eventModel),
    makeDelta('Left Stance Proportion', '%', bG.leftStancePct, fG.leftStancePct, fG.eventModel),
    makeDelta('Right Stance Proportion', '%', bG.rightStancePct, fG.rightStancePct, fG.eventModel),
    makeDelta(
      'Walking Speed',
      'm/s',
      bG.walkingSpeedMs,
      fG.walkingSpeedMs,
      fG.walkingSpeedValidation === 'REFERENCE_VALIDATED' ? 'Reference-distance validated' : 'Reference distance absent'
    ),
    makeDelta(
      'Bilateral Load Symmetry',
      '%',
      bP.bilateralLoadSymmetryPct,
      fP.bilateralLoadSymmetryPct,
      fP.compatibleUnitsForContribution ? 'Calibrated FSR impulse' : 'Raw signal / partial'
    )
  ];

  const insights: ResearchInsight[] = [];
  const validCycles = fG.cycles.filter((c) => c.valid).length;
  const combinedQuality =
    baseline.processed.qualityReport.overallStatus === 'COMPLETE' &&
    followup.processed.qualityReport.overallStatus === 'COMPLETE'
      ? 'COMPLETE'
      : 'REPEAT_REQUIRED';

  for (const d of deltas) {
    if (d.absoluteDelta === null || d.baselineValue === null || d.followupValue === null) continue;
    const isNotable =
      (d.unit === 'deg' && Math.abs(d.absoluteDelta) >= 3) ||
      (d.unit === 'steps/min' && Math.abs(d.absoluteDelta) >= 4) ||
      (d.unit === '%' && Math.abs(d.absoluteDelta) >= 3) ||
      (d.unit === 'm/s' && Math.abs(d.absoluteDelta) >= 0.08);
    if (!isNotable) continue;

    const dir = d.absoluteDelta > 0 ? 'increased' : 'decreased';
    const pctStr = d.percentDelta !== null ? ` (${d.percentDelta >= 0 ? '+' : ''}${d.percentDelta}%)` : '';
    insights.push({
      id: `delta-${d.metric.toLowerCase().replace(/\s+/g, '-')}`,
      category: 'longitudinal',
      severity: 'notable',
      title: `${d.metric} ${dir} by ${Math.abs(d.absoluteDelta)} ${d.unit} vs. baseline`,
      whatChanged: `Compared with personal baseline (${baseline.recordedAt.slice(0, 10)}), ${d.metric} moved from ${d.baselineValue} ${d.unit} to ${d.followupValue} ${d.unit}.`,
      supportingMetrics: [
        `Baseline (${baseline.id.slice(0, 8)}): ${d.baselineValue} ${d.unit}`,
        `Follow-up (${followup.id.slice(0, 8)}): ${d.followupValue} ${d.unit}`
      ],
      magnitudeText: `${d.absoluteDelta >= 0 ? '+' : ''}${d.absoluteDelta} ${d.unit}${pctStr}`,
      baselineContext: `Personal baseline on ${baseline.recordedAt.slice(0, 10)} (${baseline.protocol.replace(/_/g, ' ')})`,
      validCyclesAnalyzed: validCycles,
      signalQualityStatus: combinedQuality,
      limitations:
        'Measured longitudinal change only — not proof of clinical improvement or deterioration. Verify consistent sensor placement and walking conditions.'
    });
  }

  return {
    compatible: true,
    participantId: followup.participantId,
    protocol: followup.protocol,
    baselineSessionId: baseline.id,
    followupSessionId: followup.id,
    baselineDate: baseline.recordedAt,
    followupDate: followup.recordedAt,
    deltas,
    insights
  };
}
