import React, { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import type { SessionRecord } from '../types/kneesense';
import {
  KpiBlock,
  LowerLimbVisualizer,
  QualityText,
  ValidationLabel
} from '../components/ScientificUi';

export function KneeMovementPage({ session }: { session: SessionRecord | null }) {
  const [selectedView, setSelectedView] = useState<'overlay' | 'split'>('overlay');
  const [scrubIndex, setScrubIndex] = useState<number>(0);
  const [selectedCycleKey, setSelectedCycleKey] = useState<string>('all');

  const waveform = session?.processed.kneeKinematics.waveform ?? [];
  const cycles = session?.processed.gait.cycles ?? [];

  const safeIdx = Math.min(Math.max(0, scrubIndex), Math.max(0, waveform.length - 1));
  const activePoint = waveform[safeIdx];

  const selectedCycle = useMemo(() => {
    if (selectedCycleKey === 'all') return null;
    return cycles.find((c) => `${c.side}-${c.cycleIndex}` === selectedCycleKey) ?? null;
  }, [cycles, selectedCycleKey]);

  // Build normalized 0–100% gait-cycle overlay curves for up to 6 valid cycles per side
  const cycleOverlayData = useMemo(() => {
    const validCycles = cycles.filter((c) => c.valid).slice(0, 6);
    if (validCycles.length === 0 || waveform.length === 0) return { rows: [], keys: [] as string[] };

    const gridPts = 51; // 0%, 2%, ..., 100%
    const rows: Array<Record<string, number>> = Array.from({ length: gridPts }, (_, i) => ({
      pct: i * 2
    }));
    const keys: string[] = [];

    validCycles.forEach((cyc) => {
      const key = `${cyc.side === 'left' ? 'L' : 'R'}_C${cyc.cycleIndex}`;
      keys.push(key);
      const seg = waveform.filter((p) => p.t >= cyc.startTimeS && p.t <= cyc.endTimeS);
      if (seg.length < 3) return;
      for (let i = 0; i < gridPts; i++) {
        const targetT = cyc.startTimeS + (i / (gridPts - 1)) * (cyc.endTimeS - cyc.startTimeS);
        let nearest = seg[0];
        let bestDist = Math.abs(seg[0].t - targetT);
        for (const p of seg) {
          const d = Math.abs(p.t - targetT);
          if (d < bestDist) {
            bestDist = d;
            nearest = p;
          }
        }
        const val = cyc.side === 'left' ? nearest.leftFlexionDeg : nearest.rightFlexionDeg;
        if (val !== null) rows[i][key] = val;
      }
    });

    return { rows, keys };
  }, [cycles, waveform]);

  if (!session) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
        Select or record a session to inspect knee flexion and extension kinematics.
      </div>
    );
  }

  const { left, right, bilateralRomDiffDeg } = session.processed.kneeKinematics;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">
            Knee Movement & Relative Orientation Kinematics
          </h1>
          <p className="text-xs text-slate-500">
            Derived via quaternion relative orientation (q_thigh⁻¹ × q_shank) and swing-twist flexion extraction ·{' '}
            <ValidationLabel status="UNVALIDATED_ESTIMATE" />
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            <button
              type="button"
              onClick={() => setSelectedView('overlay')}
              className={`px-3 py-1 text-xs font-medium rounded ${
                selectedView === 'overlay' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Combined Overlay
            </button>
            <button
              type="button"
              onClick={() => setSelectedView('split')}
              className={`px-3 py-1 text-xs font-medium rounded ${
                selectedView === 'split' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Left / Right Split
            </button>
          </div>
        </div>
      </div>

      {/* Bilateral KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiBlock
          label="Left Knee ROM"
          value={left.romDeg !== null ? left.romDeg.toFixed(1) : '—'}
          unit="deg"
          glossaryKey="knee_rom"
          qualityStatus={left.qualityStatus}
          subtext={
            left.minAngleDeg !== null && left.maxAngleDeg !== null
              ? `Min ${left.minAngleDeg.toFixed(1)}° · Max ${left.maxAngleDeg.toFixed(1)}°`
              : 'Unavailable'
          }
        />
        <KpiBlock
          label="Right Knee ROM"
          value={right.romDeg !== null ? right.romDeg.toFixed(1) : '—'}
          unit="deg"
          glossaryKey="knee_rom"
          qualityStatus={right.qualityStatus}
          subtext={
            right.minAngleDeg !== null && right.maxAngleDeg !== null
              ? `Min ${right.minAngleDeg.toFixed(1)}° · Max ${right.maxAngleDeg.toFixed(1)}°`
              : 'Unavailable'
          }
        />
        <KpiBlock
          label="Bilateral ROM Diff (L−R)"
          value={
            bilateralRomDiffDeg !== null
              ? `${bilateralRomDiffDeg >= 0 ? '+' : ''}${bilateralRomDiffDeg.toFixed(1)}`
              : '—'
          }
          unit="deg"
          subtext="Left ROM minus Right ROM"
        />
        <KpiBlock
          label="Mean Peak Flexion (L / R)"
          value={`${left.peakFlexionMeanDeg?.toFixed(1) ?? '—'} / ${right.peakFlexionMeanDeg?.toFixed(1) ?? '—'}`}
          unit="deg"
          subtext={`SD: ${left.peakFlexionSdDeg?.toFixed(1) ?? '—'}° / ${right.peakFlexionSdDeg?.toFixed(1) ?? '—'}°`}
        />
        <KpiBlock
          label="Cycle Variability (CV)"
          value={
            left.cycleVariabilityCvPct !== null
              ? left.cycleVariabilityCvPct.toFixed(1)
              : right.cycleVariabilityCvPct !== null
                ? right.cycleVariabilityCvPct.toFixed(1)
                : '—'
          }
          unit="%"
          glossaryKey="cycle_cv"
          subtext={`Flexion timing: ${left.flexionTimingPct ?? right.flexionTimingPct ?? '—'}%`}
        />
      </div>

      {/* Main Waveform + Sagittal Visualizer Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Knee Flexion / Extension Angle Over Time
              </h2>
              <p className="text-xs text-slate-500">
                Neutral calibration reference: Left {left.neutralCalibrationDeg.toFixed(1)}° · Right{' '}
                {right.neutralCalibrationDeg.toFixed(1)}°
              </p>
            </div>
            <select
              value={selectedCycleKey}
              onChange={(e) => {
                setSelectedCycleKey(e.target.value);
                const found = cycles.find((c) => `${c.side}-${c.cycleIndex}` === e.target.value);
                if (found) {
                  const idx = waveform.findIndex((p) => p.t >= found.startTimeS);
                  if (idx >= 0) setScrubIndex(idx);
                }
              }}
              className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
            >
              <option value="all">Highlight Cycle: None (Full Trial)</option>
              {cycles.map((c) => (
                <option key={`${c.side}-${c.cycleIndex}`} value={`${c.side}-${c.cycleIndex}`}>
                  {c.side === 'left' ? 'Left' : 'Right'} Cycle #{c.cycleIndex} ({c.startTimeS.toFixed(2)}–
                  {c.endTimeS.toFixed(2)} s · ROM {c.kneeRomDeg ?? '—'}°)
                </option>
              ))}
            </select>
          </div>

          {selectedView === 'overlay' ? (
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={waveform} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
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
                    contentStyle={{ fontSize: '12px' }}
                    formatter={(v: unknown) => (typeof v === 'number' ? `${v.toFixed(1)}°` : '—')}
                    labelFormatter={(lbl) => `t = ${Number(lbl).toFixed(2)} s`}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  {selectedCycle && (
                    <ReferenceArea
                      x1={selectedCycle.startTimeS}
                      x2={selectedCycle.endTimeS}
                      fill="#0284c7"
                      fillOpacity={0.08}
                    />
                  )}
                  {activePoint && (
                    <ReferenceLine x={activePoint.t} stroke="#0f172a" strokeDasharray="3 3" />
                  )}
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
          ) : (
            <div className="space-y-4">
              <div className="h-36">
                <div className="text-xs font-medium text-sky-700 mb-1">Left Knee Flexion (deg)</div>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={waveform} margin={{ top: 4, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                    <XAxis dataKey="t" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Line type="monotone" dataKey="leftFlexionDeg" stroke="#0284c7" strokeWidth={2} dot={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <div className="h-36">
                <div className="text-xs font-medium text-teal-700 mb-1">Right Knee Flexion (deg)</div>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={waveform} margin={{ top: 4, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                    <XAxis dataKey="t" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Line type="monotone" dataKey="rightFlexionDeg" stroke="#0d9488" strokeWidth={2} dot={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* Time Scrubber */}
          <div className="pt-2 border-t border-slate-100 flex items-center gap-3">
            <label htmlFor="limb-scrubber" className="text-xs font-medium text-slate-600 whitespace-nowrap">
              Inspect Frame:
            </label>
            <input
              id="limb-scrubber"
              type="range"
              min={0}
              max={Math.max(0, waveform.length - 1)}
              value={safeIdx}
              onChange={(e) => setScrubIndex(Number(e.target.value))}
              className="flex-1 accent-sky-600"
            />
            <span className="text-xs font-mono tabular-nums text-slate-700 w-20 text-right">
              t = {activePoint ? activePoint.t.toFixed(2) : '0.00'} s
            </span>
          </div>
        </div>

        {/* Lower-Limb Sagittal Representation */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Lower-Limb Sagittal Model</h2>
            <p className="text-xs text-slate-500">
              Synchronized to scrubber frame (t = {activePoint ? activePoint.t.toFixed(2) : '0.00'} s)
            </p>
          </div>
          <LowerLimbVisualizer
            leftFlexionDeg={activePoint?.leftFlexionDeg ?? null}
            rightFlexionDeg={activePoint?.rightFlexionDeg ?? null}
            leftThighPitchDeg={activePoint?.leftThighPitchDeg ?? null}
            rightThighPitchDeg={activePoint?.rightThighPitchDeg ?? null}
          />
          <div className="grid grid-cols-2 gap-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md p-3">
            <div>
              <div className="text-[10px] text-slate-500">Left Sources</div>
              <div className="text-slate-800 truncate">{left.sourceSensors.join(' + ') || 'None'}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Right Sources</div>
              <div className="text-slate-800 truncate">{right.sourceSensors.join(' + ') || 'None'}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Left Mean Flexion</div>
              <div className="text-slate-800">{left.meanFlexionDeg?.toFixed(1) ?? '—'}°</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Right Mean Flexion</div>
              <div className="text-slate-800">{right.meanFlexionDeg?.toFixed(1) ?? '—'}°</div>
            </div>
          </div>
        </div>
      </div>

      {/* Normalized Gait Cycle Overlay */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Normalized Movement Cycle Overlay (0–100% Cycle)
            </h2>
            <p className="text-xs text-slate-500">
              Superimposed valid gait cycles illustrating cycle-to-cycle repeatability across strides.
            </p>
          </div>
          <QualityText status={session.processed.qualityReport.gates[5].status} compact />
        </div>
        {cycleOverlayData.keys.length === 0 ? (
          <div className="text-xs text-slate-500 py-8 text-center border border-dashed border-slate-200 rounded-md">
            No segmented gait cycles available for normalized overlay in this protocol.
          </div>
        ) : (
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={cycleOverlayData.rows} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                <XAxis
                  dataKey="pct"
                  tick={{ fontSize: 11 }}
                  label={{ value: 'Gait Cycle (%)', position: 'insideBottom', offset: -4, fontSize: 11 }}
                />
                <YAxis
                  tick={{ fontSize: 11 }}
                  label={{ value: 'Knee Flexion (deg)', angle: -90, position: 'insideLeft', fontSize: 11 }}
                />
                <Tooltip formatter={(v: unknown) => (typeof v === 'number' ? `${v.toFixed(1)}°` : '—')} />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                {cycleOverlayData.keys.map((key, idx) => (
                  <Line
                    key={key}
                    type="monotone"
                    dataKey={key}
                    stroke={key.startsWith('L_') ? ['#0284c7', '#0369a1', '#38bdf8'][idx % 3] : ['#0d9488', '#0f766e', '#2dd4bf'][idx % 3]}
                    strokeWidth={1.6}
                    dot={false}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Explicit Scientific Limitation Banner */}
      <div className="bg-slate-100/80 border border-slate-200 rounded-md p-3.5 text-xs text-slate-600">
        <span className="font-semibold text-slate-800">Orientation & Validation Disclosure:</span>{' '}
        {left.yawDriftDisclaimer}
      </div>
    </div>
  );
}
