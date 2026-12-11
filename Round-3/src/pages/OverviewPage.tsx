import React from 'react';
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
import { AlertTriangle, CheckCircle2, Radio, ShieldAlert } from 'lucide-react';
import type { SessionRecord, SystemConfig } from '../types/kneesense';
import { KpiBlock, QualityText, ValidationLabel } from '../components/ScientificUi';

export function OverviewPage({
  session,
  config,
  bridgeConnected,
  onNavigate
}: {
  session: SessionRecord | null;
  config: SystemConfig;
  bridgeConnected: boolean;
  onNavigate: (page: string) => void;
}) {
  if (!session) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-3">
        <h2 className="text-lg font-semibold text-slate-900">No session loaded</h2>
        <p className="text-sm text-slate-600 max-w-md mx-auto">
          Start a guided live capture or import a KneeSense CSV file to view synchronized IMU kinematics,
          gait metrics, plantar load, and quality gates.
        </p>
        <div className="flex justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => onNavigate('live')}
            className="px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-md transition-colors"
          >
            Open Live Monitoring
          </button>
          <button
            type="button"
            onClick={() => onNavigate('history')}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
          >
            Import CSV Session
          </button>
        </div>
      </div>
    );
  }

  const { processed } = session;
  const { kneeKinematics, gait, pressure, qualityReport, syncReport, insights } = processed;

  return (
    <div className="space-y-6">
      {/* Session Context Strip */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-mono font-medium text-slate-800">{session.id}</span>
            <span>·</span>
            <span>Participant {session.participantId}</span>
            <span>·</span>
            <span className="capitalize">{session.protocol.replace(/_/g, ' ')}</span>
            <span>·</span>
            <span>{new Date(session.recordedAt).toLocaleString()}</span>
            {session.isBaseline && (
              <>
                <span>·</span>
                <span className="font-medium text-teal-700">Personal Baseline</span>
              </>
            )}
          </div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
            Session Assessment Overview
          </h1>
          <p className="text-xs text-slate-500">
            {session.notes || session.conditions} · Source:{' '}
            <span className="font-mono font-medium text-slate-700">
              {session.sourceMode === 'SIMULATED_DEMO'
                ? 'SIMULATED REFERENCE DATASET (DEMO)'
                : session.sourceMode === 'CSV_IMPORT'
                  ? 'IMPORTED CSV RECORDING'
                  : 'LIVE BLE HARDWARE'}
            </span>
          </p>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-[11px] text-slate-500">Overall Quality Status</div>
            <div className="mt-0.5">
              <QualityText status={qualityReport.overallStatus} />
            </div>
            <div className="text-[11px] font-mono text-slate-500">
              {qualityReport.passedCount}/{qualityReport.totalGates} gates passed
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('live')}
            className="px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-md transition-colors whitespace-nowrap"
          >
            New Recording
          </button>
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiBlock
          label="Left Knee ROM"
          value={kneeKinematics.left.romDeg !== null ? kneeKinematics.left.romDeg.toFixed(1) : '—'}
          unit="deg"
          glossaryKey="knee_rom"
          qualityStatus={kneeKinematics.left.qualityStatus}
          subtext={
            kneeKinematics.left.maxAngleDeg !== null
              ? `Peak ${kneeKinematics.left.maxAngleDeg.toFixed(1)}° · IMU estimate`
              : 'Left pair unavailable'
          }
        />
        <KpiBlock
          label="Right Knee ROM"
          value={kneeKinematics.right.romDeg !== null ? kneeKinematics.right.romDeg.toFixed(1) : '—'}
          unit="deg"
          glossaryKey="knee_rom"
          qualityStatus={kneeKinematics.right.qualityStatus}
          subtext={
            kneeKinematics.right.maxAngleDeg !== null
              ? `Peak ${kneeKinematics.right.maxAngleDeg.toFixed(1)}° · IMU estimate`
              : 'Right pair unavailable'
          }
        />
        <KpiBlock
          label="Cadence & Steps"
          value={gait.cadenceSpm !== null ? gait.cadenceSpm.toFixed(1) : '—'}
          unit="steps/min"
          glossaryKey="cadence"
          qualityStatus={gait.qualityStatus}
          subtext={`${gait.totalSteps} total steps (${gait.leftSteps} L / ${gait.rightSteps} R)`}
        />
        <KpiBlock
          label="Walking Speed"
          value={gait.walkingSpeedMs !== null ? gait.walkingSpeedMs.toFixed(2) : '—'}
          unit="m/s"
          glossaryKey="walking_speed"
          qualityStatus={gait.walkingSpeedMs !== null ? gait.qualityStatus : 'WITHHELD'}
          subtext={
            gait.referenceDistanceM
              ? `Validated on ${gait.referenceDistanceM} m walkway · ${processed.durationS.toFixed(1)} s`
              : 'Enter walkway distance to validate'
          }
        />
      </div>

      {/* 4 IMU Node Health Cards + FSR Status */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">
            Four-Node IMU & FSR Acquisition Health
          </h2>
          <div className="text-xs text-slate-500 flex items-center gap-2">
            <Radio className={`w-3.5 h-3.5 ${bridgeConnected ? 'text-teal-600' : 'text-slate-400'}`} />
            <span>
              Local BLE Bridge: {bridgeConnected ? 'Connected' : 'Standby (offline/replay mode)'}
            </span>
            <span>·</span>
            <span className="font-mono">
              Max sync skew {syncReport.maxInterNodeSkewMs.toFixed(1)} ms
            </span>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {syncReport.devices.map((dev) => (
            <div
              key={dev.slotId}
              className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-2"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold text-slate-900">
                  {dev.slotId}
                </span>
                <span
                  className={`text-[11px] font-medium ${
                    dev.connected && dev.signalHealth === 'GOOD'
                      ? 'text-teal-700'
                      : dev.connected
                        ? 'text-amber-700'
                        : 'text-red-700'
                  }`}
                >
                  {dev.connected ? (dev.signalHealth === 'GOOD' ? '● Synced' : '▲ Degraded') : '✖ Offline'}
                </span>
              </div>
              <div className="text-xs text-slate-600 truncate">
                {dev.deviceId} · {dev.position.replace(/_/g, ' ')}
              </div>
              <div className="grid grid-cols-2 gap-1 pt-1 border-t border-slate-100 text-[11px] font-mono text-slate-600">
                <div>Rate: {dev.effectiveRateHz.toFixed(1)} Hz</div>
                <div>Loss: {dev.packetLossPct.toFixed(1)}%</div>
                <div>N: {dev.sampleCount}</div>
                <div>Cal: {dev.calibrationValid ? 'Valid' : 'Pending'}</div>
              </div>
            </div>
          ))}

          {/* FSR Summary Card */}
          <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-semibold text-slate-900">FSR Array</span>
              <QualityText status={pressure.qualityStatus} compact />
            </div>
            <div className="text-xs text-slate-600">
              {pressure.configuredChannelCount} configured · {pressure.calibratedChannelCount} calibrated
            </div>
            <div className="grid grid-cols-1 gap-1 pt-1 border-t border-slate-100 text-[11px] font-mono text-slate-600">
              <div>
                Symmetry:{' '}
                {pressure.bilateralLoadSymmetryPct !== null
                  ? `${pressure.bilateralLoadSymmetryPct.toFixed(1)}%`
                  : 'N/A'}
              </div>
              <div>
                Model: {gait.eventModel === 'FULL_5_EVENT' ? '5-event stance' : '2-event reduced'}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Main Split: Bilateral Knee Activity Chart + 6 Quality Gates */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Bilateral Knee Flexion / Extension Waveform
              </h2>
              <p className="text-xs text-slate-500">
                <ValidationLabel status="UNVALIDATED_ESTIMATE" /> · Duration {processed.durationS.toFixed(1)} s
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('knee')}
              className="text-xs font-medium text-sky-600 hover:text-sky-700"
            >
              Inspect cycles →
            </button>
          </div>
          <div className="flex-1 min-h-[260px]">
            <ResponsiveContainer width="100%" height={260}>
              <LineChart data={kneeKinematics.waveform} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                <XAxis
                  dataKey="t"
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  label={{ value: 'Time (s)', position: 'insideBottom', offset: -4, fontSize: 11, fill: '#64748b' }}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  label={{ value: 'Flexion (deg)', angle: -90, position: 'insideLeft', fontSize: 11, fill: '#64748b' }}
                />
                <Tooltip
                  contentStyle={{ fontSize: '12px', borderColor: '#cbd5e1', borderRadius: '6px' }}
                  formatter={(val: unknown) => (typeof val === 'number' ? `${val.toFixed(1)}°` : '—')}
                  labelFormatter={(lbl) => `t = ${Number(lbl).toFixed(2)} s`}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Line
                  type="monotone"
                  dataKey="leftFlexionDeg"
                  name="Left Knee (deg)"
                  stroke="#0284c7"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="rightFlexionDeg"
                  name="Right Knee (deg)"
                  stroke="#0d9488"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* 6 Quality Gates Panel */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold text-slate-900">Six-Stage Signal Quality Gates</h2>
              <span className="text-xs font-mono text-slate-500">
                {qualityReport.passedCount}/{qualityReport.totalGates} Complete
              </span>
            </div>
            <div className="divide-y divide-slate-100">
              {qualityReport.gates.map((gate) => (
                <div key={gate.id} className="py-2.5 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900">
                      {gate.gateNumber}. {gate.name}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{gate.summary}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <QualityText status={gate.status} compact />
                    {gate.metricValue && (
                      <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                        {gate.metricValue}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="mt-3 pt-3 border-t border-slate-100 text-xs text-slate-600">
            {qualityReport.guidance}
          </div>
        </div>
      </div>

      {/* Transparent Research Insights */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Transparent Research Observations
            </h2>
            <p className="text-xs text-slate-500">
              Rule-based biomechanical observations linked to cycle counts and signal quality — never diagnostic classifications.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('history')}
            className="text-xs font-medium text-sky-600 hover:text-sky-700"
          >
            Compare with baseline →
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {insights.map((ins) => (
            <div
              key={ins.id}
              className="border border-slate-200 rounded-md p-4 bg-slate-50/40 space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  {ins.severity === 'caution' ? (
                    <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                  ) : ins.severity === 'notable' ? (
                    <AlertTriangle className="w-4 h-4 text-sky-600 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                  )}
                  <h3 className="text-xs font-semibold text-slate-900">{ins.title}</h3>
                </div>
                <span className="text-[11px] font-mono font-medium text-slate-700 shrink-0">
                  {ins.magnitudeText}
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">{ins.whatChanged}</p>
              <ul className="text-[11px] font-mono text-slate-600 space-y-0.5">
                {ins.supportingMetrics.map((m, idx) => (
                  <li key={idx}>• {m}</li>
                ))}
              </ul>
              <div className="pt-2 border-t border-slate-200/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>
                  {ins.validCyclesAnalyzed} valid cycles · {ins.baselineContext}
                </span>
                <QualityText status={ins.signalQualityStatus} compact />
              </div>
              <div className="text-[11px] text-slate-500 italic">{ins.limitations}</div>
            </div>
          ))}
        </div>
      </section>
      <div className="text-[11px] text-slate-400">
        Configured hardware profile: {config.imuDevices.length} XIAO nRF52840 Sense IMU slots ·{' '}
        {config.fsrChannels.filter((c) => c.enabled).length} active FSR channels · Algorithm{' '}
        <span className="font-mono">{processed.algorithmVersion}</span>.
      </div>
    </div>
  );
}
