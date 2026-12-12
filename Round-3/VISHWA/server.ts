import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import {
  claimFirstRunPasscode,
  createClinicianSession,
  extractBearerToken,
  getAuthStatus,
  requireClinicianAuth,
  revokeClinicianSession,
} from './server/auth.ts';
import {
  RECORDINGS_DIR,
  db,
  getCalibrationState,
  getReferenceRanges,
  updateCalibrationState,
} from './server/db.ts';
import {
  getActiveRecordingStatus,
  ingestExternalFrames,
  startHardwareRecording,
  stopHardwareRecording,
} from './server/hardware.ts';
import type { RawSensorFrame } from './server/hardware.ts';
import { generateAssessmentPdfBuffer } from './server/pdf.ts';
import { generateAndPersistAIReport } from './server/ai-report.ts';
import {
  analyzeAndPersistAssessment,
  compareAssessments,
  ensureInitialBaselineAssessment,
  getAssessmentReport,
  getClinicianSessionDetail,
  listAllAssessments,
  listRecentActivities,
  markAssessmentSentToDoctor,
} from './server/processing.ts';
import {
  WALKING_PROTOCOLS,
  getProtocolById,
  isValidProtocolId,
} from './server/protocols.ts';
import type { ProtocolId } from './src/types/kneesense.ts';
import { createMarkerRouter } from './kneesense-markers/server/router.mjs';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const app = express();

// Marker analysis can contain many tracked frames, while all existing APIs
// retain their original 2 MiB JSON ceiling below.
app.use('/api/marker-analysis/results', express.json({ limit: '16mb' }));
app.use(express.json({ limit: '2mb' }));

// The imported router owns video streaming, preview lifetime, pose inference,
// manual point re-tracking, and its local-only/same-origin protections.
app.use('/api/marker-analysis', createMarkerRouter());

app.post('/api/marker-analysis/results', (req, res) => {
  const result = req.body ?? {};
  if (
    typeof result.sessionId !== 'string' ||
    !['left', 'right'].includes(result.side) ||
    !Array.isArray(result.frames) ||
    !Array.isArray(result.events)
  ) {
    res.status(400).json({ error: 'Malformed marker analysis result.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO marker_analysis_results (session_id, created_at, updated_at, side, simulated, result_json)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      updated_at = excluded.updated_at,
      side = excluded.side,
      simulated = excluded.simulated,
      result_json = excluded.result_json
  `).run(
    result.sessionId.slice(0, 120),
    now,
    now,
    result.side,
    result.simulated ? 1 : 0,
    JSON.stringify(result)
  );
  res.status(201).json({ sessionId: result.sessionId, savedAt: now });
});

type MarkerPodRow = {
  id: string;
  raw_csv_path: string | null;
  data_quality_json: string | null;
  summary_json: string | null;
  calibration_valid: number;
};

function markerPod(id: string): MarkerPodRow | null {
  const row = db.prepare(`
    SELECT id, raw_csv_path, data_quality_json, summary_json, calibration_valid
    FROM assessments WHERE id = ? AND status IN ('completed', 'insufficient_quality')
  `).get(id) as MarkerPodRow | undefined;
  return row ?? null;
}

function readMarkerPodCsv(row: MarkerPodRow): string[] | null {
  if (!row.raw_csv_path) return null;
  const csvPath = path.resolve(row.raw_csv_path);
  if (!csvPath.startsWith(RECORDINGS_DIR + path.sep) || !fs.existsSync(csvPath)) return null;
  return fs.readFileSync(csvPath, 'utf-8').trim().split(/\r?\n/);
}

// Optional wearable bridge used by the imported marker module.  It exposes
// existing, completed KneeSense captures only; it never changes assessment data.
app.get('/api/marker-analysis/pods', (_req, res) => {
  const rows = db.prepare(`
    SELECT id FROM assessments
    WHERE status IN ('completed', 'insufficient_quality')
    ORDER BY started_at DESC
  `).all() as { id: string }[];
  res.json(rows.map((row) => row.id));
});

app.get('/api/marker-analysis/pods/:id/quality.json', (req, res) => {
  const row = markerPod(req.params.id);
  if (!row) return res.sendStatus(404);
  const quality = row.data_quality_json ? JSON.parse(row.data_quality_json) : {};
  res.json({
    knee_angle_usable: Boolean(quality.overallValid && row.calibration_valid),
    sync: { aligned_start_since_first_shank_sample_s: 0 },
    source: 'kneesense_imu',
  });
});

app.get('/api/marker-analysis/pods/:id/knee_angle.csv', (req, res) => {
  const row = markerPod(req.params.id);
  const lines = row ? readMarkerPodCsv(row) : null;
  if (!row || !lines || lines.length < 2) return res.sendStatus(404);
  const startMs = Number(lines[1].split(',')[0]);
  const output = ['time_s,thigh_angle_deg,shank_angle_deg,knee_angle_deg'];
  for (const line of lines.slice(1)) {
    const values = line.split(',').map(Number);
    const thigh = (2 * Math.atan2(values[4], values[1]) * 180) / Math.PI;
    const shank = (2 * Math.atan2(values[14], values[11]) * 180) / Math.PI;
    output.push(`${((values[0] - startMs) / 1000).toFixed(4)},${thigh.toFixed(3)},${shank.toFixed(3)},${(shank - thigh).toFixed(3)}`);
  }
  res.type('text/csv').send(output.join('\n'));
});

app.get('/api/marker-analysis/pods/:id/variables.json', (req, res) => {
  const row = markerPod(req.params.id);
  if (!row) return res.sendStatus(404);
  const measurements = db.prepare(`
    SELECT measurement_key, measured_value, unit, quality_valid
    FROM assessment_measurements WHERE assessment_id = ?
  `).all(req.params.id) as { measurement_key: string; measured_value: number | null; unit: string; quality_valid: number }[];
  const aliases: Record<string, string> = {
    cadence: 'cadence_steps_min',
    stance_time: 'stance_pct',
    stride_time: 'stride_time_s',
  };
  res.json({
    session_ids: [req.params.id],
    leg: 'right',
    provenance: 'RECORDED',
    measurements: measurements.map((m) => ({
      scope: 'pass',
      name: aliases[m.measurement_key] ?? m.measurement_key,
      value: m.quality_valid ? m.measured_value : null,
      unit: m.unit,
    })),
  });
});

app.get('/api/marker-analysis/pods/:id/KS-SHANK_raw.csv', (req, res) => {
  const row = markerPod(req.params.id);
  const lines = row ? readMarkerPodCsv(row) : null;
  if (!row || !lines || lines.length < 2) return res.sendStatus(404);
  const startMs = Number(lines[1].split(',')[0]);
  const output = ['sample,timestamp_us,a,b,c,d,e,f,g,fsr_medial_heel,fsr_lateral_heel,fsr_medial_forefoot,fsr_lateral_forefoot'];
  lines.slice(1).forEach((line, index) => {
    const values = line.split(',').map(Number);
    output.push([index, Math.round((values[0] - startMs) * 1000), 0, 0, 0, 0, 0, 0, 0, values[21], values[22], values[23], values[24]].join(','));
  });
  res.type('text/csv').send(output.join('\n'));
});

// Ensure one authentic baseline assessment CSV exists on first boot for comparison demos
ensureInitialBaselineAssessment();

// ============================================================================
// PATIENT-FACING API ROUTES (Minimal, Automated Background Workflow)
// ============================================================================

app.get('/api/protocols', (_req, res) => {
  res.json({ protocols: WALKING_PROTOCOLS });
});

app.post('/api/assessments/start', (req, res) => {
  const { protocolId, participantCode } = req.body ?? {};
  if (typeof protocolId !== 'string' || !isValidProtocolId(protocolId)) {
    res.status(400).json({ error: 'Please select a valid walking pattern.' });
    return;
  }

  const protocol = getProtocolById(protocolId)!;
  const assessmentId = `ks_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const cleanCode =
    typeof participantCode === 'string' && participantCode.trim().length > 0
      ? participantCode.trim().slice(0, 24).replace(/[^a-zA-Z0-9_-]/g, '')
      : 'PT-1042';

  const { samplingRateHz, calibration } = startHardwareRecording(assessmentId, protocolId);
  const startedAt = new Date().toISOString();

  db.prepare(`
    INSERT INTO assessments (
      id, participant_code, protocol_id, status, started_at, duration_sec,
      calibration_valid, sync_offset_ms, sampling_rate_hz, imu_thigh_id, imu_shank_id
    ) VALUES (?, ?, ?, 'recording', ?, 0, ?, ?, ?, ?, ?)
  `).run(
    assessmentId,
    cleanCode,
    protocolId,
    startedAt,
    calibration.calibrated && calibration.simulateQualityIssue !== 'uncalibrated' ? 1 : 0,
    calibration.syncOffsetMs,
    samplingRateHz,
    calibration.imuThighPodId,
    calibration.imuShankPodId
  );

  res.status(201).json({
    assessmentId,
    protocolId,
    protocolTitle: protocol.title,
    targetDurationSec: protocol.targetDurationSec,
    startedAt,
  });
});

app.get('/api/assessments/:id/live-status', (req, res) => {
  const status = getActiveRecordingStatus(req.params.id);
  res.json(status);
});

app.post('/api/assessments/:id/frames', (req, res) => {
  const { frames } = req.body ?? {};
  if (!Array.isArray(frames) || frames.length === 0 || frames.length > 500) {
    res.status(400).json({ error: 'Invalid sensor frame batch.' });
    return;
  }
  const validFrames: RawSensorFrame[] = [];
  for (const f of frames) {
    if (typeof f !== 'object' || f === null || typeof f.timestampMs !== 'number') {
      res.status(400).json({ error: 'Malformed sensor frame.' });
      return;
    }
    validFrames.push(f as RawSensorFrame);
  }
  const ok = ingestExternalFrames(req.params.id, validFrames);
  if (!ok) {
    res.status(404).json({ error: 'Active recording session not found.' });
    return;
  }
  res.json({ accepted: validFrames.length });
});

app.post('/api/assessments/:id/stop', (req, res) => {
  const assessmentId = req.params.id;
  const externalWalkTimeSec =
    typeof req.body?.externalWalkTimeSec === 'number' &&
    Number.isFinite(req.body.externalWalkTimeSec) &&
    req.body.externalWalkTimeSec > 0 &&
    req.body.externalWalkTimeSec < 120
      ? req.body.externalWalkTimeSec
      : null;

  const stopped = stopHardwareRecording(assessmentId);
  if (!stopped) {
    res.status(404).json({ error: 'No active recording found for this assessment.' });
    return;
  }

  db.prepare(`
    UPDATE assessments
    SET status = 'analyzing',
        duration_sec = ?,
        external_walk_time_sec = COALESCE(?, external_walk_time_sec),
        raw_csv_path = ?,
        data_source = ?
    WHERE id = ?
  `).run(
    stopped.durationSec,
    externalWalkTimeSec,
    stopped.csvPath,
    stopped.dataSource,
    assessmentId
  );

  res.json({
    assessmentId,
    status: 'analyzing',
    durationSec: stopped.durationSec,
    sampleCount: stopped.sampleCount,
  });
});

app.post('/api/assessments/:id/analyze', (req, res) => {
  try {
    const report = analyzeAndPersistAssessment(req.params.id);
    res.json({ report });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to analyze assessment.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/assessments/:id/ai-report', async (req, res) => {
  try {
    const report = await generateAndPersistAIReport(
      req.params.id,
      req.body?.regenerate === true
    );
    res.json({ report });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to generate the AI report.';
    const status = message.includes('not found') ? 404
      : message.includes('not configured') ? 503
      : 502;
    res.status(status).json({ error: message });
  }
});

app.get('/api/assessments/recent', (req, res) => {
  const limitParam = Number(req.query.limit);
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 5;
  res.json({ activities: listRecentActivities(limit) });
});

app.get('/api/assessments/:id', (req, res) => {
  const report = getAssessmentReport(req.params.id);
  if (!report) {
    res.status(404).json({ error: 'Assessment report not found.' });
    return;
  }
  res.json({ report });
});

app.post('/api/assessments/:id/send-to-doctor', (req, res) => {
  const rawRecipient = req.body?.doctorRecipient;
  const recipient =
    typeof rawRecipient === 'string' && rawRecipient.trim().length > 0
      ? rawRecipient.trim().slice(0, 120)
      : undefined;

  const updated = markAssessmentSentToDoctor(req.params.id, recipient);
  if (!updated) {
    res.status(404).json({ error: 'Assessment report not found.' });
    return;
  }
  res.json({ report: updated });
});

app.get('/api/assessments/:id/compare', (req, res) => {
  try {
    const previousId =
      typeof req.query.previousId === 'string' && req.query.previousId.length > 0
        ? req.query.previousId
        : undefined;
    const comparison = compareAssessments(req.params.id, previousId);
    if (!comparison) {
      res.status(404).json({ error: 'No previous assessment found with the same protocol.' });
      return;
    }
    res.json({ comparison });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Comparison failed.';
    res.status(400).json({ error: message });
  }
});

app.get('/api/assessments/:id/report.pdf', async (req, res) => {
  try {
    const report = getAssessmentReport(req.params.id);
    if (!report) {
      res.status(404).json({ error: 'Assessment report not found.' });
      return;
    }
    const pdfBuffer = await generateAssessmentPdfBuffer(report);
    const safeId = report.id.replace(/[^a-zA-Z0-9_-]/g, '');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="KneeSense_Report_${safeId}.pdf"`
    );
    res.send(pdfBuffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to generate PDF report.';
    res.status(500).json({ error: message });
  }
});

// ============================================================================
// CLINICIAN / RESEARCH MODE AUTHENTICATION
// ============================================================================

app.get('/api/clinician/auth/status', (_req, res) => {
  res.json(getAuthStatus());
});

app.post('/api/clinician/auth/setup', (req, res) => {
  const { passcode } = req.body ?? {};
  if (typeof passcode !== 'string') {
    res.status(400).json({ error: 'Passcode is required.' });
    return;
  }
  const result = claimFirstRunPasscode(passcode);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  const token = createClinicianSession(passcode);
  res.status(201).json({ token });
});

app.post('/api/clinician/auth/login', (req, res) => {
  const { passcode } = req.body ?? {};
  if (typeof passcode !== 'string' || passcode.trim().length === 0) {
    res.status(400).json({ error: 'Passcode is required.' });
    return;
  }
  const token = createClinicianSession(passcode);
  if (!token) {
    res.status(401).json({ error: 'Incorrect clinician passcode.' });
    return;
  }
  res.json({ token });
});

app.post('/api/clinician/auth/logout', (req, res) => {
  const token = extractBearerToken(req);
  if (token) {
    revokeClinicianSession(token);
  }
  res.json({ ok: true });
});

// ============================================================================
// PROTECTED CLINICIAN / RESEARCH API ROUTES
// ============================================================================

app.get('/api/clinician/assessments', requireClinicianAuth, (_req, res) => {
  res.json({ assessments: listAllAssessments() });
});

app.get('/api/clinician/assessments/:id/detail', requireClinicianAuth, (req, res) => {
  const detail = getClinicianSessionDetail(req.params.id);
  if (!detail) {
    res.status(404).json({ error: 'Assessment session not found.' });
    return;
  }
  res.json({ detail });
});

app.get('/api/clinician/assessments/:id/raw.csv', requireClinicianAuth, (req, res) => {
  const row = db
    .prepare('SELECT id, raw_csv_path FROM assessments WHERE id = ?')
    .get(req.params.id) as { id: string; raw_csv_path: string | null } | undefined;

  if (!row || !row.raw_csv_path) {
    res.status(404).json({ error: 'Raw CSV file not found for this assessment.' });
    return;
  }

  const resolvedPath = path.resolve(row.raw_csv_path);
  if (
    !resolvedPath.startsWith(RECORDINGS_DIR + path.sep) ||
    !fs.existsSync(resolvedPath)
  ) {
    res.status(404).json({ error: 'Raw CSV recording is unavailable.' });
    return;
  }

  const safeId = row.id.replace(/[^a-zA-Z0-9_-]/g, '');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="KneeSense_Raw_${safeId}.csv"`
  );
  res.sendFile(resolvedPath);
});

app.get('/api/clinician/calibration', requireClinicianAuth, (_req, res) => {
  res.json({ calibration: getCalibrationState() });
});

app.post('/api/clinician/calibration', requireClinicianAuth, (req, res) => {
  const body = req.body ?? {};
  const updates: Record<string, unknown> = {};

  if (body.action === 'run_zero_calibration') {
    updates.calibrated = true;
    updates.calibratedAt = new Date().toISOString();
    updates.thighZeroOffsetDeg = Number((0.2 + Math.random() * 0.4).toFixed(2));
    updates.shankZeroOffsetDeg = Number((-0.4 + Math.random() * 0.4).toFixed(2));
    updates.syncOffsetMs = Number((1.1 + Math.random() * 1.1).toFixed(2));
    updates.simulateQualityIssue = 'none';
  }

  if (typeof body.calibrated === 'boolean') {
    updates.calibrated = body.calibrated;
  }
  if (
    body.externalWalkTimeOverrideSec === null ||
    (typeof body.externalWalkTimeOverrideSec === 'number' &&
      Number.isFinite(body.externalWalkTimeOverrideSec) &&
      body.externalWalkTimeOverrideSec > 1 &&
      body.externalWalkTimeOverrideSec < 120)
  ) {
    updates.externalWalkTimeOverrideSec = body.externalWalkTimeOverrideSec;
  }
  if (
    body.simulateQualityIssue === 'none' ||
    body.simulateQualityIssue === 'uncalibrated' ||
    body.simulateQualityIssue === 'packet_drop'
  ) {
    updates.simulateQualityIssue = body.simulateQualityIssue;
    if (body.simulateQualityIssue === 'uncalibrated') {
      updates.calibrated = false;
    } else if (body.simulateQualityIssue === 'none' && body.calibrated === undefined) {
      updates.calibrated = true;
    }
  }
  if (typeof body.imuThighPodId === 'string' && body.imuThighPodId.trim().length > 0) {
    updates.imuThighPodId = body.imuThighPodId.trim().slice(0, 40);
  }
  if (typeof body.imuShankPodId === 'string' && body.imuShankPodId.trim().length > 0) {
    updates.imuShankPodId = body.imuShankPodId.trim().slice(0, 40);
  }

  const next = updateCalibrationState(updates);
  res.json({ calibration: next });
});

app.get('/api/clinician/reference-ranges', requireClinicianAuth, (req, res) => {
  const protocolParam = req.query.protocolId;
  const protocolId =
    typeof protocolParam === 'string' && isValidProtocolId(protocolParam)
      ? (protocolParam as ProtocolId)
      : undefined;
  res.json({ referenceRanges: getReferenceRanges(protocolId) });
});

app.put('/api/clinician/reference-ranges/:id', requireClinicianAuth, (req, res) => {
  const id = req.params.id;
  const existing = db.prepare('SELECT id FROM reference_ranges WHERE id = ?').get(id) as
    | { id: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Reference range not found.' });
    return;
  }

  const {
    lowerLimit,
    upperLimit,
    populationCriteria,
    scientificSource,
    version,
    approvedForPatient,
  } = req.body ?? {};

  const parsedLower =
    lowerLimit === null || lowerLimit === '' ? null : Number(lowerLimit);
  const parsedUpper =
    upperLimit === null || upperLimit === '' ? null : Number(upperLimit);

  if (parsedLower !== null && !Number.isFinite(parsedLower)) {
    res.status(400).json({ error: 'Lower reference limit must be a valid number.' });
    return;
  }
  if (parsedUpper !== null && !Number.isFinite(parsedUpper)) {
    res.status(400).json({ error: 'Upper reference limit must be a valid number.' });
    return;
  }
  if (parsedLower !== null && parsedUpper !== null && parsedLower >= parsedUpper) {
    res.status(400).json({ error: 'Lower limit must be strictly less than upper limit.' });
    return;
  }
  if (approvedForPatient === true && (parsedLower === null || parsedUpper === null)) {
    res.status(400).json({
      error: 'Both lower and upper limits must be defined before approving for patient comparison.',
    });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE reference_ranges
    SET lower_limit = ?,
        upper_limit = ?,
        population_criteria = COALESCE(?, population_criteria),
        scientific_source = COALESCE(?, scientific_source),
        version = COALESCE(?, version),
        approved_for_patient = ?,
        updated_at = ?
    WHERE id = ?
  `).run(
    parsedLower,
    parsedUpper,
    typeof populationCriteria === 'string' ? populationCriteria.trim().slice(0, 240) : null,
    typeof scientificSource === 'string' ? scientificSource.trim().slice(0, 240) : null,
    typeof version === 'string' && version.trim() ? version.trim().slice(0, 24) : null,
    approvedForPatient ? 1 : 0,
    now,
    id
  );

  const updated = getReferenceRanges().find((r) => r.id === id);
  res.json({ referenceRange: updated });
});

// ============================================================================
// VITE DEV MIDDLEWARE / PRODUCTION STATIC ASSETS
// ============================================================================

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KneeSense server listening on http://localhost:${PORT}`);
  });
}

startServer();
