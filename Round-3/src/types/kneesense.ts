// Core domain models and scientific definitions for KneeSense (VK26-IITI-HT-0186)

export type ImuSlotId = 'IMU_1' | 'IMU_2' | 'IMU_3' | 'IMU_4';

export type AnatomicalPosition =
  | 'left_thigh'
  | 'left_shank'
  | 'right_thigh'
  | 'right_shank'
  | 'unassigned';

export type FsrLocation =
  | 'heel'
  | 'medial_heel'
  | 'lateral_heel'
  | 'midfoot'
  | 'medial_midfoot'
  | 'lateral_midfoot'
  | 'forefoot'
  | 'first_metatarsal'
  | 'metatarsal_2_3'
  | 'metatarsal_4_5'
  | 'toe'
  | 'unassigned';

export type FootSide = 'left' | 'right';

export type QualityStatus = 'COMPLETE' | 'REPEAT_REQUIRED' | 'WITHHELD';

export type ValidationStatus =
  | 'VERIFIED_SYNTHETIC'
  | 'REFERENCE_VALIDATED'
  | 'UNVALIDATED_ESTIMATE'
  | 'EXPERIMENTAL';

export type ProtocolType =
  | 'normal_walking'
  | 'sit_to_stand'
  | 'knee_flexion'
  | 'knee_extension'
  | 'stationary_calibration'
  | 'free_movement';

export type DataSourceMode = 'HARDWARE_BLE' | 'CSV_IMPORT' | 'SIMULATED_DEMO';

export interface Quaternion {
  w: number;
  x: number;
  y: number;
  z: number;
}

export interface Vector3 {
  x: number;
  y: number;
  z: number;
}

export interface RawImuSample {
  hostTimeS: number;
  deviceId: string;
  slotId?: ImuSlotId;
  deviceTimeMs: number;
  seq?: number;
  ax: number; // m/s^2
  ay: number; // m/s^2
  az: number; // m/s^2
  gx: number; // deg/s
  gy: number; // deg/s
  gz: number; // deg/s
  accelUnit: 'm/s2' | 'g';
  gyroUnit: 'deg/s' | 'rad/s';
  quaternion?: Quaternion;
}

export interface RawFsrSample {
  hostTimeS: number;
  deviceTimeMs: number;
  channelId: string;
  rawAdc: number;
  voltageV: number;
}

export interface FsrCalibrationPoint {
  loadN: number;
  voltageV: number;
  trialIndex: number;
}

export interface FsrCalibrationCurve {
  channelId: string;
  modelType: 'linear' | 'quadratic';
  coefficients: number[]; // [a, b] for a*v + b, or [a, b, c] for a*v^2 + b*v + c
  baselineVoltageV: number;
  maxVoltageV: number;
  rSquared: number;
  adjustedRSquared: number;
  rmseN: number;
  hysteresisPct: number;
  surfaceType: 'flexible_insole' | 'rigid_bench';
  contactAreaCm2?: number; // Required before reporting kPa
  calibratedAt: string;
  points: FsrCalibrationPoint[];
}

export interface FsrChannelConfig {
  channelId: string;
  label: string;
  enabled: boolean;
  foot: FootSide;
  location: FsrLocation;
  sensorType: string;
  adcResolutionBits: number;
  adcRefVoltage: number;
  contactAreaCm2?: number;
  calibration?: FsrCalibrationCurve;
}

export interface ImuDeviceConfig {
  slotId: ImuSlotId;
  deviceId: string; // e.g., KS_L_THIGH or BLE name
  bleAddress?: string;
  position: AnatomicalPosition;
  targetRateHz: number;
  axisSign: Vector3; // Mounting orientation correction (+1 or -1)
  firmwareVersion: string;
  accelUnit: 'm/s2' | 'g';
  gyroUnit: 'deg/s' | 'rad/s';
}

export interface ImuCalibrationParams {
  slotId: ImuSlotId;
  position: AnatomicalPosition;
  gyroBiasDps: Vector3;
  gravityRef: Vector3;
  neutralQuaternion: Quaternion;
  flexionAxisLocal: Vector3; // Calibrated joint hinge axis in thigh frame
  neutralStandingOffsetDeg: number;
  stationaryStdDps: number;
  calibratedAt: string;
  valid: boolean;
  notes: string;
}

export interface SystemConfig {
  imuDevices: ImuDeviceConfig[];
  fsrChannels: FsrChannelConfig[];
  fusionAlgorithm: 'mahony_6axis' | 'madgwick_6axis';
  samplingTargetHz: number;
  bandpassLowHz: number;
  bandpassHighHz: number;
  fsrContactThresholdN: number;
  fsrHysteresisN: number;
  refractoryPeriodMs: number;
}

export interface DeviceSyncMetrics {
  slotId: ImuSlotId;
  deviceId: string;
  position: AnatomicalPosition;
  sampleCount: number;
  expectedSamples: number;
  effectiveRateHz: number;
  packetLossPct: number;
  clockOffsetMs: number;
  clockDriftPpm: number;
  duplicateTimestamps: number;
  maxGapMs: number;
  synchronized: boolean;
  connected: boolean;
  calibrationValid: boolean;
  signalHealth: 'GOOD' | 'DEGRADED' | 'FAILED';
  issues: string[];
}

export interface SyncReport {
  synchronized: boolean;
  commonStartS: number;
  commonEndS: number;
  durationS: number;
  resampledRateHz: number;
  frameCount: number;
  maxInterNodeSkewMs: number;
  devices: DeviceSyncMetrics[];
}

export interface SynchronizedFrame {
  t: number; // elapsed seconds from commonStart
  leftThigh?: { ax: number; ay: number; az: number; gx: number; gy: number; gz: number };
  leftShank?: { ax: number; ay: number; az: number; gx: number; gy: number; gz: number };
  rightThigh?: { ax: number; ay: number; az: number; gx: number; gy: number; gz: number };
  rightShank?: { ax: number; ay: number; az: number; gx: number; gy: number; gz: number };
  fsrRaw: Record<string, number>; // voltageV
  fsrForceN: Record<string, number | null>; // calibrated force in N, null if uncalibrated
}

export interface KneeAnglePoint {
  t: number;
  leftFlexionDeg: number | null;
  rightFlexionDeg: number | null;
  leftThighPitchDeg: number | null;
  leftShankPitchDeg: number | null;
  rightThighPitchDeg: number | null;
  rightShankPitchDeg: number | null;
}

export interface LegKinematicSummary {
  side: FootSide;
  available: boolean;
  qualityStatus: QualityStatus;
  validationStatus: ValidationStatus;
  sourceSensors: string[];
  neutralCalibrationDeg: number;
  currentFlexionDeg: number | null;
  minAngleDeg: number | null;
  maxAngleDeg: number | null;
  romDeg: number | null;
  meanFlexionDeg: number | null;
  peakFlexionMeanDeg: number | null;
  peakFlexionSdDeg: number | null;
  extensionRangeDeg: number | null;
  flexionTimingPct: number | null;
  cycleVariabilityCvPct: number | null;
  yawDriftDisclaimer: string;
}

export interface GaitEvent {
  timeS: number;
  side: FootSide;
  type: 'IFC' | 'IMC' | 'IFFC' | 'HO' | 'LFC';
  label: string;
  source: 'FSR_MULTI' | 'FSR_SINGLE' | 'IMU_GYRO';
  confidence: number; // 0..1
}

export interface GaitCycle {
  cycleIndex: number;
  side: FootSide;
  startTimeS: number;
  toeOffTimeS: number;
  endTimeS: number;
  durationS: number;
  stanceDurationS: number;
  swingDurationS: number;
  stancePct: number;
  swingPct: number;
  subPhases?: {
    icpS: number;
    ffcpS: number;
    ffpS: number;
    ffpopS: number;
    icpPct: number;
    ffcpPct: number;
    ffpPct: number;
    ffpopPct: number;
  };
  peakKneeFlexionDeg: number | null;
  minKneeAngleDeg: number | null;
  kneeRomDeg: number | null;
  valid: boolean;
  confidence: number;
  eventModel: 'FULL_5_EVENT' | 'REDUCED_2_EVENT';
}

export interface GaitSummary {
  eventModel: 'FULL_5_EVENT' | 'REDUCED_2_EVENT' | 'UNAVAILABLE';
  eventModelExplanation: string;
  qualityStatus: QualityStatus;
  totalSteps: number;
  leftSteps: number;
  rightSteps: number;
  cadenceSpm: number | null;
  rollingCadence: Array<{ t: number; cadenceSpm: number }>;
  meanStepDurationS: number | null;
  meanStrideDurationS: number | null;
  leftStancePct: number | null;
  rightStancePct: number | null;
  leftSwingPct: number | null;
  rightSwingPct: number | null;
  leftStanceDurationS: number | null;
  rightStanceDurationS: number | null;
  leftSwingDurationS: number | null;
  rightSwingDurationS: number | null;
  referenceDistanceM: number | null;
  walkingSpeedMs: number | null;
  walkingSpeedValidation: ValidationStatus;
  meanStepLengthM: number | null;
  meanStrideLengthM: number | null;
  stepLengthValidation: ValidationStatus;
  experimentalImuStepLengthM: number | null;
  events: GaitEvent[];
  cycles: GaitCycle[];
}

export interface FsrChannelSummary {
  channelId: string;
  label: string;
  foot: FootSide;
  location: FsrLocation;
  calibrated: boolean;
  unit: 'N' | 'V';
  pressureAvailable: boolean;
  peakForceN: number | null;
  peakPressureKpa: number | null;
  meanLoadN: number | null;
  impulseNs: number | null;
  rawPeakV: number;
  rawMeanV: number;
  rawImpulseVs: number;
  relativeContributionPct: number | null;
  contributionBasis: 'CALIBRATED_FORCE' | 'RAW_SIGNAL';
  contactDurationS: number;
  loadDurationPct: number;
  saturatedSamples: number;
  healthStatus: 'GOOD' | 'SATURATED' | 'FLATLINE' | 'UNCALIBRATED';
}

export interface PressureSummary {
  available: boolean;
  qualityStatus: QualityStatus;
  configuredChannelCount: number;
  calibratedChannelCount: number;
  compatibleUnitsForContribution: boolean;
  channels: FsrChannelSummary[];
  heelVsForefootRatio: {
    left: number | null;
    right: number | null;
    available: boolean;
    note: string;
  };
  medialVsLateralRatio: {
    left: number | null;
    right: number | null;
    available: boolean;
    note: string;
  };
  bilateralLoadSymmetryPct: number | null;
  waveforms: Array<{
    t: number;
    raw: Record<string, number>;
    filtered: Record<string, number>;
  }>;
  disclaimer: string;
}

export interface QualityGateResult {
  gateNumber: 1 | 2 | 3 | 4 | 5 | 6;
  id: string;
  name: string;
  status: QualityStatus;
  summary: string;
  details: string[];
  metricValue?: string;
}

export interface QualityReport {
  overallStatus: QualityStatus;
  passedCount: number;
  totalGates: 6;
  gates: QualityGateResult[];
  canInterpretKneeAngles: boolean;
  canInterpretGait: boolean;
  canInterpretPressure: boolean;
  guidance: string;
}

export interface ResearchInsight {
  id: string;
  category: 'bilateral' | 'longitudinal' | 'gait' | 'pressure' | 'quality';
  severity: 'info' | 'notable' | 'caution';
  title: string;
  whatChanged: string;
  supportingMetrics: string[];
  magnitudeText: string;
  baselineContext: string;
  validCyclesAnalyzed: number;
  signalQualityStatus: QualityStatus;
  limitations: string;
}

export interface ProcessedSessionResult {
  algorithmVersion: string;
  processedAt: string;
  durationS: number;
  syncReport: SyncReport;
  qualityReport: QualityReport;
  kneeKinematics: {
    left: LegKinematicSummary;
    right: LegKinematicSummary;
    waveform: KneeAnglePoint[];
    bilateralRomDiffDeg: number | null;
  };
  gait: GaitSummary;
  pressure: PressureSummary;
  insights: ResearchInsight[];
  imuPreviewWaveforms: Array<{
    t: number;
    lThighAy?: number;
    lThighGz?: number;
    lShankAy?: number;
    lShankGz?: number;
    rThighAy?: number;
    rThighGz?: number;
    rShankAy?: number;
    rShankGz?: number;
  }>;
}

export interface SessionRecord {
  id: string;
  participantId: string;
  protocol: ProtocolType;
  recordedAt: string;
  sourceMode: DataSourceMode;
  isBaseline: boolean;
  referenceDistanceM: number | null;
  notes: string;
  conditions: string;
  configSnapshot: SystemConfig;
  calibrationSnapshot: ImuCalibrationParams[];
  processed: ProcessedSessionResult;
  rawCsvSizeBytes: number;
}

export interface ComparisonDelta {
  metric: string;
  unit: string;
  baselineValue: number | null;
  followupValue: number | null;
  absoluteDelta: number | null;
  percentDelta: number | null;
  qualityNote: string;
}

export interface SessionComparisonResult {
  compatible: boolean;
  incompatibilityReason?: string;
  participantId: string;
  protocol: ProtocolType;
  baselineSessionId: string;
  followupSessionId: string;
  baselineDate: string;
  followupDate: string;
  deltas: ComparisonDelta[];
  insights: ResearchInsight[];
}

export interface MetricGlossaryEntry {
  name: string;
  definition: string;
  formula: string;
  unit: string;
  source: string;
  caution: string;
}

export const METRIC_GLOSSARY: Record<string, MetricGlossaryEntry> = {
  knee_rom: {
    name: 'Knee Range of Motion (ROM)',
    definition: 'Angular excursion between peak knee flexion and minimum knee extension during the analyzed period or gait cycle.',
    formula: 'ROM = max(theta_knee) - min(theta_knee)',
    unit: 'deg',
    source: 'Relative quaternion between Thigh IMU and Shank IMU',
    caution: 'IMU-derived kinematic estimate; requires goniometer or motion-capture reference comparison for clinical accuracy.'
  },
  cadence: {
    name: 'Cadence',
    definition: 'Rate of valid detected steps per minute across the active walking segment.',
    formula: 'Cadence = (N_valid_steps / T_minutes)',
    unit: 'steps/min',
    source: 'Validated FSR contact transitions or shank angular velocity events',
    caution: 'Refractory-period gated to suppress duplicate peak counts.'
  },
  stance_pct: {
    name: 'Stance Phase Proportion',
    definition: 'Percentage of a complete gait cycle during which the foot remains in ground contact.',
    formula: 'Stance% = ((t_LFC - t_IFC) / (t_IFC_next - t_IFC)) * 100',
    unit: '%',
    source: 'Ipsilateral FSR foot-contact events (or reduced IMU gait model)',
    caution: 'Sub-phase breakdown (ICP/FFCP/FFP/FFPOP) requires distinct calibrated heel and forefoot sensors.'
  },
  impulse: {
    name: 'Force Impulse',
    definition: 'Cumulative vertical load applied to a configured FSR channel integrated over time.',
    formula: 'I = sum_k ((F_k + F_{k+1}) / 2) * dt',
    unit: 'N·s',
    source: 'Calibrated FSR force waveform',
    caution: 'Reported in N·s only after load calibration; plantar load does not directly equal internal knee joint force.'
  },
  walking_speed: {
    name: 'Walking Speed',
    definition: 'Average forward progression speed computed from a measured walkway distance and elapsed walking duration.',
    formula: 'v = D_measured / T_walk',
    unit: 'm/s',
    source: 'Measured reference walkway distance and synchronized cycle timing',
    caution: 'Reference-validated only when physical walkway distance is entered; IMU double integration is marked experimental.'
  },
  cycle_cv: {
    name: 'Cycle-to-Cycle Variability (CV)',
    definition: 'Coefficient of variation of peak knee flexion angle across valid repeated cycles.',
    formula: 'CV% = (SD_peak / Mean_peak) * 100',
    unit: '%',
    source: 'Segmented gait/movement cycles',
    caution: 'Requires at least 3 valid cycles to provide a stable repeatability estimate.'
  },
  clock_skew: {
    name: 'Inter-Node Clock Alignment',
    definition: 'Maximum timestamp offset across active IMU nodes after linear clock offset and drift correction.',
    formula: 't_sync = t_host_0 + (t_dev - t_dev_0) * (1 + drift)',
    unit: 'ms',
    source: 'Per-node hardware millisecond timestamps and sequence numbers',
    caution: 'Relative knee angles are withheld if synchronization skew exceeds tolerance.'
  }
};
