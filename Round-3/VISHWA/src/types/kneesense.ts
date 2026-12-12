export type ProtocolId =
  | 'comfortable_10m_walk'
  | 'fast_10m_walk'
  | 'timed_up_and_go'
  | 'stair_ascent_descent';

export type MeasurementClassification = 'LOW' | 'NORMAL' | 'HIGH' | 'UNAVAILABLE';

export type AssessmentStatus = 'recording' | 'analyzing' | 'completed' | 'insufficient_quality';

export type OverallActivityStatus = 'NORMAL' | 'OUTSIDE_RANGE' | 'INCOMPLETE';

export interface WalkingProtocol {
  id: ProtocolId;
  title: string;
  shortTitle: string;
  shortInstruction: string;
  preparationInstruction: string;
  livePrompts: string[];
  targetDurationSec: number;
  minValidDurationSec: number;
  minValidStrides: number;
  walkwayDistanceM: number | null;
  supportedMeasurements: string[];
}

export interface ReferenceRangeRecord {
  id: string;
  measurementKey: string;
  measurementName: string;
  lowerLimit: number | null;
  upperLimit: number | null;
  unit: string;
  populationCriteria: string;
  protocolId: ProtocolId;
  scientificSource: string;
  version: string;
  approvedForPatient: boolean;
  updatedAt: string;
}

export interface AssessmentMeasurement {
  id: string;
  assessmentId: string;
  measurementKey: string;
  measurementName: string;
  category: 'kinematics' | 'spatiotemporal' | 'fsr';
  measuredValue: number | null;
  unit: string;
  lowerLimit: number | null;
  upperLimit: number | null;
  classification: MeasurementClassification;
  explanation: string;
  qualityValid: boolean;
  qualityNote: string | null;
  referenceRangeId: string | null;
  referenceSource: string | null;
  referenceVersion: string | null;
  populationCriteria: string | null;
  approvedForPatient: boolean;
}

export interface AssessmentSummary {
  calculatedCount: number;
  withinRangeCount: number;
  belowRangeCount: number;
  aboveRangeCount: number;
  unavailableCount: number;
}

export interface DataQualityReport {
  overallValid: boolean;
  calibrationValid: boolean;
  packetLossPct: number;
  syncOffsetMs: number;
  samplingRateHz: number;
  detectedStrides: number;
  durationSec: number;
  thighImuConnected: boolean;
  shankImuConnected: boolean;
  fsrChannelsActive: number;
  notes: string[];
}

export interface AIReport {
  model: string;
  generatedAt: string;
  headline: string;
  plainLanguageSummary: string;
  movementFindings: string[];
  dataQualityInterpretation: string;
  researchContext: string;
  expectedResearchOutcome: string;
  expectedFollowUp: string[];
  limitations: string[];
  oaStatus: 'NOT_DETERMINED';
  oaStatusExplanation: string;
}

export interface AssessmentReport {
  id: string;
  participantCode: string;
  protocolId: ProtocolId;
  protocolTitle: string;
  status: AssessmentStatus;
  startedAt: string;
  completedAt: string | null;
  durationSec: number;
  dataSource: 'EXTERNAL_SENSOR_STREAM' | 'SIMULATED_DEMO_DATA' | 'UNKNOWN';
  externalWalkTimeSec: number | null;
  calibrationValid: boolean;
  overallStatus: OverallActivityStatus;
  sentToDoctor: boolean;
  sentToDoctorAt: string | null;
  doctorRecipient: string | null;
  summary: AssessmentSummary;
  dataQuality: DataQualityReport;
  measurements: AssessmentMeasurement[];
  aiReport: AIReport | null;
  hasComparablePrevious: boolean;
  disclaimer: string;
}

export interface RecentActivityItem {
  id: string;
  protocolId: ProtocolId;
  protocolTitle: string;
  date: string;
  status: AssessmentStatus;
  overallStatus: OverallActivityStatus;
  withinRangeCount: number;
  belowRangeCount: number;
  aboveRangeCount: number;
  calculatedCount: number;
  unavailableCount: number;
  sentToDoctor: boolean;
  sentToDoctorAt: string | null;
  doctorRecipient: string | null;
}

export interface AssessmentComparisonItem {
  measurementKey: string;
  measurementName: string;
  unit: string;
  currentValue: number | null;
  currentClassification: MeasurementClassification;
  previousValue: number | null;
  previousClassification: MeasurementClassification;
  numericalDifference: number | null;
  comparable: boolean;
  note: string | null;
}

export interface AssessmentComparison {
  protocolId: ProtocolId;
  protocolTitle: string;
  currentAssessmentId: string;
  currentDate: string;
  currentCalibrationValid: boolean;
  currentQualityValid: boolean;
  previousAssessmentId: string;
  previousDate: string;
  previousCalibrationValid: boolean;
  previousQualityValid: boolean;
  qualityWarning: string | null;
  items: AssessmentComparisonItem[];
  notice: string;
}

export interface SignalSamplePoint {
  t: number;
  kneeAngleDeg: number;
  thighPitchDeg: number;
  shankPitchDeg: number;
  shankGyroZ: number;
  fsrMedialHeel: number;
  fsrLateralHeel: number;
  fsrMedialForefoot: number;
  fsrLateralForefoot: number;
}

export interface GaitCycleEvent {
  cycleIndex: number;
  heelStrikeSec: number;
  toeOffSec: number;
  nextHeelStrikeSec: number;
  peakFlexionDeg: number;
  lateStanceMinFlexionDeg: number;
}

export interface ClinicianSessionDetail {
  report: AssessmentReport;
  imuThighId: string;
  imuShankId: string;
  rawCsvFilename: string | null;
  totalRawSamples: number;
  waveform: SignalSamplePoint[];
  gaitEvents: GaitCycleEvent[];
}

export interface CalibrationState {
  calibrated: boolean;
  calibratedAt: string | null;
  thighZeroOffsetDeg: number;
  shankZeroOffsetDeg: number;
  fsrBaselineMv: [number, number, number, number];
  imuThighPodId: string;
  imuShankPodId: string;
  imuThighBatteryPct: number;
  imuShankBatteryPct: number;
  syncOffsetMs: number;
  samplingRateHz: number;
  externalWalkTimeOverrideSec: number | null;
  simulateQualityIssue: 'none' | 'uncalibrated' | 'packet_drop';
}
