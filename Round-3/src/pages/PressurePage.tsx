import React, { useMemo, useState } from 'react';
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
import { FootSensorMap, KpiBlock, QualityText } from '../components/ScientificUi';

const CHANNEL_COLORS = ['#0284c7', '#0d9488', '#d97706', '#6366f1', '#ec4899', '#14b8a6', '#f97316', '#475569'];

export function PressurePage({ session }: { session: SessionRecord | null }) {
  const [filterMode, setFilterMode] = useState<'both' | 'filtered' | 'raw'>('filtered');

  const pressure = session?.processed.pressure;

  const waveformChartData = useMemo(() => {
    if (!pressure) return [];
    return pressure.waveforms.map((w) => {
      const row: Record<string, number> = { t: w.t };
      for (const ch of pressure.channels) {
        row[`${ch.channelId}_raw`] = w.raw[ch.channelId] ?? 0;
        row[`${ch.channelId}_flt`] = w.filtered[ch.channelId] ?? 0;
      }
      return row;
    });
  }, [pressure]);

  if (!session || !pressure) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
        Select or record a session with configured FSR channels to inspect plantar load distribution.
      </div>
    );
  }

  if (!pressure.available) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 space-y-3">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-semibold text-slate-900">Plantar Pressure & Load Analysis</h1>
          <QualityText status="WITHHELD" />
        </div>
        <p className="text-sm text-slate-600">
          No FSR channel readings were recorded in this session ({pressure.configuredChannelCount} channels currently configured).
          Unavailable pressure measurements are withheld rather than displayed as zero.
        </p>
        <p className="text-xs text-slate-500">{pressure.disclaimer}</p>
      </div>
    );
  }

  const contributionData = pressure.channels.map((ch) => ({
    name: ch.label,
    contributionPct: ch.relativeContributionPct ?? 0,
    peakForceN: ch.peakForceN ?? 0,
    impulseNs: ch.impulseNs ?? 0
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">
            Plantar Load & Pressure Distribution Analysis
          </h1>
          <p className="text-xs text-slate-500">
            {pressure.configuredChannelCount} configured FSR channel(s) · {pressure.calibratedChannelCount}{' '}
            load-calibrated · Adaptive weighted sliding filter enabled
          </p>
        </div>
        <QualityText status={pressure.qualityStatus} />
      </div>

      {/* Top KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiBlock
          label="Active FSR Channels"
          value={`${pressure.channels.length}`}
          unit={`of ${pressure.configuredChannelCount}`}
          qualityStatus={pressure.qualityStatus}
          subtext={`${pressure.calibratedChannelCount} calibrated in Newtons`}
        />
        <KpiBlock
          label="Bilateral Load Symmetry"
          value={
            pressure.bilateralLoadSymmetryPct !== null
              ? pressure.bilateralLoadSymmetryPct.toFixed(1)
              : 'Unavailable'
          }
          unit={pressure.bilateralLoadSymmetryPct !== null ? '%' : undefined}
          subtext="100% = equal L/R total impulse"
        />
        <KpiBlock
          label="Heel / Forefoot Ratio (L | R)"
          value={
            pressure.heelVsForefootRatio.available
              ? `${pressure.heelVsForefootRatio.left?.toFixed(2) ?? '—'} | ${pressure.heelVsForefootRatio.right?.toFixed(2) ?? '—'}`
              : 'Unavailable'
          }
          subtext={pressure.heelVsForefootRatio.note}
        />
        <KpiBlock
          label="Medial / Lateral Ratio (L | R)"
          value={
            pressure.medialVsLateralRatio.available
              ? `${pressure.medialVsLateralRatio.left?.toFixed(2) ?? '—'} | ${pressure.medialVsLateralRatio.right?.toFixed(2) ?? '—'}`
              : 'Unavailable'
          }
          subtext={pressure.medialVsLateralRatio.note}
        />
      </div>

      {/* Foot Sensor Map + Channel Contribution Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Configured Physical FSR Sensor Layout
            </h2>
            <p className="text-xs text-slate-500">
              Peak value shown strictly at physically installed sensor coordinates (no synthetic heatmap interpolation).
            </p>
          </div>
          <FootSensorMap channels={pressure.channels} />
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Relative Channel Load Contribution (%)
            </h2>
            <p className="text-xs text-slate-500">
              Basis:{' '}
              {pressure.compatibleUnitsForContribution
                ? 'Calibrated trapezoidal force impulse (N·s) across all configured channels'
                : 'Raw voltage impulse (not all channels have compatible load calibrations)'}
            </p>
          </div>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={contributionData} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis unit="%" tick={{ fontSize: 11 }} />
                <Tooltip formatter={(v: unknown) => `${v}%`} />
                <Bar dataKey="contributionPct" name="Impulse Share (%)" fill="#0284c7" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Raw vs Adaptive Weighted Sliding Filter Waveform Comparison */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              FSR Force Waveforms — Raw vs. Adaptive Weighted Sliding Filter
            </h2>
            <p className="text-xs text-slate-500">
              Adaptive filtering suppresses flat-segment noise while preserving abrupt heel-contact edges and push-off peaks.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            {(['filtered', 'raw', 'both'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setFilterMode(m)}
                className={`px-3 py-1 text-xs font-medium rounded capitalize ${
                  filterMode === m ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {m === 'both' ? 'Overlay Both' : m}
              </button>
            ))}
          </div>
        </div>

        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={waveformChartData} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
              <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
              <XAxis dataKey="t" tick={{ fontSize: 11 }} label={{ value: 'Time (s)', position: 'insideBottom', offset: -4, fontSize: 11 }} />
              <YAxis
                tick={{ fontSize: 11 }}
                label={{
                  value: pressure.compatibleUnitsForContribution ? 'Force (N)' : 'Signal (N / V)',
                  angle: -90,
                  position: 'insideLeft',
                  fontSize: 11
                }}
              />
              <Tooltip contentStyle={{ fontSize: '12px' }} />
              <Legend wrapperStyle={{ fontSize: '11px' }} />
              {pressure.channels.map((ch, idx) => {
                const color = CHANNEL_COLORS[idx % CHANNEL_COLORS.length];
                return (
                  <React.Fragment key={ch.channelId}>
                    {(filterMode === 'filtered' || filterMode === 'both') && (
                      <Line
                        type="monotone"
                        dataKey={`${ch.channelId}_flt`}
                        name={`${ch.label} (Filtered ${ch.unit})`}
                        stroke={color}
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                      />
                    )}
                    {(filterMode === 'raw' || filterMode === 'both') && (
                      <Line
                        type="monotone"
                        dataKey={`${ch.channelId}_raw`}
                        name={`${ch.label} (Raw ${ch.unit})`}
                        stroke={color}
                        strokeOpacity={filterMode === 'both' ? 0.35 : 0.9}
                        strokeDasharray={filterMode === 'both' ? '4 2' : undefined}
                        strokeWidth={1.4}
                        dot={false}
                        isAnimationActive={false}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Per-Channel Scientific Metrics Table */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">Configured FSR Channel Metrics</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2 pr-3">Channel</th>
                <th className="py-2 px-3">Location</th>
                <th className="py-2 px-3 text-right">Raw Peak (V)</th>
                <th className="py-2 px-3 text-right">Peak Load (N)</th>
                <th className="py-2 px-3 text-right">Peak Pressure (kPa)</th>
                <th className="py-2 px-3 text-right">Impulse (N·s)</th>
                <th className="py-2 px-3 text-right">Share (%)</th>
                <th className="py-2 px-3 text-right">Contact (s)</th>
                <th className="py-2 pl-3 text-right">Health</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {pressure.channels.map((ch) => (
                <tr key={ch.channelId} className="hover:bg-slate-50">
                  <td className="py-2 pr-3 font-sans font-medium text-slate-900">
                    {ch.channelId} · {ch.label}
                  </td>
                  <td className="py-2 px-3 font-sans text-slate-600 capitalize">
                    {ch.foot} · {ch.location.replace(/_/g, ' ')}
                  </td>
                  <td className="py-2 px-3 text-right text-slate-700">{ch.rawPeakV.toFixed(3)}</td>
                  <td className="py-2 px-3 text-right text-slate-900">
                    {ch.peakForceN !== null ? ch.peakForceN.toFixed(1) : 'Uncalibrated'}
                  </td>
                  <td className="py-2 px-3 text-right text-slate-700">
                    {ch.peakPressureKpa !== null ? ch.peakPressureKpa.toFixed(1) : 'No area cal.'}
                  </td>
                  <td className="py-2 px-3 text-right text-slate-900">
                    {ch.impulseNs !== null ? ch.impulseNs.toFixed(1) : '—'}
                  </td>
                  <td className="py-2 px-3 text-right text-slate-800">
                    {ch.relativeContributionPct !== null ? `${ch.relativeContributionPct.toFixed(1)}%` : '—'}
                  </td>
                  <td className="py-2 px-3 text-right text-slate-700">
                    {ch.contactDurationS.toFixed(2)} ({ch.loadDurationPct.toFixed(0)}%)
                  </td>
                  <td className="py-2 pl-3 text-right font-sans">
                    <span
                      className={
                        ch.healthStatus === 'GOOD'
                          ? 'text-teal-700 font-medium'
                          : ch.healthStatus === 'UNCALIBRATED'
                            ? 'text-amber-700'
                            : 'text-red-700 font-medium'
                      }
                    >
                      {ch.healthStatus}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-slate-100/80 border border-slate-200 rounded-md p-3.5 text-xs text-slate-600">
        <span className="font-semibold text-slate-800">Biomechanical Scope Notice:</span>{' '}
        {pressure.disclaimer}
      </div>
    </div>
  );
}
