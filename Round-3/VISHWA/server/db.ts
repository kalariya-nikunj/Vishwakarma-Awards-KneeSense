import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CalibrationState,
  ProtocolId,
  ReferenceRangeRecord,
} from '../src/types/kneesense.ts';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const RECORDINGS_DIR = path.join(DATA_DIR, 'recordings');
const DB_PATH = path.join(DATA_DIR, 'kneesense.db');

fs.mkdirSync(RECORDINGS_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS reference_ranges (
    id TEXT PRIMARY KEY,
    measurement_key TEXT NOT NULL,
    measurement_name TEXT NOT NULL,
    lower_limit REAL,
    upper_limit REAL,
    unit TEXT NOT NULL,
    population_criteria TEXT NOT NULL,
    protocol_id TEXT NOT NULL,
    scientific_source TEXT NOT NULL,
    version TEXT NOT NULL,
    approved_for_patient INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE(protocol_id, measurement_key)
  );

  CREATE TABLE IF NOT EXISTS assessments (
    id TEXT PRIMARY KEY,
    participant_code TEXT NOT NULL,
    protocol_id TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    duration_sec REAL NOT NULL DEFAULT 0,
    external_walk_time_sec REAL,
    calibration_valid INTEGER NOT NULL DEFAULT 1,
    sync_offset_ms REAL NOT NULL DEFAULT 0,
    sampling_rate_hz REAL NOT NULL DEFAULT 50,
    imu_thigh_id TEXT NOT NULL,
    imu_shank_id TEXT NOT NULL,
    raw_csv_path TEXT,
    data_quality_json TEXT,
    summary_json TEXT,
    sent_to_doctor_at TEXT,
    doctor_recipient TEXT
  );

  CREATE TABLE IF NOT EXISTS assessment_measurements (
    id TEXT PRIMARY KEY,
    assessment_id TEXT NOT NULL,
    measurement_key TEXT NOT NULL,
    measurement_name TEXT NOT NULL,
    category TEXT NOT NULL,
    measured_value REAL,
    unit TEXT NOT NULL,
    lower_limit REAL,
    upper_limit REAL,
    classification TEXT NOT NULL,
    explanation TEXT NOT NULL,
    quality_valid INTEGER NOT NULL DEFAULT 1,
    quality_note TEXT,
    reference_range_id TEXT,
    reference_source TEXT,
    reference_version TEXT,
    population_criteria TEXT,
    approved_for_patient INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (assessment_id) REFERENCES assessments(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS clinician_auth (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS calibration_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    calibrated INTEGER NOT NULL DEFAULT 1,
    calibrated_at TEXT,
    thigh_zero_offset_deg REAL NOT NULL DEFAULT 0.4,
    shank_zero_offset_deg REAL NOT NULL DEFAULT -0.3,
    fsr_baseline_json TEXT NOT NULL,
    imu_thigh_pod_id TEXT NOT NULL,
    imu_shank_pod_id TEXT NOT NULL,
    imu_thigh_battery_pct INTEGER NOT NULL DEFAULT 94,
    imu_shank_battery_pct INTEGER NOT NULL DEFAULT 91,
    sync_offset_ms REAL NOT NULL DEFAULT 1.8,
    sampling_rate_hz REAL NOT NULL DEFAULT 50,
    external_walk_time_override_sec REAL,
    simulate_quality_issue TEXT NOT NULL DEFAULT 'none'
  );

  CREATE TABLE IF NOT EXISTS marker_analysis_results (
    session_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    side TEXT NOT NULL,
    simulated INTEGER NOT NULL DEFAULT 0,
    result_json TEXT NOT NULL
  );
`);

// Safe migration for existing databases created prior to doctor-sharing columns
const assessmentColumns = db.prepare('PRAGMA table_info(assessments)').all() as {
  name: string;
}[];
const colNames = new Set(assessmentColumns.map((c) => c.name));
if (!colNames.has('sent_to_doctor_at')) {
  db.exec('ALTER TABLE assessments ADD COLUMN sent_to_doctor_at TEXT;');
}
if (!colNames.has('doctor_recipient')) {
  db.exec('ALTER TABLE assessments ADD COLUMN doctor_recipient TEXT;');
}
if (!colNames.has('ai_report_json')) {
  db.exec('ALTER TABLE assessments ADD COLUMN ai_report_json TEXT;');
}
if (!colNames.has('data_source')) {
  db.exec('ALTER TABLE assessments ADD COLUMN data_source TEXT;');
}

interface SeedReferenceRange {
  id: string;
  protocolId: ProtocolId;
  measurementKey: string;
  measurementName: string;
  lowerLimit: number | null;
  upperLimit: number | null;
  unit: string;
  populationCriteria: string;
  scientificSource: string;
  version: string;
  approvedForPatient: boolean;
}

const SEED_REFERENCE_RANGES: SeedReferenceRange[] = [
  // 1. Comfortable 10 m Walk
  {
    id: 'rr_c10_rom',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'whole_stride_knee_rom',
    measurementName: 'Whole-Stride Knee Range of Motion',
    lowerLimit: 55.0,
    upperLimit: 68.0,
    unit: 'degrees',
    populationCriteria: 'Healthy adults (20-70 yrs), level ground self-selected pace',
    scientificSource: 'Winter DA (2009), Biomechanics and Motor Control of Human Movement, 4th ed.',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_c10_lsmin',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'late_stance_min_knee_flexion',
    measurementName: 'Late-Stance Minimum Knee Flexion',
    lowerLimit: 0.0,
    upperLimit: 8.0,
    unit: 'degrees',
    populationCriteria: 'Healthy adults (20-70 yrs), terminal stance knee extension',
    scientificSource: 'Perry J & Burnfield JM (2010), Gait Analysis: Normal and Pathological Function, 2nd ed.',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_c10_speed',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'comfortable_10m_walking_speed',
    measurementName: 'Comfortable 10 m Walking Speed',
    lowerLimit: 1.1,
    upperLimit: 1.45,
    unit: 'm/s',
    populationCriteria: 'Community-dwelling adults (20-79 yrs), comfortable 10 m walk test',
    scientificSource: 'Bohannon RW & Williams Andrews A (2011), Physiotherapy 97(3):182-189',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_c10_stride',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'stride_time',
    measurementName: 'Stride Time',
    lowerLimit: 0.95,
    upperLimit: 1.2,
    unit: 's',
    populationCriteria: 'Healthy adults, comfortable overground walking',
    scientificSource: 'Hollman JH et al. (2011), Gait & Posture 34(1):111-118',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_c10_stance',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'stance_time',
    measurementName: 'Stance Time',
    lowerLimit: 0.58,
    upperLimit: 0.74,
    unit: 's',
    populationCriteria: 'Healthy adults, level gait stance phase (60-62% gait cycle)',
    scientificSource: 'Perry J & Burnfield JM (2010), Gait Analysis: Normal and Pathological Function, 2nd ed.',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_c10_swing',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'swing_time',
    measurementName: 'Swing Time',
    lowerLimit: 0.36,
    upperLimit: 0.46,
    unit: 's',
    populationCriteria: 'Healthy adults, level gait swing phase (38-40% gait cycle)',
    scientificSource: 'Perry J & Burnfield JM (2010), Gait Analysis: Normal and Pathological Function, 2nd ed.',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_c10_cadence',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'cadence',
    measurementName: 'Cadence',
    lowerLimit: 100.0,
    upperLimit: 125.0,
    unit: 'steps/min',
    populationCriteria: 'Healthy adults (20-79 yrs), self-selected walking speed',
    scientificSource: 'Oberg T, Karsznia A & Oberg K (1993), J Rehabil Res Dev 30(2):210-223',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_c10_fsr_mh',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'fsr_medial_heel_load',
    measurementName: 'Medial Heel Load Share',
    lowerLimit: 24.0,
    upperLimit: 38.0,
    unit: '%',
    populationCriteria: 'Healthy adults, shod level walking plantar regional distribution',
    scientificSource: 'Putti AB et al. (2007), Gait & Posture 25(3):401-405',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_c10_fsr_lh',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'fsr_lateral_heel_load',
    measurementName: 'Lateral Heel Load Share',
    lowerLimit: 18.0,
    upperLimit: 32.0,
    unit: '%',
    populationCriteria: 'Healthy adults, shod level walking plantar regional distribution',
    scientificSource: 'Putti AB et al. (2007), Gait & Posture 25(3):401-405',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_c10_fsr_mf',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'fsr_medial_forefoot_load',
    measurementName: 'Medial Forefoot Load Share',
    lowerLimit: 20.0,
    upperLimit: 35.0,
    unit: '%',
    populationCriteria: 'Healthy adults, shod level walking plantar regional distribution',
    scientificSource: 'Putti AB et al. (2007), Gait & Posture 25(3):401-405',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_c10_fsr_lf',
    protocolId: 'comfortable_10m_walk',
    measurementKey: 'fsr_lateral_forefoot_load',
    measurementName: 'Lateral Forefoot Load Share',
    lowerLimit: 10.0,
    upperLimit: 24.0,
    unit: '%',
    populationCriteria: 'Healthy adults, shod level walking plantar regional distribution',
    scientificSource: 'Putti AB et al. (2007), Gait & Posture 25(3):401-405',
    version: '1.0',
    approvedForPatient: true,
  },

  // 2. Fast-Paced 10 m Walk
  {
    id: 'rr_f10_rom',
    protocolId: 'fast_10m_walk',
    measurementKey: 'whole_stride_knee_rom',
    measurementName: 'Whole-Stride Knee Range of Motion',
    lowerLimit: 60.0,
    upperLimit: 74.0,
    unit: 'degrees',
    populationCriteria: 'Healthy adults (20-70 yrs), fast level walking',
    scientificSource: 'Oberg T, Karsznia A & Oberg K (1994), J Rehabil Res Dev 31(3):199-213',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_f10_lsmin',
    protocolId: 'fast_10m_walk',
    measurementKey: 'late_stance_min_knee_flexion',
    measurementName: 'Late-Stance Minimum Knee Flexion',
    lowerLimit: 0.0,
    upperLimit: 9.0,
    unit: 'degrees',
    populationCriteria: 'Healthy adults, brisk overground gait',
    scientificSource: 'Perry J & Burnfield JM (2010), Gait Analysis: Normal and Pathological Function, 2nd ed.',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_f10_speed',
    protocolId: 'fast_10m_walk',
    measurementKey: 'fast_10m_walking_speed',
    measurementName: 'Fast 10 m Walking Speed',
    lowerLimit: 1.55,
    upperLimit: 2.15,
    unit: 'm/s',
    populationCriteria: 'Healthy adults (20-79 yrs), maximum safe walking speed',
    scientificSource: 'Bohannon RW (1997), Age and Ageing 26(1):15-19',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_f10_stride',
    protocolId: 'fast_10m_walk',
    measurementKey: 'stride_time',
    measurementName: 'Stride Time',
    lowerLimit: 0.8,
    upperLimit: 1.02,
    unit: 's',
    populationCriteria: 'Healthy adults, fast walking cadence',
    scientificSource: 'Oberg T, Karsznia A & Oberg K (1993), J Rehabil Res Dev 30(2):210-223',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_f10_stance',
    protocolId: 'fast_10m_walk',
    measurementKey: 'stance_time',
    measurementName: 'Stance Time',
    lowerLimit: 0.47,
    upperLimit: 0.62,
    unit: 's',
    populationCriteria: 'Healthy adults, fast walking stance phase',
    scientificSource: 'Oberg T, Karsznia A & Oberg K (1993), J Rehabil Res Dev 30(2):210-223',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_f10_swing',
    protocolId: 'fast_10m_walk',
    measurementKey: 'swing_time',
    measurementName: 'Swing Time',
    lowerLimit: 0.32,
    upperLimit: 0.42,
    unit: 's',
    populationCriteria: 'Healthy adults, fast walking swing phase',
    scientificSource: 'Oberg T, Karsznia A & Oberg K (1993), J Rehabil Res Dev 30(2):210-223',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_f10_cadence',
    protocolId: 'fast_10m_walk',
    measurementKey: 'cadence',
    measurementName: 'Cadence',
    lowerLimit: 120.0,
    upperLimit: 148.0,
    unit: 'steps/min',
    populationCriteria: 'Healthy adults, fast walking speed',
    scientificSource: 'Oberg T, Karsznia A & Oberg K (1993), J Rehabil Res Dev 30(2):210-223',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_f10_fsr_mh',
    protocolId: 'fast_10m_walk',
    measurementKey: 'fsr_medial_heel_load',
    measurementName: 'Medial Heel Load Share',
    lowerLimit: 22.0,
    upperLimit: 36.0,
    unit: '%',
    populationCriteria: 'Healthy adults, brisk level walking plantar load',
    scientificSource: 'Burnfield JM et al. (2004), Clin Biomech 19(1):78-84',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_f10_fsr_lh',
    protocolId: 'fast_10m_walk',
    measurementKey: 'fsr_lateral_heel_load',
    measurementName: 'Lateral Heel Load Share',
    lowerLimit: 16.0,
    upperLimit: 30.0,
    unit: '%',
    populationCriteria: 'Healthy adults, brisk level walking plantar load',
    scientificSource: 'Burnfield JM et al. (2004), Clin Biomech 19(1):78-84',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_f10_fsr_mf',
    protocolId: 'fast_10m_walk',
    measurementKey: 'fsr_medial_forefoot_load',
    measurementName: 'Medial Forefoot Load Share',
    lowerLimit: 24.0,
    upperLimit: 40.0,
    unit: '%',
    populationCriteria: 'Healthy adults, brisk level walking plantar load',
    scientificSource: 'Burnfield JM et al. (2004), Clin Biomech 19(1):78-84',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_f10_fsr_lf',
    protocolId: 'fast_10m_walk',
    measurementKey: 'fsr_lateral_forefoot_load',
    measurementName: 'Lateral Forefoot Load Share',
    lowerLimit: null,
    upperLimit: null,
    unit: '%',
    populationCriteria: 'Pending protocol-specific validation for brisk pace lateral forefoot load',
    scientificSource: 'Not yet established for fast-paced clinical protocol',
    version: '0.1',
    approvedForPatient: false,
  },

  // 3. Timed Up & Go (TUG)
  {
    id: 'rr_tug_rom',
    protocolId: 'timed_up_and_go',
    measurementKey: 'whole_stride_knee_rom',
    measurementName: 'Whole-Stride Knee Range of Motion',
    lowerLimit: 52.0,
    upperLimit: 70.0,
    unit: 'degrees',
    populationCriteria: 'Community-dwelling adults, instrumented TUG straight walking phase',
    scientificSource: 'Salarian A et al. (2010), IEEE Trans Neural Syst Rehabil Eng 18(3):303-312',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_tug_stride',
    protocolId: 'timed_up_and_go',
    measurementKey: 'stride_time',
    measurementName: 'Stride Time',
    lowerLimit: 0.95,
    upperLimit: 1.25,
    unit: 's',
    populationCriteria: 'Community-dwelling adults, instrumented TUG walking segments',
    scientificSource: 'Salarian A et al. (2010), IEEE Trans Neural Syst Rehabil Eng 18(3):303-312',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_tug_stance',
    protocolId: 'timed_up_and_go',
    measurementKey: 'stance_time',
    measurementName: 'Stance Time',
    lowerLimit: 0.58,
    upperLimit: 0.78,
    unit: 's',
    populationCriteria: 'Community-dwelling adults, instrumented TUG walking segments',
    scientificSource: 'Salarian A et al. (2010), IEEE Trans Neural Syst Rehabil Eng 18(3):303-312',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_tug_swing',
    protocolId: 'timed_up_and_go',
    measurementKey: 'swing_time',
    measurementName: 'Swing Time',
    lowerLimit: 0.35,
    upperLimit: 0.48,
    unit: 's',
    populationCriteria: 'Community-dwelling adults, instrumented TUG walking segments',
    scientificSource: 'Salarian A et al. (2010), IEEE Trans Neural Syst Rehabil Eng 18(3):303-312',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_tug_cadence',
    protocolId: 'timed_up_and_go',
    measurementKey: 'cadence',
    measurementName: 'Cadence',
    lowerLimit: 95.0,
    upperLimit: 122.0,
    unit: 'steps/min',
    populationCriteria: 'Community-dwelling adults, instrumented TUG walking segments',
    scientificSource: 'Salarian A et al. (2010), IEEE Trans Neural Syst Rehabil Eng 18(3):303-312',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_tug_fsr_mh',
    protocolId: 'timed_up_and_go',
    measurementKey: 'fsr_medial_heel_load',
    measurementName: 'Medial Heel Load Share',
    lowerLimit: 22.0,
    upperLimit: 38.0,
    unit: '%',
    populationCriteria: 'Adults, TUG level walking strides',
    scientificSource: 'Putti AB et al. (2007), Gait & Posture 25(3):401-405',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_tug_fsr_lh',
    protocolId: 'timed_up_and_go',
    measurementKey: 'fsr_lateral_heel_load',
    measurementName: 'Lateral Heel Load Share',
    lowerLimit: 18.0,
    upperLimit: 32.0,
    unit: '%',
    populationCriteria: 'Adults, TUG level walking strides',
    scientificSource: 'Putti AB et al. (2007), Gait & Posture 25(3):401-405',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_tug_fsr_mf',
    protocolId: 'timed_up_and_go',
    measurementKey: 'fsr_medial_forefoot_load',
    measurementName: 'Medial Forefoot Load Share',
    lowerLimit: 20.0,
    upperLimit: 36.0,
    unit: '%',
    populationCriteria: 'Adults, TUG level walking strides',
    scientificSource: 'Putti AB et al. (2007), Gait & Posture 25(3):401-405',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_tug_fsr_lf',
    protocolId: 'timed_up_and_go',
    measurementKey: 'fsr_lateral_forefoot_load',
    measurementName: 'Lateral Forefoot Load Share',
    lowerLimit: null,
    upperLimit: null,
    unit: '%',
    populationCriteria: 'Pending turn-phase validation for TUG lateral forefoot loading',
    scientificSource: 'Not yet established for TUG protocol',
    version: '0.1',
    approvedForPatient: false,
  },

  // 4. Stair Ascent & Descent
  {
    id: 'rr_str_rom',
    protocolId: 'stair_ascent_descent',
    measurementKey: 'whole_stride_knee_rom',
    measurementName: 'Whole-Stride Knee Range of Motion',
    lowerLimit: 78.0,
    upperLimit: 96.0,
    unit: 'degrees',
    populationCriteria: 'Healthy adults, standard 18 cm clinical stair riser',
    scientificSource: 'Protopapadaki A et al. (2007), Clinical Biomechanics 22(2):203-210',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_str_stride',
    protocolId: 'stair_ascent_descent',
    measurementKey: 'stride_time',
    measurementName: 'Stride Time',
    lowerLimit: 1.1,
    upperLimit: 1.48,
    unit: 's',
    populationCriteria: 'Healthy adults, controlled stair ambulation',
    scientificSource: 'Riener R, Rabuffetti M & Frigo C (2002), Gait & Posture 15(1):32-44',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_str_stance',
    protocolId: 'stair_ascent_descent',
    measurementKey: 'stance_time',
    measurementName: 'Stance Time',
    lowerLimit: 0.68,
    upperLimit: 0.96,
    unit: 's',
    populationCriteria: 'Healthy adults, controlled stair stance duration',
    scientificSource: 'Riener R, Rabuffetti M & Frigo C (2002), Gait & Posture 15(1):32-44',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_str_swing',
    protocolId: 'stair_ascent_descent',
    measurementKey: 'swing_time',
    measurementName: 'Swing Time',
    lowerLimit: 0.4,
    upperLimit: 0.56,
    unit: 's',
    populationCriteria: 'Healthy adults, controlled stair swing duration',
    scientificSource: 'Riener R, Rabuffetti M & Frigo C (2002), Gait & Posture 15(1):32-44',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_str_cadence',
    protocolId: 'stair_ascent_descent',
    measurementKey: 'cadence',
    measurementName: 'Cadence',
    lowerLimit: 80.0,
    upperLimit: 108.0,
    unit: 'steps/min',
    populationCriteria: 'Healthy adults, standard stair cadence',
    scientificSource: 'Riener R, Rabuffetti M & Frigo C (2002), Gait & Posture 15(1):32-44',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_str_fsr_mh',
    protocolId: 'stair_ascent_descent',
    measurementKey: 'fsr_medial_heel_load',
    measurementName: 'Medial Heel Load Share',
    lowerLimit: null,
    upperLimit: null,
    unit: '%',
    populationCriteria: 'Stair heel contact varies by step tread depth',
    scientificSource: 'Not yet established for stair protocol',
    version: '0.1',
    approvedForPatient: false,
  },
  {
    id: 'rr_str_fsr_lh',
    protocolId: 'stair_ascent_descent',
    measurementKey: 'fsr_lateral_heel_load',
    measurementName: 'Lateral Heel Load Share',
    lowerLimit: null,
    upperLimit: null,
    unit: '%',
    populationCriteria: 'Stair heel contact varies by step tread depth',
    scientificSource: 'Not yet established for stair protocol',
    version: '0.1',
    approvedForPatient: false,
  },
  {
    id: 'rr_str_fsr_mf',
    protocolId: 'stair_ascent_descent',
    measurementKey: 'fsr_medial_forefoot_load',
    measurementName: 'Medial Forefoot Load Share',
    lowerLimit: 30.0,
    upperLimit: 48.0,
    unit: '%',
    populationCriteria: 'Healthy adults, forefoot-dominant stair loading',
    scientificSource: 'Riener R, Rabuffetti M & Frigo C (2002), Gait & Posture 15(1):32-44',
    version: '1.0',
    approvedForPatient: true,
  },
  {
    id: 'rr_str_fsr_lf',
    protocolId: 'stair_ascent_descent',
    measurementKey: 'fsr_lateral_forefoot_load',
    measurementName: 'Lateral Forefoot Load Share',
    lowerLimit: 18.0,
    upperLimit: 34.0,
    unit: '%',
    populationCriteria: 'Healthy adults, forefoot-dominant stair loading',
    scientificSource: 'Riener R, Rabuffetti M & Frigo C (2002), Gait & Posture 15(1):32-44',
    version: '1.0',
    approvedForPatient: true,
  },
];

function seedDatabase(): void {
  const existingRanges = db.prepare('SELECT COUNT(*) as count FROM reference_ranges').get() as {
    count: number;
  };
  if (existingRanges.count === 0) {
    const now = new Date().toISOString();
    const insertRange = db.prepare(`
      INSERT INTO reference_ranges (
        id, measurement_key, measurement_name, lower_limit, upper_limit,
        unit, population_criteria, protocol_id, scientific_source, version,
        approved_for_patient, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of SEED_REFERENCE_RANGES) {
      insertRange.run(
        r.id,
        r.measurementKey,
        r.measurementName,
        r.lowerLimit,
        r.upperLimit,
        r.unit,
        r.populationCriteria,
        r.protocolId,
        r.scientificSource,
        r.version,
        r.approvedForPatient ? 1 : 0,
        now
      );
    }
  }

  const existingCal = db.prepare('SELECT COUNT(*) as count FROM calibration_state').get() as {
    count: number;
  };
  if (existingCal.count === 0) {
    db.prepare(`
      INSERT INTO calibration_state (
        id, calibrated, calibrated_at, thigh_zero_offset_deg, shank_zero_offset_deg,
        fsr_baseline_json, imu_thigh_pod_id, imu_shank_pod_id, imu_thigh_battery_pct,
        imu_shank_battery_pct, sync_offset_ms, sampling_rate_hz,
        external_walk_time_override_sec, simulate_quality_issue
      ) VALUES (1, 1, ?, 0.4, -0.3, ?, 'KS-IMU-THIGH-01', 'KS-IMU-SHANK-02', 94, 91, 1.8, 50, NULL, 'none')
    `).run(new Date().toISOString(), JSON.stringify([14, 12, 15, 11]));
  }
}

seedDatabase();

export function getReferenceRanges(protocolId?: ProtocolId): ReferenceRangeRecord[] {
  const rows = protocolId
    ? (db
        .prepare('SELECT * FROM reference_ranges WHERE protocol_id = ? ORDER BY measurement_name ASC')
        .all(protocolId) as Record<string, unknown>[])
    : (db
        .prepare('SELECT * FROM reference_ranges ORDER BY protocol_id ASC, measurement_name ASC')
        .all() as Record<string, unknown>[]);

  return rows.map((row) => ({
    id: String(row.id),
    measurementKey: String(row.measurement_key),
    measurementName: String(row.measurement_name),
    lowerLimit: row.lower_limit === null ? null : Number(row.lower_limit),
    upperLimit: row.upper_limit === null ? null : Number(row.upper_limit),
    unit: String(row.unit),
    populationCriteria: String(row.population_criteria),
    protocolId: String(row.protocol_id) as ProtocolId,
    scientificSource: String(row.scientific_source),
    version: String(row.version),
    approvedForPatient: Number(row.approved_for_patient) === 1,
    updatedAt: String(row.updated_at),
  }));
}

export function getCalibrationState(): CalibrationState {
  const row = db.prepare('SELECT * FROM calibration_state WHERE id = 1').get() as Record<
    string,
    unknown
  >;
  const baseline = JSON.parse(String(row.fsr_baseline_json)) as [number, number, number, number];
  return {
    calibrated: Number(row.calibrated) === 1,
    calibratedAt: row.calibrated_at ? String(row.calibrated_at) : null,
    thighZeroOffsetDeg: Number(row.thigh_zero_offset_deg),
    shankZeroOffsetDeg: Number(row.shank_zero_offset_deg),
    fsrBaselineMv: baseline,
    imuThighPodId: String(row.imu_thigh_pod_id),
    imuShankPodId: String(row.imu_shank_pod_id),
    imuThighBatteryPct: Number(row.imu_thigh_battery_pct),
    imuShankBatteryPct: Number(row.imu_shank_battery_pct),
    syncOffsetMs: Number(row.sync_offset_ms),
    samplingRateHz: Number(row.sampling_rate_hz),
    externalWalkTimeOverrideSec:
      row.external_walk_time_override_sec === null
        ? null
        : Number(row.external_walk_time_override_sec),
    simulateQualityIssue: String(row.simulate_quality_issue) as
      | 'none'
      | 'uncalibrated'
      | 'packet_drop',
  };
}

export function updateCalibrationState(partial: Partial<CalibrationState>): CalibrationState {
  const current = getCalibrationState();
  const next: CalibrationState = {
    ...current,
    ...partial,
  };
  db.prepare(`
    UPDATE calibration_state
    SET calibrated = ?,
        calibrated_at = ?,
        thigh_zero_offset_deg = ?,
        shank_zero_offset_deg = ?,
        fsr_baseline_json = ?,
        imu_thigh_pod_id = ?,
        imu_shank_pod_id = ?,
        sync_offset_ms = ?,
        sampling_rate_hz = ?,
        external_walk_time_override_sec = ?,
        simulate_quality_issue = ?
    WHERE id = 1
  `).run(
    next.calibrated ? 1 : 0,
    next.calibratedAt,
    next.thighZeroOffsetDeg,
    next.shankZeroOffsetDeg,
    JSON.stringify(next.fsrBaselineMv),
    next.imuThighPodId,
    next.imuShankPodId,
    next.syncOffsetMs,
    next.samplingRateHz,
    next.externalWalkTimeOverrideSec,
    next.simulateQualityIssue
  );
  return getCalibrationState();
}
