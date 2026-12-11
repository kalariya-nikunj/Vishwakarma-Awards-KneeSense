import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import type {
  DataSourceMode,
  FsrCalibrationPoint,
  ImuCalibrationParams,
  ImuSlotId,
  ProtocolType,
  RawFsrSample,
  RawImuSample,
  SystemConfig
} from './src/types/kneesense';
import {
  generateSyntheticTrial,
  parseKneeSenseCsv,
  serializeRawSamplesToCsv
} from './src/engine/csvParser';
import { compareSessionsWithinSubject } from './src/engine/insights';
import { computeStationaryImuCalibration } from './src/engine/kinematics';
import { processSessionData } from './src/engine/pipeline';
import { fitFsrCalibrationCurve } from './src/engine/pressure';
import { evaluateBlandAltmanAngles, runSyntheticValidationSuite } from './src/engine/validation';
import { KneeSenseDatabase } from './src/server/db';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const app = express();
app.use(express.json({ limit: '25mb' }));

const db = new KneeSenseDatabase();

// Track live BLE bridge status (populated when python_bridge/kneesense_ble_bridge.py pushes packets)
interface LiveBridgeState {
  connected: boolean;
  lastHeartbeatAt: string | null;
  mode: DataSourceMode;
  activeDevices: Record<
    string,
    {
      deviceId: string;
      slotId: ImuSlotId;
      lastSeenMs: number;
      sampleCount: number;
      rateHz: number;
      batteryPct: number | null;
    }
  >;
}

const bridgeState: LiveBridgeState = {
  connected: false,
  lastHeartbeatAt: null,
  mode: 'SIMULATED_DEMO',
  activeDevices: {}
};

// Bounded live buffer for crash-safe recording & hardware BLE streaming
let activeRecording: {
  recording: boolean;
  participantId: string;
  protocol: ProtocolType;
  sourceMode: DataSourceMode;
  referenceDistanceM: number | null;
  startedAt: string;
  imuBuffer: RawImuSample[];
  fsrBuffer: RawFsrSample[];
} = {
  recording: false,
  participantId: 'SUBJ-014',
  protocol: 'normal_walking',
  sourceMode: 'SIMULATED_DEMO',
  referenceDistanceM: 10,
  startedAt: new Date().toISOString(),
  imuBuffer: [],
  fsrBuffer: []
};

const MAX_BUFFER_SAMPLES = 120000; // ~10 minutes @ 50Hz x 4 IMUs

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/stream' });

function broadcastWs(payload: unknown) {
  const msg = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  }
}

wss.on('connection', (ws) => {
  ws.send(
    JSON.stringify({
      type: 'status',
      bridge: bridgeState,
      recording: activeRecording.recording
    })
  );
});

// ======================== REST API ROUTES ========================

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    application: 'KneeSense',
    applicationId: 'VK26-IITI-HT-0186',
    offlineReady: true,
    database: 'SQLite (local)',
    bridge: bridgeState
  });
});

app.get('/api/config', (_req, res) => {
  res.json({
    config: db.getConfig(),
    calibrations: db.getCalibrations(),
    bridge: bridgeState
  });
});

app.put('/api/config', (req, res) => {
  try {
    const config = req.body as SystemConfig;
    if (!config || !Array.isArray(config.imuDevices) || !Array.isArray(config.fsrChannels)) {
      return res.status(400).json({ error: 'Invalid SystemConfig payload.' });
    }
    db.saveConfig(config);
    return res.json({ ok: true, config: db.getConfig() });
  } catch (err) {
    return res.status(500).json({ error: String(err) });
  }
});

// IMU Calibration Wizard endpoint
app.post('/api/calibrate/imu', (req, res) => {
  try {
    const {
      slotId,
      stationarySamples,
      flexionSamples,
      simulateStationary,
      injectExcessiveMotion
    } = req.body as {
      slotId: ImuSlotId;
      stationarySamples?: RawImuSample[];
      flexionSamples?: RawImuSample[];
      simulateStationary?: boolean;
      injectExcessiveMotion?: boolean;
    };

    const config = db.getConfig();
    const slotCfg = config.imuDevices.find((d) => d.slotId === slotId);
    if (!slotCfg) {
      return res.status(404).json({ error: `Unknown IMU slot: ${slotId}` });
    }

    let samples = stationarySamples ?? [];
    if (simulateStationary || samples.length === 0) {
      const trial = generateSyntheticTrial({
        protocol: 'stationary_calibration',
        durationS: 2.0,
        sampleRateHz: 50,
        noiseLevel: injectExcessiveMotion ? 5.5 : 0.05,
        seed: Date.now() % 10000,
        imuConfigs: [slotCfg],
        fsrConfigs: []
      });
      samples = trial.imuSamples;
    }

    const result = computeStationaryImuCalibration(slotCfg, samples, flexionSamples);
    const allCals = db.getCalibrations().filter((c) => c.slotId !== slotId);
    allCals.push(result.params);
    allCals.sort((a, b) => a.slotId.localeCompare(b.slotId));
    if (result.accepted) {
      db.saveCalibrations(allCals);
    }

    return res.json({
      accepted: result.accepted,
      reason: result.reason,
      calibration: result.params,
      calibrations: db.getCalibrations()
    });
  } catch (err) {
    return res.status(500).json({ error: String(err) });
  }
});

// Calibrate all 4 IMUs simultaneously
app.post('/api/calibrate/imu/all', (req, res) => {
  try {
    const { injectExcessiveMotion } = (req.body ?? {}) as { injectExcessiveMotion?: boolean };
    const config = db.getConfig();
    const trial = generateSyntheticTrial({
      protocol: 'stationary_calibration',
      durationS: 2.0,
      sampleRateHz: 50,
      noiseLevel: injectExcessiveMotion ? 5.5 : 0.05,
      seed: Date.now() % 10000,
      imuConfigs: config.imuDevices,
      fsrConfigs: []
    });

    const results = config.imuDevices.map((slotCfg) => {
      const slotSamples = trial.imuSamples.filter((s) => s.slotId === slotCfg.slotId);
      return computeStationaryImuCalibration(slotCfg, slotSamples);
    });

    const acceptedAll = results.every((r) => r.accepted);
    if (acceptedAll) {
      db.saveCalibrations(results.map((r) => r.params));
    }

    return res.json({
      accepted: acceptedAll,
      results,
      calibrations: db.getCalibrations()
    });
  } catch (err) {
    return res.status(500).json({ error: String(err) });
  }
});

// FSR Calibration Wizard endpoint
app.post('/api/calibrate/fsr', (req, res) => {
  try {
    const { channelId, points, modelType, surfaceType, contactAreaCm2 } = req.body as {
      channelId: string;
      points: FsrCalibrationPoint[];
      modelType: 'linear' | 'quadratic';
      surfaceType: 'flexible_insole' | 'rigid_bench';
      contactAreaCm2?: number;
    };

    const config = db.getConfig();
    const ch = config.fsrChannels.find((c) => c.channelId === channelId);
    if (!ch) {
      return res.status(404).json({ error: `Unknown FSR channel: ${channelId}` });
    }

    const curve = fitFsrCalibrationCurve(
      channelId,
      points,
      modelType ?? 'linear',
      surfaceType ?? 'flexible_insole',
      contactAreaCm2
    );
    ch.calibration = curve;
    if (contactAreaCm2 && contactAreaCm2 > 0) {
      ch.contactAreaCm2 = contactAreaCm2;
    }
    db.saveConfig(config);

    return res.json({ ok: true, calibration: curve, config: db.getConfig() });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Hardware BLE Bridge ingest endpoint (for local Python bleak bridge)
app.post('/api/hardware/ingest', (req, res) => {
  try {
    const { imuPackets, fsrPackets } = req.body as {
      imuPackets?: RawImuSample[];
      fsrPackets?: RawFsrSample[];
    };
    const now = Date.now();
    bridgeState.connected = true;
    bridgeState.lastHeartbeatAt = new Date(now).toISOString();
    bridgeState.mode = 'HARDWARE_BLE';

    if (Array.isArray(imuPackets)) {
      for (const p of imuPackets) {
        const slot = p.slotId ?? 'IMU_1';
        const existing = bridgeState.activeDevices[p.deviceId];
        bridgeState.activeDevices[p.deviceId] = {
          deviceId: p.deviceId,
          slotId: slot,
          lastSeenMs: now,
          sampleCount: (existing?.sampleCount ?? 0) + 1,
          rateHz: 50,
          batteryPct: existing?.batteryPct ?? null
        };
      }
      if (activeRecording.recording && activeRecording.imuBuffer.length < MAX_BUFFER_SAMPLES) {
        activeRecording.imuBuffer.push(...imuPackets);
      }
    }

    if (Array.isArray(fsrPackets) && activeRecording.recording) {
      if (activeRecording.fsrBuffer.length < MAX_BUFFER_SAMPLES) {
        activeRecording.fsrBuffer.push(...fsrPackets);
      }
    }

    broadcastWs({
      type: 'hardware_batch',
      sourceMode: 'HARDWARE_BLE',
      imuPackets: imuPackets ?? [],
      fsrPackets: fsrPackets ?? []
    });

    return res.json({ ok: true, bufferedImu: activeRecording.imuBuffer.length });
  } catch (err) {
    return res.status(400).json({ error: String(err) });
  }
});

// Sessions CRUD
app.get('/api/sessions', (req, res) => {
  const participantId = typeof req.query.participantId === 'string' ? req.query.participantId : undefined;
  const protocol = typeof req.query.protocol === 'string' ? req.query.protocol : undefined;
  res.json({ sessions: db.listSessions({ participantId, protocol }) });
});

app.get('/api/sessions/:id', (req, res) => {
  const session = db.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  return res.json({ session });
});

app.delete('/api/sessions/:id', (req, res) => {
  const ok = db.deleteSession(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Session not found.' });
  return res.json({ ok: true });
});

app.post('/api/sessions/:id/baseline', (req, res) => {
  const updated = db.setBaseline(req.params.id);
  if (!updated) return res.status(404).json({ error: 'Session not found.' });
  return res.json({ session: updated });
});

// Import real KneeSense CSV (supports both 2-node KS_THIGH/KS_SHANK and 4-node bilateral + FSR)
app.post('/api/sessions/import', (req, res) => {
  try {
    const {
      csvText,
      participantId,
      protocol,
      referenceDistanceM,
      notes,
      conditions,
      isBaseline
    } = req.body as {
      csvText: string;
      participantId: string;
      protocol: ProtocolType;
      referenceDistanceM?: number | null;
      notes?: string;
      conditions?: string;
      isBaseline?: boolean;
    };

    if (!csvText || typeof csvText !== 'string') {
      return res.status(400).json({ error: 'csvText is required.' });
    }

    const parsed = parseKneeSenseCsv(csvText);
    if (parsed.imuSamples.length === 0) {
      return res.status(400).json({
        error: 'No valid IMU samples found in CSV.',
        warnings: parsed.warnings
      });
    }

    const config = db.getConfig();
    const calibrations = db.getCalibrations();
    const processed = processSessionData({
      rawImu: parsed.imuSamples,
      rawFsr: parsed.fsrSamples,
      protocol: protocol ?? 'normal_walking',
      config,
      calibrations,
      referenceDistanceM:
        referenceDistanceM !== undefined && referenceDistanceM !== null && Number(referenceDistanceM) > 0
          ? Number(referenceDistanceM)
          : null
    });

    const id = `KS-CSV-${Date.now().toString(36).toUpperCase()}`;
    const saved = db.saveSession({
      id,
      participantId: (participantId || 'SUBJ-IMPORT').trim(),
      protocol: protocol ?? 'normal_walking',
      recordedAt: new Date().toISOString(),
      sourceMode: 'CSV_IMPORT',
      isBaseline: Boolean(isBaseline),
      referenceDistanceM:
        referenceDistanceM !== undefined && referenceDistanceM !== null && Number(referenceDistanceM) > 0
          ? Number(referenceDistanceM)
          : null,
      notes: notes ?? `Imported CSV (${parsed.detectedDevices.join(', ')})`,
      conditions: conditions ?? 'Offline CSV import',
      configSnapshot: config,
      calibrationSnapshot: calibrations,
      processed,
      rawCsv: csvText
    });

    return res.json({ session: saved, parseSummary: {
      detectedDevices: parsed.detectedDevices,
      detectedFsrChannels: parsed.detectedFsrChannels,
      rowCount: parsed.rowCount,
      skippedRows: parsed.skippedRows,
      warnings: parsed.warnings
    } });
  } catch (err) {
    return res.status(500).json({ error: String(err) });
  }
});

// Save a live-recorded or guided protocol trial
app.post('/api/sessions/record', (req, res) => {
  try {
    const {
      participantId,
      protocol,
      sourceMode,
      referenceDistanceM,
      notes,
      conditions,
      isBaseline,
      imuSamples,
      fsrSamples,
      durationS,
      cadenceSpm,
      leftPeakFlexionDeg,
      rightPeakFlexionDeg
    } = req.body as {
      participantId: string;
      protocol: ProtocolType;
      sourceMode: DataSourceMode;
      referenceDistanceM?: number | null;
      notes?: string;
      conditions?: string;
      isBaseline?: boolean;
      imuSamples?: RawImuSample[];
      fsrSamples?: RawFsrSample[];
      durationS?: number;
      cadenceSpm?: number;
      leftPeakFlexionDeg?: number;
      rightPeakFlexionDeg?: number;
    };

    const config = db.getConfig();
    const calibrations = db.getCalibrations();

    let rawImu = imuSamples ?? [];
    let rawFsr = fsrSamples ?? [];
    let actualMode: DataSourceMode = sourceMode ?? 'SIMULATED_DEMO';

    if (rawImu.length === 0) {
      const trial = generateSyntheticTrial({
        protocol: protocol ?? 'normal_walking',
        durationS: Math.max(4, Math.min(60, durationS ?? 12)),
        sampleRateHz: config.samplingTargetHz,
        cadenceSpm: cadenceSpm ?? 100,
        leftPeakFlexionDeg: leftPeakFlexionDeg ?? 61,
        rightPeakFlexionDeg: rightPeakFlexionDeg ?? 59,
        noiseLevel: 0.06,
        seed: Date.now() % 100000,
        imuConfigs: config.imuDevices,
        fsrConfigs: config.fsrChannels
      });
      rawImu = trial.imuSamples;
      rawFsr = trial.fsrSamples;
      actualMode = 'SIMULATED_DEMO';
    }

    const refDist =
      referenceDistanceM !== undefined && referenceDistanceM !== null && Number(referenceDistanceM) > 0
        ? Number(referenceDistanceM)
        : null;

    const processed = processSessionData({
      rawImu,
      rawFsr,
      protocol: protocol ?? 'normal_walking',
      config,
      calibrations,
      referenceDistanceM: refDist
    });

    const id = `KS-${actualMode === 'HARDWARE_BLE' ? 'BLE' : 'SIM'}-${Date.now().toString(36).toUpperCase()}`;
    const saved = db.saveSession({
      id,
      participantId: (participantId || 'SUBJ-014').trim(),
      protocol: protocol ?? 'normal_walking',
      recordedAt: new Date().toISOString(),
      sourceMode: actualMode,
      isBaseline: Boolean(isBaseline),
      referenceDistanceM: refDist,
      notes: notes ?? '',
      conditions: conditions ?? 'Guided laptop protocol capture',
      configSnapshot: config,
      calibrationSnapshot: calibrations,
      processed,
      rawCsv: serializeRawSamplesToCsv(rawImu, rawFsr)
    });

    return res.json({ session: saved });
  } catch (err) {
    return res.status(500).json({ error: String(err) });
  }
});

// Non-destructive reprocessing of an archived session using current config & calibrations
app.post('/api/sessions/:id/reprocess', (req, res) => {
  try {
    const existing = db.getSession(req.params.id);
    const rawCsv = db.getRawCsv(req.params.id);
    if (!existing || !rawCsv) {
      return res.status(404).json({ error: 'Session or raw CSV archive not found.' });
    }

    const parsed = parseKneeSenseCsv(rawCsv);
    const config = db.getConfig();
    const calibrations = db.getCalibrations();

    const processed = processSessionData({
      rawImu: parsed.imuSamples,
      rawFsr: parsed.fsrSamples,
      protocol: existing.protocol,
      config,
      calibrations,
      referenceDistanceM: existing.referenceDistanceM
    });

    const updated = db.updateProcessedResult(existing.id, processed, config, calibrations);
    return res.json({ session: updated });
  } catch (err) {
    return res.status(500).json({ error: String(err) });
  }
});

// Within-subject session comparison
app.get('/api/compare', (req, res) => {
  const baselineId = String(req.query.baselineId ?? '');
  const followupId = String(req.query.followupId ?? '');
  const baseline = db.getSession(baselineId);
  const followup = db.getSession(followupId);
  if (!baseline || !followup) {
    return res.status(404).json({ error: 'Both baselineId and followupId sessions must exist.' });
  }
  const comparison = compareSessionsWithinSubject(baseline, followup);
  return res.json({ comparison, baseline, followup });
});

// Export Raw CSV, Processed CSV, or full JSON archive
app.get('/api/sessions/:id/export/:format', (req, res) => {
  const session = db.getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });

  const format = req.params.format.toLowerCase();
  if (format === 'raw-csv') {
    const rawCsv = db.getRawCsv(session.id) ?? '';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${session.id}_raw.csv"`);
    return res.send(rawCsv);
  }
  if (format === 'processed-csv') {
    const lines = [
      'time_s,left_knee_flexion_deg,right_knee_flexion_deg,left_thigh_pitch_deg,left_shank_pitch_deg,right_thigh_pitch_deg,right_shank_pitch_deg'
    ];
    for (const p of session.processed.kneeKinematics.waveform) {
      lines.push(
        [
          p.t.toFixed(4),
          p.leftFlexionDeg ?? '',
          p.rightFlexionDeg ?? '',
          p.leftThighPitchDeg ?? '',
          p.leftShankPitchDeg ?? '',
          p.rightThighPitchDeg ?? '',
          p.rightShankPitchDeg ?? ''
        ].join(',')
      );
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${session.id}_processed_kinematics.csv"`);
    return res.send(lines.join('\n'));
  }
  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${session.id}_report.json"`);
    return res.send(JSON.stringify(session, null, 2));
  }
  return res.status(400).json({ error: 'Supported formats: raw-csv, processed-csv, json' });
});

// Scientific Validation Suite & Reference Goniometer Bland-Altman API
app.get('/api/validation/run', (_req, res) => {
  const suite = runSyntheticValidationSuite();
  res.json(suite);
});

app.post('/api/validation/bland-altman', (req, res) => {
  const { pairs } = req.body as {
    pairs: Array<{ t: number; referenceDeg: number; estimatedDeg: number }>;
  };
  if (!Array.isArray(pairs) || pairs.length < 2) {
    return res.status(400).json({ error: 'Provide at least 2 paired reference/estimated angles.' });
  }
  return res.json(evaluateBlandAltmanAngles(pairs));
});

// ======================== VITE / STATIC FRONTEND ========================

async function start() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`KneeSense local research server running at http://localhost:${PORT}`);
  });
}

start();
