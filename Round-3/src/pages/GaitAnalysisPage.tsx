import React from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import type { SessionRecord } from '../types/kneesense';
import { KpiBlock, QualityText, ValidationLabel } from '../components/ScientificUi';

export function GaitAnalysisPage({ session }: { session: SessionRecord | null }) {
  if (!session) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
        Select or record a walking session to analyze spatiotemporal gait parameters and cycles.
      </div>
    );
  }

  const { gait } = session.processed;
  const validCycles = gait.cycles.filter((c) => c.valid);
  const hasSubPhases = validCycles.some((c) => Boolean(c.subPhases));

  // Aggregate sub-phase proportions if FULL_5_EVENT model is supported
  const subPhaseChartData = hasSubPhases
    ? ['left', 'right']
        .map((side) => {
          const list = validCycles.filter((c) => c.side === side && c.subPhases);
          if (list.length === 0) return null;
          const avg = (fn: (c: typeof list[0]) => number) =>
            Number((list.reduce((s, c) => s + fn(c), 0) / list.length).toFixed(1));
          return {
            side: side === 'left' ? 'Left Stance' : 'Right Stance',
            ICP: avg((c) => c.subPhases!.icpPct),
            FFCP: avg((c) => c.subPhases!.ffcpPct),
            FFP: avg((c) => c.subPhases!.ffpPct),
            FFPOP: avg((c) => c.subPhases!.ffpopPct)
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">
            Gait Event Detection & Spatiotemporal Analysis
          </h1>
          <p className="text-xs text-slate-500">
            Active Event Model:{' '}
            <span className="font-mono font-semibold text-slate-800">
              {gait.eventModel === 'FULL_5_EVENT'
                ? 'Full 5-Event Stance Model (IFC · IMC · IFFC · HO · LFC)'
                : gait.eventModel === 'REDUCED_2_EVENT'
                  ? 'Reduced 2-Event Model (Initial Contact & Toe-Off)'
                  : 'Unavailable'}
            </span>
          </p>
        </div>
        <QualityText status={gait.qualityStatus} />
      </div>

      {/* Hardware-Honest Event Model Disclosure */}
      <div className="bg-slate-50 border border-slate-200 rounded-md px-4 py-2.5 text-xs text-slate-600">
        {gait.eventModelExplanation}
      </div>

      {/* Spatiotemporal KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiBlock
          label="Valid Step Count"
          value={String(gait.totalSteps)}
          unit="steps"
          qualityStatus={gait.qualityStatus}
          subtext={`Left: ${gait.leftSteps} · Right: ${gait.rightSteps} (refractory-gated)`}
        />
        <KpiBlock
          label="Average Cadence"
          value={gait.cadenceSpm !== null ? gait.cadenceSpm.toFixed(1) : '—'}
          unit="steps/min"
          glossaryKey="cadence"
          qualityStatus={gait.qualityStatus}
          subtext={`Mean step: ${gait.meanStepDurationS?.toFixed(2) ?? '—'} s · Stride: ${gait.meanStrideDurationS?.toFixed(2) ?? '—'} s`}
        />
        <KpiBlock
          label="Stance / Swing (L | R)"
          value={`${gait.leftStancePct?.toFixed(0) ?? '—'}% | ${gait.rightStancePct?.toFixed(0) ?? '—'}%`}
          unit="stance"
          glossaryKey="stance_pct"
          subtext={`Swing: ${gait.leftSwingPct?.toFixed(0) ?? '—'}% L | ${gait.rightSwingPct?.toFixed(0) ?? '—'}% R`}
        />
        <KpiBlock
          label="Walking Speed"
          value={gait.walkingSpeedMs !== null ? gait.walkingSpeedMs.toFixed(2) : '—'}
          unit="m/s"
          glossaryKey="walking_speed"
          subtext={
            gait.referenceDistanceM
              ? `Validated on ${gait.referenceDistanceM} m · Step ${gait.meanStepLengthM?.toFixed(2) ?? '—'} m`
              : 'Unavailable without measured walkway distance'
          }
        />
      </div>

      {/* Distance / Step Length Validation Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="space-y-1">
          <div className="text-xs font-medium text-slate-500">Reference-Validated Step Length</div>
          <div className="text-xl font-mono font-semibold text-slate-900">
            {gait.meanStepLengthM !== null ? `${gait.meanStepLengthM.toFixed(3)} m` : 'Unavailable'}
          </div>
          <ValidationLabel status={gait.stepLengthValidation} />
        </div>
        <div className="space-y-1">
          <div className="text-xs font-medium text-slate-500">Reference-Validated Stride Length</div>
          <div className="text-xl font-mono font-semibold text-slate-900">
            {gait.meanStrideLengthM !== null ? `${gait.meanStrideLengthM.toFixed(3)} m` : 'Unavailable'}
          </div>
          <div className="text-xs text-slate-500">
            {gait.referenceDistanceM
              ? `Computed from ${gait.referenceDistanceM} m measured distance`
              : 'Enter walkway distance during recording'}
          </div>
        </div>
        <div className="space-y-1 md:border-l md:border-slate-200 md:pl-4">
          <div className="text-xs font-medium text-amber-800">
            Experimental IMU Step Proxy (Unvalidated)
          </div>
          <div className="text-xl font-mono font-semibold text-slate-700">
            {gait.experimentalImuStepLengthM !== null
              ? `${gait.experimentalImuStepLengthM.toFixed(3)} m`
              : '—'}
          </div>
          <div className="text-[11px] text-slate-500">
            Thigh/shank IMUs lack foot zero-velocity updates; do not cite as validated walking distance.
          </div>
        </div>
      </div>

      {/* Charts: Rolling Cadence + Stance Sub-Phases */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Cadence Over Time</h2>
            <p className="text-xs text-slate-500">Rolling 4-step windowed cadence (steps/min)</p>
          </div>
          <div className="h-56">
            {gait.rollingCadence.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-md">
                Insufficient consecutive steps for rolling cadence plot.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={gait.rollingCadence} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                  <XAxis dataKey="t" tick={{ fontSize: 11 }} label={{ value: 'Time (s)', position: 'insideBottom', offset: -4, fontSize: 11 }} />
                  <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11 }} label={{ value: 'steps/min', angle: -90, position: 'insideLeft', fontSize: 11 }} />
                  <Tooltip formatter={(v: unknown) => (typeof v === 'number' ? `${v.toFixed(1)} steps/min` : '—')} />
                  <Line type="monotone" dataKey="cadenceSpm" name="Cadence" stroke="#0284c7" strokeWidth={2} dot={{ r: 2.5 }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Stance Sub-Phase Breakdown (ICP · FFCP · FFP · FFPOP)
            </h2>
            <p className="text-xs text-slate-500">
              {hasSubPhases
                ? 'Proportion of single-leg stance derived from configured heel + forefoot FSR sensors.'
                : 'Withheld: requires distinct heel and forefoot FSR sensors on the same foot.'}
            </p>
          </div>
          <div className="h-56">
            {subPhaseChartData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-500 text-center px-6 border border-dashed border-slate-200 rounded-md">
                Reduced 2-event model active. Configure both a heel and forefoot FSR channel on the same foot to enable ICP/FFCP/FFP/FFPOP segmentation.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={subPhaseChartData} layout="vertical" margin={{ top: 8, right: 16, left: 16, bottom: 8 }}>
                  <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                  <XAxis type="number" domain={[0, 100]} unit="%" tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="side" tick={{ fontSize: 11 }} width={86} />
                  <Tooltip formatter={(v: unknown) => `${v}%`} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="ICP" stackId="a" fill="#0284c7" name="Initial Contact (ICP)" />
                  <Bar dataKey="FFCP" stackId="a" fill="#38bdf8" name="Forefoot Contact (FFCP)" />
                  <Bar dataKey="FFP" stackId="a" fill="#0d9488" name="Flatfoot (FFP)" />
                  <Bar dataKey="FFPOP" stackId="a" fill="#f59e0b" name="Push-off (FFPOP)" />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* Gait Cycle Timeline & Cycle Table */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Segmented Gait Cycles ({gait.cycles.length} total · {validCycles.length} valid)
            </h2>
            <p className="text-xs text-slate-500">
              Cycle defined from consecutive ipsilateral initial foot contacts (IFC → next IFC).
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2.5 pr-3">Side / #</th>
                <th className="py-2.5 px-3 text-right">Start–End (s)</th>
                <th className="py-2.5 px-3 text-right">Cycle (s)</th>
                <th className="py-2.5 px-3 text-right">Stance (s / %)</th>
                <th className="py-2.5 px-3 text-right">Swing (s / %)</th>
                <th className="py-2.5 px-3 text-right">Knee ROM (°)</th>
                <th className="py-2.5 px-3">Event Model</th>
                <th className="py-2.5 pl-3 text-right">Confidence / Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {gait.cycles.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center font-sans text-slate-400">
                    No complete gait cycles detected in this recording.
                  </td>
                </tr>
              ) : (
                gait.cycles.map((c) => (
                  <tr key={`${c.side}-${c.cycleIndex}`} className="hover:bg-slate-50">
                    <td className="py-2 pr-3 font-sans font-medium text-slate-900 capitalize">
                      {c.side} #{c.cycleIndex}
                    </td>
                    <td className="py-2 px-3 text-right text-slate-600">
                      {c.startTimeS.toFixed(2)} – {c.endTimeS.toFixed(2)}
                    </td>
                    <td className="py-2 px-3 text-right text-slate-900">{c.durationS.toFixed(2)}</td>
                    <td className="py-2 px-3 text-right text-slate-800">
                      {c.stanceDurationS.toFixed(2)} s ({c.stancePct.toFixed(1)}%)
                    </td>
                    <td className="py-2 px-3 text-right text-slate-800">
                      {c.swingDurationS.toFixed(2)} s ({c.swingPct.toFixed(1)}%)
                    </td>
                    <td className="py-2 px-3 text-right text-slate-900">
                      {c.kneeRomDeg !== null ? `${c.kneeRomDeg.toFixed(1)}°` : '—'}
                    </td>
                    <td className="py-2 px-3 font-sans text-slate-600">
                      {c.eventModel === 'FULL_5_EVENT' ? '5-event FSR' : '2-event reduced'}
                    </td>
                    <td className="py-2 pl-3 text-right font-sans">
                      <span className={c.valid ? 'text-teal-700 font-medium' : 'text-amber-700'}>
                        {Math.round(c.confidence * 100)}% · {c.valid ? 'Valid' : 'Flagged'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
