import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type {
  DataSourceMode,
  ImuCalibrationParams,
  ProcessedSessionResult,
  ProtocolType,
  SessionRecord,
  SystemConfig
} from '../types/kneesense';
import { generateSyntheticTrial, serializeRawSamplesToCsv } from '../engine/csvParser';
import {
  createDefaultCalibrations,
  createDefaultSystemConfig,
  processSessionData
} from '../engine/pipeline';

export class KneeSenseDatabase {
  private db: Database.Database;

  constructor(dbFilePath?: string) {
    const targetPath = dbFilePath ?? path.resolve(process.cwd(), 'data', 'kneesense.db');
    if (targetPath !== ':memory:') {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    }
    this.db = new Database(targetPath);
    this.db.pragma('journal_mode = WAL');
    this.initSchema();
    this.ensureDefaultsAndSeed();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS system_state (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        participant_id TEXT NOT NULL,
        protocol TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        source_mode TEXT NOT NULL,
        is_baseline INTEGER NOT NULL DEFAULT 0,
        reference_distance_m REAL,
        notes TEXT NOT NULL DEFAULT '',
        conditions TEXT NOT NULL DEFAULT '',
        config_snapshot_json TEXT NOT NULL,
        calibration_snapshot_json TEXT NOT NULL,
        processed_json TEXT NOT NULL,
        raw_csv TEXT NOT NULL,
        raw_csv_size_bytes INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_participant ON sessions(participant_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_recorded ON sessions(recorded_at DESC);
    `);
  }

  public getConfig(): SystemConfig {
    const row = this.db
      .prepare('SELECT value_json FROM system_state WHERE key = ?')
      .get('system_config') as { value_json: string } | undefined;
    if (!row) {
      const def = createDefaultSystemConfig();
      this.saveConfig(def);
      return def;
    }
    return JSON.parse(row.value_json) as SystemConfig;
  }

  public saveConfig(config: SystemConfig): void {
    this.db
      .prepare(
        `INSERT INTO system_state (key, value_json, updated_at)
         VALUES ('system_config', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(config), new Date().toISOString());
  }

  public getCalibrations(): ImuCalibrationParams[] {
    const row = this.db
      .prepare('SELECT value_json FROM system_state WHERE key = ?')
      .get('imu_calibrations') as { value_json: string } | undefined;
    if (!row) {
      const def = createDefaultCalibrations(this.getConfig());
      this.saveCalibrations(def);
      return def;
    }
    return JSON.parse(row.value_json) as ImuCalibrationParams[];
  }

  public saveCalibrations(calibrations: ImuCalibrationParams[]): void {
    this.db
      .prepare(
        `INSERT INTO system_state (key, value_json, updated_at)
         VALUES ('imu_calibrations', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(calibrations), new Date().toISOString());
  }

  public saveSession(input: {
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
    rawCsv: string;
  }): SessionRecord {
    const sizeBytes = Buffer.byteLength(input.rawCsv, 'utf8');
    if (input.isBaseline) {
      this.db
        .prepare(
          'UPDATE sessions SET is_baseline = 0 WHERE participant_id = ? AND protocol = ?'
        )
        .run(input.participantId, input.protocol);
    }

    this.db
      .prepare(
        `INSERT INTO sessions (
          id, participant_id, protocol, recorded_at, source_mode, is_baseline,
          reference_distance_m, notes, conditions, config_snapshot_json,
          calibration_snapshot_json, processed_json, raw_csv, raw_csv_size_bytes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          participant_id = excluded.participant_id,
          protocol = excluded.protocol,
          is_baseline = excluded.is_baseline,
          reference_distance_m = excluded.reference_distance_m,
          notes = excluded.notes,
          conditions = excluded.conditions,
          config_snapshot_json = excluded.config_snapshot_json,
          calibration_snapshot_json = excluded.calibration_snapshot_json,
          processed_json = excluded.processed_json`
      )
      .run(
        input.id,
        input.participantId,
        input.protocol,
        input.recordedAt,
        input.sourceMode,
        input.isBaseline ? 1 : 0,
        input.referenceDistanceM,
        input.notes,
        input.conditions,
        JSON.stringify(input.configSnapshot),
        JSON.stringify(input.calibrationSnapshot),
        JSON.stringify(input.processed),
        input.rawCsv,
        sizeBytes
      );

    return this.getSession(input.id)!;
  }

  public updateProcessedResult(
    id: string,
    processed: ProcessedSessionResult,
    configSnapshot: SystemConfig,
    calibrationSnapshot: ImuCalibrationParams[]
  ): SessionRecord | null {
    const res = this.db
      .prepare(
        `UPDATE sessions
         SET processed_json = ?, config_snapshot_json = ?, calibration_snapshot_json = ?
         WHERE id = ?`
      )
      .run(
        JSON.stringify(processed),
        JSON.stringify(configSnapshot),
        JSON.stringify(calibrationSnapshot),
        id
      );
    if (res.changes === 0) return null;
    return this.getSession(id);
  }

  public setBaseline(id: string): SessionRecord | null {
    const session = this.getSession(id);
    if (!session) return null;
    this.db
      .prepare('UPDATE sessions SET is_baseline = 0 WHERE participant_id = ? AND protocol = ?')
      .run(session.participantId, session.protocol);
    this.db.prepare('UPDATE sessions SET is_baseline = 1 WHERE id = ?').run(id);
    return this.getSession(id);
  }

  public deleteSession(id: string): boolean {
    const res = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return res.changes > 0;
  }

  public getSession(id: string): SessionRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, participant_id, protocol, recorded_at, source_mode, is_baseline,
                reference_distance_m, notes, conditions, config_snapshot_json,
                calibration_snapshot_json, processed_json, raw_csv_size_bytes
         FROM sessions WHERE id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.rowToSession(row);
  }

  public getRawCsv(id: string): string | null {
    const row = this.db
      .prepare('SELECT raw_csv FROM sessions WHERE id = ?')
      .get(id) as { raw_csv: string } | undefined;
    return row ? row.raw_csv : null;
  }

  public listSessions(filters?: {
    participantId?: string;
    protocol?: string;
  }): SessionRecord[] {
    let sql = `
      SELECT id, participant_id, protocol, recorded_at, source_mode, is_baseline,
             reference_distance_m, notes, conditions, config_snapshot_json,
             calibration_snapshot_json, processed_json, raw_csv_size_bytes
      FROM sessions WHERE 1=1
    `;
    const params: unknown[] = [];
    if (filters?.participantId && filters.participantId.trim() !== '') {
      sql += ' AND LOWER(participant_id) LIKE ?';
      params.push(`%${filters.participantId.trim().toLowerCase()}%`);
    }
    if (filters?.protocol && filters.protocol !== 'all') {
      sql += ' AND protocol = ?';
      params.push(filters.protocol);
    }
    sql += ' ORDER BY recorded_at DESC';
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToSession(r));
  }

  private rowToSession(row: Record<string, unknown>): SessionRecord {
    return {
      id: String(row.id),
      participantId: String(row.participant_id),
      protocol: String(row.protocol) as ProtocolType,
      recordedAt: String(row.recorded_at),
      sourceMode: String(row.source_mode) as DataSourceMode,
      isBaseline: Number(row.is_baseline) === 1,
      referenceDistanceM:
        row.reference_distance_m === null || row.reference_distance_m === undefined
          ? null
          : Number(row.reference_distance_m),
      notes: String(row.notes ?? ''),
      conditions: String(row.conditions ?? ''),
      configSnapshot: JSON.parse(String(row.config_snapshot_json)) as SystemConfig,
      calibrationSnapshot: JSON.parse(
        String(row.calibration_snapshot_json)
      ) as ImuCalibrationParams[],
      processed: JSON.parse(String(row.processed_json)) as ProcessedSessionResult,
      rawCsvSizeBytes: Number(row.raw_csv_size_bytes ?? 0)
    };
  }

  /**
   * Seed unmistakable SIMULATED_DEMO reference sessions on first launch so researchers can
   * immediately verify bilateral gait graphs, FSR maps, quality gates, and longitudinal comparison.
   */
  private ensureDefaultsAndSeed() {
    const countRow = this.db.prepare('SELECT COUNT(*) as c FROM sessions').get() as { c: number };
    if (countRow.c > 0) return;

    const config = this.getConfig();
    const calibrations = this.getCalibrations();

    // Seed 1: Baseline walking session (14 days ago, slightly reduced right flexion & cadence)
    const baselineTrial = generateSyntheticTrial({
      protocol: 'normal_walking',
      durationS: 14,
      sampleRateHz: 50,
      cadenceSpm: 96,
      leftPeakFlexionDeg: 61,
      rightPeakFlexionDeg: 52,
      noiseLevel: 0.06,
      seed: 101,
      imuConfigs: config.imuDevices,
      fsrConfigs: config.fsrChannels
    });
    const baselineProcessed = processSessionData({
      rawImu: baselineTrial.imuSamples,
      rawFsr: baselineTrial.fsrSamples,
      protocol: 'normal_walking',
      config,
      calibrations,
      referenceDistanceM: 12.0
    });
    this.saveSession({
      id: 'KS-DEMO-BASE-001',
      participantId: 'SUBJ-014',
      protocol: 'normal_walking',
      recordedAt: new Date(Date.now() - 14 * 86400 * 1000).toISOString(),
      sourceMode: 'SIMULATED_DEMO',
      isBaseline: true,
      referenceDistanceM: 12.0,
      notes: 'Simulated reference baseline walking trial (12 m indoor corridor, 4 IMUs + 4 calibrated FSR channels).',
      conditions: 'Indoor level walkway · athletic footwear · 50 Hz target',
      configSnapshot: config,
      calibrationSnapshot: calibrations,
      processed: baselineProcessed,
      rawCsv: serializeRawSamplesToCsv(baselineTrial.imuSamples, baselineTrial.fsrSamples)
    });

    // Seed 2: Follow-up walking session (today, higher right flexion & cadence for longitudinal delta inspection)
    const followupTrial = generateSyntheticTrial({
      protocol: 'normal_walking',
      durationS: 14,
      sampleRateHz: 50,
      cadenceSpm: 104,
      leftPeakFlexionDeg: 63,
      rightPeakFlexionDeg: 60,
      noiseLevel: 0.05,
      seed: 202,
      imuConfigs: config.imuDevices,
      fsrConfigs: config.fsrChannels
    });
    const followupProcessed = processSessionData({
      rawImu: followupTrial.imuSamples,
      rawFsr: followupTrial.fsrSamples,
      protocol: 'normal_walking',
      config,
      calibrations,
      referenceDistanceM: 12.0
    });
    this.saveSession({
      id: 'KS-DEMO-FU-002',
      participantId: 'SUBJ-014',
      protocol: 'normal_walking',
      recordedAt: new Date(Date.now() - 3600 * 1000).toISOString(),
      sourceMode: 'SIMULATED_DEMO',
      isBaseline: false,
      referenceDistanceM: 12.0,
      notes: 'Simulated follow-up walking trial on identical 12 m indoor walkway for within-subject comparison.',
      conditions: 'Indoor level walkway · athletic footwear · 50 Hz target',
      configSnapshot: config,
      calibrationSnapshot: calibrations,
      processed: followupProcessed,
      rawCsv: serializeRawSamplesToCsv(followupTrial.imuSamples, followupTrial.fsrSamples)
    });

    // Seed 3: Sit-to-Stand protocol trial
    const stsTrial = generateSyntheticTrial({
      protocol: 'sit_to_stand',
      durationS: 12,
      sampleRateHz: 50,
      leftPeakFlexionDeg: 68,
      rightPeakFlexionDeg: 65,
      noiseLevel: 0.05,
      seed: 303,
      imuConfigs: config.imuDevices,
      fsrConfigs: config.fsrChannels
    });
    const stsProcessed = processSessionData({
      rawImu: stsTrial.imuSamples,
      rawFsr: stsTrial.fsrSamples,
      protocol: 'sit_to_stand',
      config,
      calibrations,
      referenceDistanceM: null
    });
    this.saveSession({
      id: 'KS-DEMO-STS-003',
      participantId: 'SUBJ-014',
      protocol: 'sit_to_stand',
      recordedAt: new Date(Date.now() - 2 * 86400 * 1000).toISOString(),
      sourceMode: 'SIMULATED_DEMO',
      isBaseline: true,
      referenceDistanceM: null,
      notes: 'Simulated 4-repetition sit-to-stand transfer trial (standard 45 cm seat height).',
      conditions: 'Standard armless chair · arms crossed · 50 Hz target',
      configSnapshot: config,
      calibrationSnapshot: calibrations,
      processed: stsProcessed,
      rawCsv: serializeRawSamplesToCsv(stsTrial.imuSamples, stsTrial.fsrSamples)
    });
  }

  public close() {
    this.db.close();
  }
}
