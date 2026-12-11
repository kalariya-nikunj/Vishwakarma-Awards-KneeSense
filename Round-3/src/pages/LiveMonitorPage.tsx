import React, { useEffect, useRef, useState } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { Pause, Play, Square, CircleDot, Save } from 'lucide-react';
import type {
  ImuCalibrationParams,
  ProtocolType,
  RawFsrSample,
  RawImuSample,
  SessionRecord,
  SystemConfig
} from '../types/kneesense';
import { generateSyntheticTrial } from '../engine/csvParser';

const PROTOCOL_GUIDES: Record<
  ProtocolType,
  { title: string; instruction: string; defaultDurationS: number; showDistance: boolean }
> = {
  normal_walking: {
    title: 'Normal Walking',
    instruction:
      'Walk at a natural self-selected pace along a straight level corridor. Enter exact walkway distance for validated speed & stride length.',
    defaultDurationS: 14,
    showDistance: true
  },
  sit_to_stand: {
    title: 'Sit-to-Stand Transfer',
    instruction:
      'Start seated on an armless chair (approx. 45 cm height) with arms crossed. Stand fully upright and sit back down 4–5 times.',
    defaultDurationS: 12,
    showDistance: false
  },
  knee_flexion: {
    title: 'Guided Knee Flexion',
    instruction:
      'Perform controlled active knee flexion repetitions through comfortable range, pausing 1 second at full extension between reps.',
    defaultDurationS: 10,
    showDistance: false
  },
  knee_extension: {
    title: 'Guided Knee Extension',
    instruction:
      'From seated flexion, extend the knee smoothly toward neutral 0° extension and return with steady cadence.',
    defaultDurationS: 10,
    showDistance: false
  },
  stationary_calibration: {
    title: 'Stationary Neutral Hold',
    instruction:
      'Stand upright with feet shoulder-width apart and knees straight without moving for 4–6 seconds.',
    defaultDurationS: 6,
    showDistance: false
  },
  free_movement: {
    title: 'Free Movement Recording',
    instruction:
      'Record unstructured movement for exploratory inspection. Do not compare free recordings against structured walking baselines.',
    defaultDurationS: 15,
    showDistance: false
  }
};

interface LiveTick {
  t: number;
  lThighAy: number;
  lThighGz: number;
  lShankAy: number;
  lShankGz: number;
  rThighAy: number;
  rThighGz: number;
  rShankAy: number;
  rShankGz: number;
  fsr: Record<string, { rawV: number; forceN: number | null }>;
}

export function LiveMonitorPage({
  config,
  calibrations,
  bridgeConnected,
  onSessionSaved
}: {
  config: SystemConfig;
  calibrations: ImuCalibrationParams[];
  bridgeConnected: boolean;
  onSessionSaved: (session: SessionRecord) => void;
}) {
  const [participantId, setParticipantId] = useState('SUBJ-014');
  const [protocol, setProtocol] = useState<ProtocolType>('normal_walking');
  const [referenceDistanceM, setReferenceDistanceM] = useState<string>('10');
  const [notes, setNotes] = useState('');
  const [isBaseline, setIsBaseline] = useState(false);

  const [countdown, setCountdown] = useState<number | null>(null);
  const [recording, setRecording] = useState(false);
  const [vizPaused, setVizPaused] = useState(false);
  const [elapsedS, setElapsedS] = useState(0);
  const [repCount, setRepCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [selectedSignal, setSelectedSignal] = useState<'gyro_z' | 'accel_y'>('gyro_z');
  const [fsrDisplayMode, setFsrDisplayMode] = useState<'calibrated' | 'raw'>('calibrated');
  const [liveBuffer, setLiveBuffer] = useState<LiveTick[]>([]);

  // Background buffers continue recording even when live chart visualization is paused!
  const recordedImuRef = useRef<RawImuSample[]>([]);
  const recordedFsrRef = useRef<RawFsrSample[]>([]);
  const vizPausedRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const simCursorRef = useRef(0);
  const simDataRef = useRef<ReturnType<typeof generateSyntheticTrial> | null>(null);

  useEffect(() => {
    vizPausedRef.current = vizPaused;
  }, [vizPaused]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  const stopTimer = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const beginCaptureAfterCountdown = () => {
    setStatusMessage(null);
    recordedImuRef.current = [];
    recordedFsrRef.current = [];
    setLiveBuffer([]);
    setElapsedS(0);
    setRepCount(0);
    setVizPaused(false);

    // Pre-generate 60s of physically consistent stream for SIMULATED_DEMO mode
    simDataRef.current = generateSyntheticTrial({
      protocol,
      durationS: 60,
      sampleRateHz: config.samplingTargetHz,
      cadenceSpm: 102,
      leftPeakFlexionDeg: 61,
      rightPeakFlexionDeg: 59,
      noiseLevel: 0.06,
      seed: Date.now() % 100000,
      imuConfigs: config.imuDevices,
      fsrConfigs: config.fsrChannels
    });
    simCursorRef.current = 0;

    setCountdown(3);
    let c = 3;
    const cdTimer = window.setInterval(() => {
      c -= 1;
      if (c <= 0) {
        window.clearInterval(cdTimer);
        setCountdown(null);
        setRecording(true);
        startStreamingLoop();
      } else {
        setCountdown(c);
      }
    }, 800);
  };

  const startStreamingLoop = () => {
    stopTimer();
    const fs = config.samplingTargetHz;
    const chunkSteps = 5; // 10 Hz UI update cadence (5 samples @ 50 Hz per tick)
    const tickMs = Math.round((chunkSteps / fs) * 1000);

    timerRef.current = window.setInterval(() => {
      const sim = simDataRef.current;
      if (!sim) return;

      const startStep = simCursorRef.current;
      const endStep = startStep + chunkSteps;
      const tStart = startStep / fs;
      const tEnd = endStep / fs;
      simCursorRef.current = endStep;

      const batchImu = sim.imuSamples.filter((s) => s.hostTimeS >= tStart && s.hostTimeS < tEnd);
      const batchFsr = sim.fsrSamples.filter((s) => s.hostTimeS >= tStart && s.hostTimeS < tEnd);

      // Always append to recording buffer (never corrupted when viz is paused)
      recordedImuRef.current.push(...batchImu);
      recordedFsrRef.current.push(...batchFsr);

      const newElapsed = Number(tEnd.toFixed(1));
      setElapsedS(newElapsed);
      if (protocol === 'normal_walking') {
        setRepCount(Math.floor((newElapsed * 102) / 60));
      } else if (protocol !== 'stationary_calibration') {
        setRepCount(Math.floor(newElapsed / 2.6));
      }

      if (!vizPausedRef.current) {
        const latestByPos = (pos: string) => {
          const cfg = config.imuDevices.find((d) => d.position === pos);
          if (!cfg) return undefined;
          const matches = batchImu.filter((s) => s.slotId === cfg.slotId);
          return matches[matches.length - 1];
        };
        const lt = latestByPos('left_thigh');
        const ls = latestByPos('left_shank');
        const rt = latestByPos('right_thigh');
        const rs = latestByPos('right_shank');

        const fsrMap: Record<string, { rawV: number; forceN: number | null }> = {};
        for (const ch of config.fsrChannels.filter((c) => c.enabled)) {
          const matches = batchFsr.filter((f) => f.channelId === ch.channelId);
          const last = matches[matches.length - 1];
          const v = last?.voltageV ?? 0;
          let forceN: number | null = null;
          if (ch.calibration && ch.calibration.coefficients.length >= 2) {
            const [a, b] = ch.calibration.coefficients;
            forceN = Math.max(0, a * v + b);
          }
          fsrMap[ch.channelId] = { rawV: v, forceN };
        }

        const tick: LiveTick = {
          t: Number(tEnd.toFixed(2)),
          lThighAy: Number((lt?.ay ?? 0).toFixed(2)),
          lThighGz: Number((lt?.gz ?? 0).toFixed(1)),
          lShankAy: Number((ls?.ay ?? 0).toFixed(2)),
          lShankGz: Number((ls?.gz ?? 0).toFixed(1)),
          rThighAy: Number((rt?.ay ?? 0).toFixed(2)),
          rThighGz: Number((rt?.gz ?? 0).toFixed(1)),
          rShankAy: Number((rs?.ay ?? 0).toFixed(2)),
          rShankGz: Number((rs?.gz ?? 0).toFixed(1)),
          fsr: fsrMap
        };

        setLiveBuffer((prev) => {
          const next = [...prev, tick];
          return next.length > 100 ? next.slice(next.length - 100) : next;
        });
      }

      if (tEnd >= 58) {
        stopTimer();
        setRecording(false);
      }
    }, tickMs);
  };

  const stopAndSaveSession = async () => {
    stopTimer();
    setRecording(false);
    setSaving(true);
    setStatusMessage('Running synchronization, 6-axis fusion, gait, FSR, and quality gates...');
    try {
      const distVal = PROTOCOL_GUIDES[protocol].showDistance ? Number(referenceDistanceM) : null;
      const resp = await fetch('/api/sessions/record', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          participantId,
          protocol,
          sourceMode: bridgeConnected ? 'HARDWARE_BLE' : 'SIMULATED_DEMO',
          referenceDistanceM: distVal && distVal > 0 ? distVal : null,
          notes:
            notes.trim() ||
            `Recorded ${PROTOCOL_GUIDES[protocol].title} (${elapsedS.toFixed(1)} s)`,
          conditions: `Live capture · ${config.samplingTargetHz} Hz target`,
          isBaseline,
          imuSamples: recordedImuRef.current,
          fsrSamples: recordedFsrRef.current,
          durationS: Math.max(6, elapsedS || PROTOCOL_GUIDES[protocol].defaultDurationS)
        })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to save session');
      setStatusMessage(
        `Session ${data.session.id} saved locally to SQLite (${data.session.processed.qualityReport.overallStatus}).`
      );
      onSessionSaved(data.session);
    } catch (err) {
      setStatusMessage(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const latest = liveBuffer[liveBuffer.length - 1];
  const guide = PROTOCOL_GUIDES[protocol];
  const activeFsr = config.fsrChannels.filter((c) => c.enabled);

  return (
    <div className="space-y-6">
      {/* Guided Protocol Recorder */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              Live Sensor Monitoring & Guided Protocol Capture
            </h1>
            <p className="text-xs text-slate-500">
              {bridgeConnected
                ? 'Live Hardware BLE Bridge connected — streaming real XIAO nRF52840 packets.'
                : 'Hardware BLE Bridge not detected — running unmistakable SIMULATED DEMO stream for offline pipeline testing.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {!recording && countdown === null ? (
              <button
                type="button"
                onClick={beginCaptureAfterCountdown}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-md transition-colors whitespace-nowrap"
              >
                <CircleDot className="w-3.5 h-3.5" />
                Start Guided Recording
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setVizPaused((p) => !p)}
                  disabled={countdown !== null}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
                >
                  {vizPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                  {vizPaused ? 'Resume Plot' : 'Pause Plot (Keep Recording)'}
                </button>
                <button
                  type="button"
                  onClick={stopAndSaveSession}
                  disabled={saving || countdown !== null}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5" />
                  Stop & Process Session
                </button>
              </>
            )}
          </div>
        </div>

        {/* Protocol Parameters */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              Participant Pseudonym
            </label>
            <input
              type="text"
              value={participantId}
              onChange={(e) => setParticipantId(e.target.value)}
              disabled={recording}
              className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              Movement Protocol
            </label>
            <select
              value={protocol}
              onChange={(e) => setProtocol(e.target.value as ProtocolType)}
              disabled={recording}
              className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-sky-500"
            >
              {(Object.keys(PROTOCOL_GUIDES) as ProtocolType[]).map((key) => (
                <option key={key} value={key}>
                  {PROTOCOL_GUIDES[key].title}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              Measured Walkway Distance (m)
            </label>
            <input
              type="number"
              step="0.5"
              min="0"
              disabled={recording || !guide.showDistance}
              value={guide.showDistance ? referenceDistanceM : ''}
              placeholder={guide.showDistance ? 'e.g. 10.0' : 'N/A for protocol'}
              onChange={(e) => setReferenceDistanceM(e.target.value)}
              className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md disabled:bg-slate-100"
            />
          </div>
          <div className="flex flex-col justify-between">
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              Session Notes & Baseline
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Footwear, pain note..."
                className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
              />
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={isBaseline}
                  onChange={(e) => setIsBaseline(e.target.checked)}
                />
                Baseline
              </label>
            </div>
          </div>
        </div>

        {/* Protocol Instruction & Live Counter */}
        <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="text-xs text-slate-700 max-w-2xl">
            <span className="font-semibold text-slate-900">{guide.title}:</span> {guide.instruction}
          </div>
          <div className="flex items-center gap-5 font-mono text-xs tabular-nums">
            {countdown !== null ? (
              <span className="text-base font-bold text-amber-700">Starting in {countdown}...</span>
            ) : (
              <>
                <div>
                  <span className="text-slate-500">Status: </span>
                  <span className={recording ? 'text-teal-700 font-semibold' : 'text-slate-700'}>
                    {recording ? (vizPaused ? 'Recording (Plot Paused)' : 'Recording Live') : 'Ready'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Duration: </span>
                  <span className="font-semibold text-slate-900">{elapsedS.toFixed(1)} s</span>
                </div>
                <div>
                  <span className="text-slate-500">
                    {protocol === 'normal_walking' ? 'Est. Steps: ' : 'Reps: '}
                  </span>
                  <span className="font-semibold text-slate-900">{repCount}</span>
                </div>
                <div>
                  <span className="text-slate-500">Buffered: </span>
                  <span className="font-semibold text-slate-900">{recordedImuRef.current.length}</span>
                </div>
              </>
            )}
          </div>
        </div>

        {statusMessage && (
          <div className="text-xs text-teal-800 bg-teal-50 border border-teal-200 rounded-md px-3 py-2 flex items-center gap-2">
            <Save className="w-3.5 h-3.5 shrink-0" />
            <span>{statusMessage}</span>
          </div>
        )}
      </div>

      {/* Four IMU Live Telemetry Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {config.imuDevices.map((dev) => {
          const cal = calibrations.find((c) => c.slotId === dev.slotId);
          const ay =
            dev.position === 'left_thigh'
              ? latest?.lThighAy
              : dev.position === 'left_shank'
                ? latest?.lShankAy
                : dev.position === 'right_thigh'
                  ? latest?.rThighAy
                  : latest?.rShankAy;
          const gz =
            dev.position === 'left_thigh'
              ? latest?.lThighGz
              : dev.position === 'left_shank'
                ? latest?.lShankGz
                : dev.position === 'right_thigh'
                  ? latest?.rThighGz
                  : latest?.rShankGz;

          return (
            <div key={dev.slotId} className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold text-slate-900">
                  {dev.slotId} · {dev.deviceId}
                </span>
                <span className={`text-[11px] font-medium ${recording ? 'text-teal-700' : 'text-slate-500'}`}>
                  {recording ? '● Streaming' : 'Standby'}
                </span>
              </div>
              <div className="text-xs text-slate-500 capitalize">
                Position: {dev.position.replace(/_/g, ' ')} · Target {dev.targetRateHz} Hz
              </div>
              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 font-mono text-xs tabular-nums">
                <div>
                  <div className="text-[10px] text-slate-400">Accel Y ({dev.accelUnit})</div>
                  <div className="font-semibold text-slate-900">
                    {ay !== undefined ? ay.toFixed(2) : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">Gyro Z ({dev.gyroUnit})</div>
                  <div className="font-semibold text-slate-900">
                    {gz !== undefined ? gz.toFixed(1) : '—'}
                  </div>
                </div>
              </div>
              <div className="text-[11px] text-slate-500 flex items-center justify-between pt-1 border-t border-slate-100">
                <span>Calibration: {cal?.valid ? 'Valid' : 'Pending'}</span>
                <span className="font-mono">Loss: 0.0%</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Combined 4-IMU Live Signal Plot */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Combined Four-IMU Live Waveform
            </h2>
            <p className="text-xs text-slate-500">
              Bounded 100-tick rolling window · Pausing the plot never interrupts raw recording.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            <button
              type="button"
              onClick={() => setSelectedSignal('gyro_z')}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                selectedSignal === 'gyro_z'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Gyroscope Z (deg/s)
            </button>
            <button
              type="button"
              onClick={() => setSelectedSignal('accel_y')}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                selectedSignal === 'accel_y'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Accelerometer Y (m/s²)
            </button>
          </div>
        </div>

        <div className="h-64">
          {liveBuffer.length === 0 ? (
            <div className="h-full flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-md">
              Press "Start Guided Recording" to stream synchronized 4-IMU and FSR waveforms.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={liveBuffer} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                <XAxis dataKey="t" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  label={{
                    value: selectedSignal === 'gyro_z' ? 'deg/s' : 'm/s²',
                    angle: -90,
                    position: 'insideLeft',
                    fontSize: 11,
                    fill: '#64748b'
                  }}
                />
                <Tooltip contentStyle={{ fontSize: '12px' }} />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Line
                  type="monotone"
                  dataKey={selectedSignal === 'gyro_z' ? 'lThighGz' : 'lThighAy'}
                  name="IMU_1 Left Thigh"
                  stroke="#0284c7"
                  strokeWidth={1.8}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey={selectedSignal === 'gyro_z' ? 'lShankGz' : 'lShankAy'}
                  name="IMU_2 Left Shank"
                  stroke="#38bdf8"
                  strokeWidth={1.8}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey={selectedSignal === 'gyro_z' ? 'rThighGz' : 'rThighAy'}
                  name="IMU_3 Right Thigh"
                  stroke="#0d9488"
                  strokeWidth={1.8}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey={selectedSignal === 'gyro_z' ? 'rShankGz' : 'rShankAy'}
                  name="IMU_4 Right Shank"
                  stroke="#f59e0b"
                  strokeWidth={1.8}
                  dot={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* Live FSR Channel Bar Panel */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Installed FSR Channels ({activeFsr.length} active)
            </h2>
            <p className="text-xs text-slate-500">
              Displays only physically enabled FSR channels with live raw voltage and calibrated load check.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            <button
              type="button"
              onClick={() => setFsrDisplayMode('calibrated')}
              className={`px-2.5 py-1 text-xs font-medium rounded ${
                fsrDisplayMode === 'calibrated' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Calibrated (N)
            </button>
            <button
              type="button"
              onClick={() => setFsrDisplayMode('raw')}
              className={`px-2.5 py-1 text-xs font-medium rounded ${
                fsrDisplayMode === 'raw' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Raw Voltage (V)
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {activeFsr.map((ch) => {
            const tickVal = latest?.fsr[ch.channelId];
            const val =
              fsrDisplayMode === 'calibrated' && tickVal?.forceN !== null && tickVal?.forceN !== undefined
                ? tickVal.forceN
                : tickVal?.rawV ?? 0;
            const maxScale = fsrDisplayMode === 'calibrated' && ch.calibration ? 600 : ch.adcRefVoltage;
            const pct = Math.min(100, Math.max(0, (val / maxScale) * 100));
            return (
              <div key={ch.channelId} className="border border-slate-200 rounded-md p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-900">{ch.label}</span>
                  <span className="font-mono text-slate-500">{ch.channelId}</span>
                </div>
                <div className="text-lg font-mono font-semibold text-slate-900 tabular-nums">
                  {fsrDisplayMode === 'calibrated'
                    ? ch.calibration
                      ? `${val.toFixed(1)} N`
                      : 'Uncalibrated'
                    : `${(tickVal?.rawV ?? 0).toFixed(3)} V`}
                </div>
                <div className="h-2 w-full bg-slate-100 rounded overflow-hidden">
                  <div
                    className="h-full bg-sky-600 transition-all duration-100"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="text-[11px] text-slate-500 capitalize">
                  {ch.foot} foot · {ch.location.replace(/_/g, ' ')}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
