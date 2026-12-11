import React, { useMemo, useState } from 'react';
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { CheckCircle2, FlaskConical, Plus, Save, ShieldAlert, Sliders } from 'lucide-react';
import type {
  AnatomicalPosition,
  FootSide,
  FsrCalibrationPoint,
  FsrLocation,
  ImuCalibrationParams,
  ImuSlotId,
  SystemConfig
} from '../types/kneesense';
import type { FullValidationSuiteResult } from '../engine/validation';

const POSITIONS: AnatomicalPosition[] = [
  'left_thigh',
  'left_shank',
  'right_thigh',
  'right_shank',
  'unassigned'
];

const FSR_LOCATIONS: FsrLocation[] = [
  'heel',
  'medial_heel',
  'lateral_heel',
  'midfoot',
  'medial_midfoot',
  'lateral_midfoot',
  'forefoot',
  'first_metatarsal',
  'metatarsal_2_3',
  'metatarsal_4_5',
  'toe',
  'unassigned'
];

export function DeviceSetupPage({
  config,
  calibrations,
  bridgeConnected,
  onConfigUpdated
}: {
  config: SystemConfig;
  calibrations: ImuCalibrationParams[];
  bridgeConnected: boolean;
  onConfigUpdated: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<SystemConfig>(() => structuredClone(config));
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);

  // IMU Calibration Wizard state
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [calibrating, setCalibrating] = useState(false);
  const [calFeedback, setCalFeedback] = useState<string | null>(null);

  // FSR Calibration Wizard state
  const [fsrTargetId, setFsrTargetId] = useState<string>(config.fsrChannels[0]?.channelId ?? 'FSR_1');
  const [fsrModelType, setFsrModelType] = useState<'linear' | 'quadratic'>('quadratic');
  const [fsrSurface, setFsrSurface] = useState<'flexible_insole' | 'rigid_bench'>('flexible_insole');
  const [fsrAreaCm2, setFsrAreaCm2] = useState<string>('2.01');
  const [fsrPointsText, setFsrPointsText] = useState<string>(
    '0, 0.128, 1\n0, 0.131, 2\n20, 0.343, 1\n20, 0.352, 2\n40, 0.549, 1\n40, 0.535, 2\n60, 0.713, 1\n60, 0.708, 2\n80, 0.858, 1\n80, 0.865, 2\n100, 1.009, 1\n100, 1.018, 2'
  );
  const [fsrFitMsg, setFsrFitMsg] = useState<string | null>(null);

  // Scientific Validation Suite state
  const [valSuite, setValSuite] = useState<FullValidationSuiteResult | null>(null);
  const [runningVal, setRunningVal] = useState(false);

  // Detect duplicate IMU anatomical positions
  const duplicatePositions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of draft.imuDevices) {
      if (d.position !== 'unassigned') {
        counts.set(d.position, (counts.get(d.position) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .filter(([, c]) => c > 1)
      .map(([pos]) => pos);
  }, [draft.imuDevices]);

  const saveConfig = async () => {
    setSaving(true);
    setSaveNote(null);
    try {
      const resp = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft)
      });
      if (!resp.ok) throw new Error('Failed to save hardware configuration.');
      setSaveNote('Hardware & filter configuration saved to local SQLite.');
      await onConfigUpdated();
    } catch (err) {
      setSaveNote(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const runImuCalibration = async (injectMotion = false) => {
    setCalibrating(true);
    setCalFeedback(null);
    try {
      const resp = await fetch('/api/calibrate/imu/all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ injectExcessiveMotion: injectMotion })
      });
      const data = await resp.json();
      if (data.accepted) {
        setCalFeedback(
          'All 4 IMUs passed stationary gyro-bias, gravity alignment, and neutral standing checks. Calibration saved.'
        );
        setWizardStep(3);
        await onConfigUpdated();
      } else {
        const firstErr = data.results?.find((r: { accepted: boolean; reason: string }) => !r.accepted)?.reason;
        setCalFeedback(firstErr || 'Calibration rejected due to excessive sensor motion.');
      }
    } finally {
      setCalibrating(false);
    }
  };

  const runFsrCalibration = async () => {
    setFsrFitMsg(null);
    try {
      const points: FsrCalibrationPoint[] = fsrPointsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [loadStr, vStr, trialStr] = line.split(',').map((s) => s.trim());
          return {
            loadN: Number(loadStr),
            voltageV: Number(vStr),
            trialIndex: Number(trialStr) || 1
          };
        })
        .filter((p) => Number.isFinite(p.loadN) && Number.isFinite(p.voltageV));

      const resp = await fetch('/api/calibrate/fsr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: fsrTargetId,
          points,
          modelType: fsrModelType,
          surfaceType: fsrSurface,
          contactAreaCm2: Number(fsrAreaCm2) > 0 ? Number(fsrAreaCm2) : undefined
        })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'FSR calibration failed');
      setFsrFitMsg(
        `${fsrTargetId} calibrated (${data.calibration.modelType}): R² = ${data.calibration.rSquared}, Adj R² = ${data.calibration.adjustedRSquared}, RMSE = ${data.calibration.rmseN} N, Hysteresis = ${data.calibration.hysteresisPct}%`
      );
      setDraft(data.config);
      await onConfigUpdated();
    } catch (err) {
      setFsrFitMsg(`Calibration error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const addFsrChannel = () => {
    const nextIdx = draft.fsrChannels.length + 1;
    const chId = `FSR_${nextIdx}`;
    setDraft((prev) => ({
      ...prev,
      fsrChannels: [
        ...prev.fsrChannels,
        {
          channelId: chId,
          label: `Channel ${nextIdx}`,
          enabled: true,
          foot: nextIdx % 2 === 1 ? 'left' : 'right',
          location: 'midfoot',
          sensorType: 'Thin-film FSR',
          adcResolutionBits: 12,
          adcRefVoltage: 3.3
        }
      ]
    }));
  };

  const runValidationSuite = async () => {
    setRunningVal(true);
    try {
      const resp = await fetch('/api/validation/run');
      const data = await resp.json();
      if (resp.ok) setValSuite(data);
    } finally {
      setRunningVal(false);
    }
  };

  const activeFsrCurve = draft.fsrChannels.find((c) => c.channelId === fsrTargetId)?.calibration;
  const fsrCurvePlot = useMemo(() => {
    if (!activeFsrCurve) return [];
    return activeFsrCurve.points.map((p) => {
      const v = p.voltageV;
      const fitLoad =
        activeFsrCurve.modelType === 'quadratic' && activeFsrCurve.coefficients.length >= 3
          ? activeFsrCurve.coefficients[0] * v * v +
            activeFsrCurve.coefficients[1] * v +
            activeFsrCurve.coefficients[2]
          : activeFsrCurve.coefficients[0] * v + activeFsrCurve.coefficients[1];
      return {
        voltageV: v,
        measuredN: p.loadN,
        fittedN: Number(Math.max(0, fitLoad).toFixed(2))
      };
    });
  }, [activeFsrCurve]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">
            Device Setup, Calibration Wizards & Scientific Validation
          </h1>
          <p className="text-xs text-slate-500">
            Configure four Seeed XIAO nRF52840 Sense IMU nodes, physical FSR channels, sensor-to-segment calibration, and algorithm verification.
          </p>
        </div>
        <button
          type="button"
          onClick={saveConfig}
          disabled={saving || duplicatePositions.length > 0}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:bg-slate-400 rounded-md transition-colors"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? 'Saving...' : 'Save Hardware Config'}
        </button>
      </div>

      {saveNote && (
        <div className="text-xs text-teal-800 bg-teal-50 border border-teal-200 rounded-md px-3.5 py-2">
          {saveNote}
        </div>
      )}

      {duplicatePositions.length > 0 && (
        <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-md px-3.5 py-2 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>
            Duplicate anatomical assignment detected ({duplicatePositions.join(', ')}). Knee angle calculation is locked until each IMU maps to a unique segment.
          </span>
        </div>
      )}

      {/* 1. Four-IMU Configuration Matrix */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Four-IMU Anatomical Assignment & Axis Mounting
            </h2>
            <p className="text-xs text-slate-500">
              BLE Bridge: {bridgeConnected ? 'Connected on localhost:3000/api/hardware/ingest' : 'Standby — run python_bridge/kneesense_ble_bridge.py for live XIAO BLE capture'}
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5">
              <span className="text-slate-500">Fusion:</span>
              <select
                value={draft.fusionAlgorithm}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    fusionAlgorithm: e.target.value as SystemConfig['fusionAlgorithm']
                  }))
                }
                className="px-2 py-1 border border-slate-300 rounded bg-white font-mono text-xs"
              >
                <option value="mahony_6axis">Mahony 6-Axis IMU</option>
                <option value="madgwick_6axis">Madgwick 6-Axis IMU</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="text-slate-500">Target Rate:</span>
              <select
                value={draft.samplingTargetHz}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, samplingTargetHz: Number(e.target.value) }))
                }
                className="px-2 py-1 border border-slate-300 rounded bg-white font-mono text-xs"
              >
                <option value={50}>50 Hz (XIAO Target)</option>
                <option value={100}>100 Hz (Future Target)</option>
              </select>
            </label>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2 pr-3">Slot</th>
                <th className="py-2 px-3">BLE Device ID</th>
                <th className="py-2 px-3">Anatomical Position</th>
                <th className="py-2 px-3">Accel / Gyro Units</th>
                <th className="py-2 px-3">Axis Mounting Sign (X, Y, Z)</th>
                <th className="py-2 pl-3 text-right">Calibration</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {draft.imuDevices.map((dev, idx) => {
                const cal = calibrations.find((c) => c.slotId === dev.slotId);
                return (
                  <tr key={dev.slotId}>
                    <td className="py-2.5 pr-3 font-mono font-semibold text-slate-900">
                      {dev.slotId}
                    </td>
                    <td className="py-2.5 px-3">
                      <input
                        type="text"
                        value={dev.deviceId}
                        onChange={(e) => {
                          const next = structuredClone(draft);
                          next.imuDevices[idx].deviceId = e.target.value;
                          setDraft(next);
                        }}
                        className="px-2 py-1 border border-slate-300 rounded font-mono text-xs w-36"
                      />
                    </td>
                    <td className="py-2.5 px-3">
                      <select
                        value={dev.position}
                        onChange={(e) => {
                          const next = structuredClone(draft);
                          next.imuDevices[idx].position = e.target.value as AnatomicalPosition;
                          setDraft(next);
                        }}
                        className="px-2 py-1 border border-slate-300 rounded bg-white text-xs capitalize"
                      >
                        {POSITIONS.map((p) => (
                          <option key={p} value={p}>
                            {p.replace(/_/g, ' ')}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">
                      {dev.accelUnit} · {dev.gyroUnit}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="inline-flex items-center gap-1 font-mono">
                        {(['x', 'y', 'z'] as const).map((axis) => (
                          <button
                            key={axis}
                            type="button"
                            onClick={() => {
                              const next = structuredClone(draft);
                              next.imuDevices[idx].axisSign[axis] *= -1;
                              setDraft(next);
                            }}
                            className="px-2 py-0.5 text-[11px] border border-slate-300 rounded bg-slate-50 hover:bg-slate-100"
                          >
                            {axis.toUpperCase()}:{dev.axisSign[axis] > 0 ? '+1' : '-1'}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5 pl-3 text-right">
                      <span className={cal?.valid ? 'text-teal-700 font-medium' : 'text-amber-700'}>
                        {cal?.valid
                          ? `Valid (SD ${cal.stationaryStdDps.toFixed(2)}°/s)`
                          : 'Needs Calibration'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2. Step-by-Step IMU Calibration Wizard */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Step-by-Step Six-Axis IMU Calibration Wizard
            </h2>
            <p className="text-xs text-slate-500">
              Estimates stationary gyroscope bias, initial gravity vector, and neutral standing reference quaternion. Rejects motion artifacts automatically.
            </p>
          </div>
          <Sliders className="w-4 h-4 text-slate-400" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {[
            {
              step: 1 as const,
              title: '1. Verify Mounting & Identity',
              desc: 'Confirm IMU_1..IMU_4 strap tightness on thigh & shank and verify unique segment mapping above.'
            },
            {
              step: 2 as const,
              title: '2. Stationary Bias & Neutral Hold',
              desc: 'Keep participant upright and completely still for 2–4 s to capture gyro bias and gravity vector.'
            },
            {
              step: 3 as const,
              title: '3. Guided Flexion Axis & Save',
              desc: 'Verify neutral 0° reference and save sensor-to-segment parameters to SQLite.'
            }
          ].map((item) => (
            <button
              key={item.step}
              type="button"
              onClick={() => setWizardStep(item.step)}
              className={`text-left p-3.5 rounded-md border transition-colors ${
                wizardStep === item.step
                  ? 'border-sky-500 bg-sky-50/40'
                  : 'border-slate-200 bg-slate-50/40 hover:bg-slate-50'
              }`}
            >
              <div className="font-semibold text-slate-900">{item.title}</div>
              <div className="text-slate-600 mt-1">{item.desc}</div>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            disabled={calibrating || duplicatePositions.length > 0}
            onClick={() => runImuCalibration(false)}
            className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors"
          >
            {calibrating ? 'Sampling Stationary Hold...' : 'Capture Stationary Neutral Calibration (All 4 IMUs)'}
          </button>
          <button
            type="button"
            disabled={calibrating}
            onClick={() => runImuCalibration(true)}
            className="px-3.5 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded-md transition-colors"
          >
            Test Motion-Rejection Guard
          </button>
        </div>

        {calFeedback && (
          <div
            className={`text-xs rounded-md px-3.5 py-2 border ${
              calFeedback.includes('rejected')
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-teal-50 border-teal-200 text-teal-800'
            }`}
          >
            {calFeedback}
          </div>
        )}
      </div>

      {/* 3. Configurable FSR Channels & Individual Load Calibration Wizard */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              FSR Channel Configuration & Load Calibration Wizard
            </h2>
            <p className="text-xs text-slate-500">
              Configure only physically installed FSR channels. Fit sensor-specific load curves on your actual insole surface — never assume raw ADC equals Newtons.
            </p>
          </div>
          <button
            type="button"
            onClick={addFsrChannel}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
          >
            <Plus className="w-3.5 h-3.5" />
            Add FSR Channel
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-2">Enabled</th>
                <th className="py-2 px-2">Channel ID</th>
                <th className="py-2 px-2">Label</th>
                <th className="py-2 px-2">Foot</th>
                <th className="py-2 px-2">Physical Location</th>
                <th className="py-2 px-2">ADC / Vref</th>
                <th className="py-2 pl-2 text-right">Calibration Fit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {draft.fsrChannels.map((ch, idx) => (
                <tr key={ch.channelId}>
                  <td className="py-2 pr-2">
                    <input
                      type="checkbox"
                      checked={ch.enabled}
                      onChange={(e) => {
                        const next = structuredClone(draft);
                        next.fsrChannels[idx].enabled = e.target.checked;
                        setDraft(next);
                      }}
                    />
                  </td>
                  <td className="py-2 px-2 font-mono font-semibold text-slate-900">{ch.channelId}</td>
                  <td className="py-2 px-2">
                    <input
                      type="text"
                      value={ch.label}
                      onChange={(e) => {
                        const next = structuredClone(draft);
                        next.fsrChannels[idx].label = e.target.value;
                        setDraft(next);
                      }}
                      className="px-2 py-1 border border-slate-300 rounded text-xs w-32"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <select
                      value={ch.foot}
                      onChange={(e) => {
                        const next = structuredClone(draft);
                        next.fsrChannels[idx].foot = e.target.value as FootSide;
                        setDraft(next);
                      }}
                      className="px-2 py-1 border border-slate-300 rounded bg-white text-xs capitalize"
                    >
                      <option value="left">Left</option>
                      <option value="right">Right</option>
                    </select>
                  </td>
                  <td className="py-2 px-2">
                    <select
                      value={ch.location}
                      onChange={(e) => {
                        const next = structuredClone(draft);
                        next.fsrChannels[idx].location = e.target.value as FsrLocation;
                        setDraft(next);
                      }}
                      className="px-2 py-1 border border-slate-300 rounded bg-white text-xs capitalize"
                    >
                      {FSR_LOCATIONS.map((loc) => (
                        <option key={loc} value={loc}>
                          {loc.replace(/_/g, ' ')}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-2 px-2 font-mono text-[11px] text-slate-600">
                    {ch.adcResolutionBits}-bit / {ch.adcRefVoltage}V
                  </td>
                  <td className="py-2 pl-2 text-right font-mono text-[11px]">
                    {ch.calibration ? (
                      <span className="text-teal-700">
                        R² {ch.calibration.rSquared.toFixed(4)} · RMSE {ch.calibration.rmseN}N
                      </span>
                    ) : (
                      <span className="text-amber-700">Uncalibrated</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Individual Channel Curve Fitter */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-4 border-t border-slate-100">
          <div className="lg:col-span-6 space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Target Channel</label>
                <select
                  value={fsrTargetId}
                  onChange={(e) => setFsrTargetId(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 rounded bg-white"
                >
                  {draft.fsrChannels.map((c) => (
                    <option key={c.channelId} value={c.channelId}>
                      {c.channelId}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Fit Model</label>
                <select
                  value={fsrModelType}
                  onChange={(e) => setFsrModelType(e.target.value as 'linear' | 'quadratic')}
                  className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded bg-white"
                >
                  <option value="linear">Linear</option>
                  <option value="quadratic">Quadratic (Non-linear)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Mounting Surface</label>
                <select
                  value={fsrSurface}
                  onChange={(e) => setFsrSurface(e.target.value as 'flexible_insole' | 'rigid_bench')}
                  className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded bg-white"
                >
                  <option value="flexible_insole">Flexible Insole</option>
                  <option value="rigid_bench">Rigid Bench</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Area (cm², opt)</label>
                <input
                  type="number"
                  step="0.01"
                  value={fsrAreaCm2}
                  onChange={(e) => setFsrAreaCm2(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 rounded"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-slate-600 mb-1">
                Reference Load Points (CSV lines: <span className="font-mono">Load_N, Voltage_V, Trial</span>)
              </label>
              <textarea
                rows={5}
                value={fsrPointsText}
                onChange={(e) => setFsrPointsText(e.target.value)}
                className="w-full p-2.5 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
            <button
              type="button"
              onClick={runFsrCalibration}
              className="px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-md transition-colors"
            >
              Fit & Save {fsrTargetId} Calibration Curve
            </button>
            {fsrFitMsg && (
              <div className="text-xs font-mono bg-slate-50 border border-slate-200 rounded px-3 py-2 text-slate-700">
                {fsrFitMsg}
              </div>
            )}
          </div>

          <div className="lg:col-span-6 space-y-2">
            <div className="text-xs font-medium text-slate-700">
              {fsrTargetId} Calibration Response Curve (Measured vs. Fitted Force)
            </div>
            <div className="h-56">
              {fsrCurvePlot.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-200 rounded">
                  Fit a calibration curve to visualize measured vs. predicted load.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={fsrCurvePlot} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                    <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                    <XAxis dataKey="voltageV" type="number" domain={['auto', 'auto']} tick={{ fontSize: 11 }} label={{ value: 'Voltage (V)', position: 'insideBottom', offset: -4, fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} label={{ value: 'Force (N)', angle: -90, position: 'insideLeft', fontSize: 11 }} />
                    <Tooltip />
                    <Line type="monotone" dataKey="fittedN" name="Fitted Model (N)" stroke="#0284c7" strokeWidth={2} dot={false} />
                    <Scatter dataKey="measuredN" name="Reference Gauge (N)" fill="#0f172a" />
                  </ComposedChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 4. Automated Scientific Validation & Bland-Altman Suite */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Automated Algorithm Verification & Bland–Altman Validation Suite
            </h2>
            <p className="text-xs text-slate-500">
              Tests 6-axis knee fusion against synthetic ground-truth angles (MAE, RMSE, Mean Bias, 95% LoA), gait cadence error, and FSR calibration fit.
            </p>
          </div>
          <button
            type="button"
            onClick={runValidationSuite}
            disabled={runningVal}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            {runningVal ? 'Running Benchmarks...' : 'Run Validation Suite'}
          </button>
        </div>

        {valSuite && (
          <div className="space-y-4 pt-2 border-t border-slate-100">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="border border-slate-200 rounded-md p-3.5 space-y-1.5">
                <div className="flex items-center justify-between font-semibold text-slate-900">
                  <span>1. Knee Angle (Synthetic Truth)</span>
                  <span className={valSuite.angleValidation.passed ? 'text-teal-700' : 'text-red-700'}>
                    {valSuite.angleValidation.passed ? 'PASS' : 'FAIL'}
                  </span>
                </div>
                <div className="font-mono text-slate-700 space-y-0.5">
                  <div>MAE: {valSuite.angleValidation.maeDeg}° · RMSE: {valSuite.angleValidation.rmseDeg}°</div>
                  <div>Bias: {valSuite.angleValidation.meanBiasDeg}° ± {valSuite.angleValidation.sdErrorDeg}°</div>
                  <div>
                    95% LoA: [{valSuite.angleValidation.blandAltmanLowerDeg}°, {valSuite.angleValidation.blandAltmanUpperDeg}°]
                  </div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-md p-3.5 space-y-1.5">
                <div className="flex items-center justify-between font-semibold text-slate-900">
                  <span>2. Gait Cadence & Speed</span>
                  <span className={valSuite.gaitValidation.passed ? 'text-teal-700' : 'text-red-700'}>
                    {valSuite.gaitValidation.passed ? 'PASS' : 'FAIL'}
                  </span>
                </div>
                <div className="font-mono text-slate-700 space-y-0.5">
                  <div>
                    Cadence: {valSuite.gaitValidation.measuredCadenceSpm} vs {valSuite.gaitValidation.expectedCadenceSpm} spm
                  </div>
                  <div>Relative Error: {valSuite.gaitValidation.cadenceRelErrorPct}%</div>
                  <div>
                    Steps: {valSuite.gaitValidation.detectedSteps} · Speed: {valSuite.gaitValidation.measuredSpeedMs} m/s
                  </div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-md p-3.5 space-y-1.5">
                <div className="flex items-center justify-between font-semibold text-slate-900">
                  <span>3. FSR Calibration Fit</span>
                  <span className={valSuite.fsrValidation.passed ? 'text-teal-700' : 'text-red-700'}>
                    {valSuite.fsrValidation.passed ? 'PASS' : 'FAIL'}
                  </span>
                </div>
                <div className="font-mono text-slate-700 space-y-0.5">
                  <div>
                    R²: {valSuite.fsrValidation.rSquared} · Adj R²: {valSuite.fsrValidation.adjustedRSquared}
                  </div>
                  <div>RMSE: {valSuite.fsrValidation.rmseN} N</div>
                  <div>Hysteresis: {valSuite.fsrValidation.hysteresisPct}%</div>
                </div>
              </div>
            </div>

            {/* Bland-Altman Plot */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-700 flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-teal-600" />
                Bland–Altman Agreement Plot (Estimated − Reference Knee Flexion vs. Mean Angle)
              </div>
              <div className="h-52">
                <ResponsiveContainer width="100%" height="100%">
                  <ScatterChart margin={{ top: 8, right: 20, left: 0, bottom: 8 }}>
                    <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                    <XAxis
                      dataKey="meanDeg"
                      type="number"
                      name="Mean Angle"
                      unit="°"
                      tick={{ fontSize: 11 }}
                      label={{ value: 'Mean Knee Angle (°)', position: 'insideBottom', offset: -4, fontSize: 11 }}
                    />
                    <YAxis
                      dataKey="diffDeg"
                      type="number"
                      name="Difference"
                      unit="°"
                      tick={{ fontSize: 11 }}
                      label={{ value: 'Est − Ref (°)', angle: -90, position: 'insideLeft', fontSize: 11 }}
                    />
                    <Tooltip cursor={{ strokeDasharray: '3 3' }} />
                    <ReferenceLine y={valSuite.angleValidation.meanBiasDeg} stroke="#0284c7" strokeWidth={1.5} />
                    <ReferenceLine y={valSuite.angleValidation.blandAltmanUpperDeg} stroke="#d97706" strokeDasharray="4 4" />
                    <ReferenceLine y={valSuite.angleValidation.blandAltmanLowerDeg} stroke="#d97706" strokeDasharray="4 4" />
                    <Scatter data={valSuite.angleValidation.pairs} fill="#0f172a" />
                  </ScatterChart>
                </ResponsiveContainer>
              </div>
              <p className="text-[11px] text-slate-500">
                Note: Synthetic verification confirms software math accuracy. Physical hardware accuracy remains unvalidated until paired digital goniometer or optical motion-capture trials are logged.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
