import React, { useState } from 'react';
import { HelpCircle } from 'lucide-react';
import {
  METRIC_GLOSSARY,
  type FsrChannelSummary,
  type FsrLocation,
  type QualityStatus,
  type ValidationStatus
} from '../types/kneesense';

export function QualityText({
  status,
  compact = false
}: {
  status: QualityStatus;
  compact?: boolean;
}) {
  if (status === 'COMPLETE') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 whitespace-nowrap">
        <span aria-hidden="true">●</span>
        <span>{compact ? 'Complete' : 'Complete'}</span>
      </span>
    );
  }
  if (status === 'REPEAT_REQUIRED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
        <span aria-hidden="true">▲</span>
        <span>{compact ? 'Repeat' : 'Repeat Required'}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
      <span aria-hidden="true">✖</span>
      <span>Withheld</span>
    </span>
  );
}

export function ValidationLabel({ status }: { status: ValidationStatus }) {
  const map: Record<ValidationStatus, { label: string; cls: string }> = {
    REFERENCE_VALIDATED: { label: 'Reference-validated', cls: 'text-teal-700' },
    VERIFIED_SYNTHETIC: { label: 'Synthetic-verified', cls: 'text-sky-700' },
    UNVALIDATED_ESTIMATE: { label: 'IMU-derived estimate (unvalidated)', cls: 'text-slate-500' },
    EXPERIMENTAL: { label: 'Experimental (unvalidated)', cls: 'text-amber-700' }
  };
  const info = map[status];
  return <span className={`text-xs ${info.cls}`}>{info.label}</span>;
}

export function MetricTooltip({ glossaryKey }: { glossaryKey: keyof typeof METRIC_GLOSSARY | string }) {
  const [open, setOpen] = useState(false);
  const entry = METRIC_GLOSSARY[glossaryKey];
  if (!entry) return null;

  return (
    <span className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        aria-label={`Explain ${entry.name}`}
        className="text-slate-400 hover:text-sky-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded p-0.5 transition-colors"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div
          role="tooltip"
          className="absolute z-40 left-0 top-6 w-72 bg-white border border-slate-200 rounded-md shadow-lg p-3 text-left text-xs text-slate-700 space-y-1.5"
        >
          <div className="font-semibold text-slate-900">{entry.name}</div>
          <p className="leading-relaxed text-slate-600">{entry.definition}</p>
          <div className="font-mono text-[11px] bg-slate-50 border border-slate-200 rounded px-2 py-1 text-slate-800">
            {entry.formula}
          </div>
          <div className="text-[11px] text-slate-500">
            <span className="font-medium text-slate-700">Unit:</span> {entry.unit} ·{' '}
            <span className="font-medium text-slate-700">Source:</span> {entry.source}
          </div>
          <div className="text-[11px] text-amber-800 bg-amber-50/70 rounded px-2 py-1">
            {entry.caution}
          </div>
        </div>
      )}
    </span>
  );
}

export function KpiBlock({
  label,
  value,
  unit,
  subtext,
  glossaryKey,
  qualityStatus
}: {
  label: string;
  value: string;
  unit?: string;
  subtext?: string;
  glossaryKey?: string;
  qualityStatus?: QualityStatus;
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col justify-between gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
          <span>{label}</span>
          {glossaryKey && <MetricTooltip glossaryKey={glossaryKey} />}
        </div>
        {qualityStatus && <QualityText status={qualityStatus} compact />}
      </div>
      <div className="flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
          {value}
        </span>
        {unit && <span className="text-xs font-mono text-slate-500">{unit}</span>}
      </div>
      {subtext && <div className="text-xs text-slate-500 truncate">{subtext}</div>}
    </div>
  );
}

/**
 * Interactive sagittal-plane lower-limb kinematic diagram.
 * Renders thigh and shank segment links directly from IMU pitch & relative flexion angles.
 */
export function LowerLimbVisualizer({
  leftFlexionDeg,
  rightFlexionDeg,
  leftThighPitchDeg,
  rightThighPitchDeg
}: {
  leftFlexionDeg: number | null;
  rightFlexionDeg: number | null;
  leftThighPitchDeg: number | null;
  rightThighPitchDeg: number | null;
}) {
  const renderLeg = (
    cx: number,
    sideLabel: string,
    flexDeg: number | null,
    thighPitch: number | null,
    color: string
  ) => {
    const hipX = cx;
    const hipY = 34;
    const thighLen = 78;
    const shankLen = 78;

    const available = flexDeg !== null;
    const tRad = ((thighPitch ?? 0) * Math.PI) / 180;
    const kRad = ((flexDeg ?? 0) * Math.PI) / 180;

    // Positive thigh pitch swings forward (+x); positive knee flexion bends shank backward (-x)
    const kneeX = hipX + thighLen * Math.sin(tRad);
    const kneeY = hipY + thighLen * Math.cos(tRad);

    const shankWorldRad = tRad - kRad;
    const ankleX = kneeX + shankLen * Math.sin(shankWorldRad);
    const ankleY = kneeY + shankLen * Math.cos(shankWorldRad);

    const footX = ankleX + 24 * Math.cos(shankWorldRad);
    const footY = ankleY - 24 * Math.sin(shankWorldRad);

    return (
      <g key={sideLabel}>
        <text x={cx} y={16} textAnchor="middle" className="fill-slate-500 text-[11px] font-medium">
          {sideLabel}
        </text>
        {/* Vertical plumb line */}
        <line
          x1={hipX}
          y1={hipY}
          x2={hipX}
          y2={hipY + thighLen + shankLen + 10}
          stroke="#e2e8f0"
          strokeDasharray="3 3"
          strokeWidth={1}
        />
        {available ? (
          <>
            {/* Thigh segment */}
            <line
              x1={hipX}
              y1={hipY}
              x2={kneeX}
              y2={kneeY}
              stroke={color}
              strokeWidth={5}
              strokeLinecap="round"
            />
            {/* Shank segment */}
            <line
              x1={kneeX}
              y1={kneeY}
              x2={ankleX}
              y2={ankleY}
              stroke={color}
              strokeOpacity={0.78}
              strokeWidth={4.5}
              strokeLinecap="round"
            />
            {/* Foot */}
            <line
              x1={ankleX}
              y1={ankleY}
              x2={footX}
              y2={footY}
              stroke="#334155"
              strokeWidth={3.5}
              strokeLinecap="round"
            />
            {/* Thigh IMU marker */}
            <rect
              x={(hipX + kneeX) / 2 - 5}
              y={(hipY + kneeY) / 2 - 5}
              width={10}
              height={10}
              rx={2}
              fill="#ffffff"
              stroke={color}
              strokeWidth={1.8}
            />
            {/* Shank IMU marker */}
            <rect
              x={(kneeX + ankleX) / 2 - 5}
              y={(kneeY + ankleY) / 2 - 5}
              width={10}
              height={10}
              rx={2}
              fill="#ffffff"
              stroke={color}
              strokeWidth={1.8}
            />
            {/* Joints */}
            <circle cx={hipX} cy={hipY} r={4} fill="#0f172a" />
            <circle cx={kneeX} cy={kneeY} r={5.5} fill="#ffffff" stroke={color} strokeWidth={2.5} />
            <circle cx={ankleX} cy={ankleY} r={3.5} fill="#475569" />
            <text
              x={kneeX + 12}
              y={kneeY + 4}
              className="fill-slate-900 text-[12px] font-mono font-semibold"
            >
              {flexDeg.toFixed(1)}°
            </text>
          </>
        ) : (
          <text x={cx} y={115} textAnchor="middle" className="fill-slate-400 text-[11px]">
            No valid IMU pair
          </text>
        )}
      </g>
    );
  };

  return (
    <svg
      viewBox="0 0 340 225"
      className="w-full h-56 bg-slate-50/70 border border-slate-200 rounded-lg"
      role="img"
      aria-label="Sagittal lower-limb kinematic diagram"
    >
      {renderLeg(95, 'Left Leg (Sagittal)', leftFlexionDeg, leftThighPitchDeg, '#0284c7')}
      <line x1={170} y1={24} x2={170} y2={208} stroke="#e2e8f0" strokeWidth={1} />
      {renderLeg(245, 'Right Leg (Sagittal)', rightFlexionDeg, rightThighPitchDeg, '#0d9488')}
      <text x={170} y={217} textAnchor="middle" className="fill-slate-400 text-[10px]">
        IMU-derived sagittal estimate · Neutral standing = 0°
      </text>
    </svg>
  );
}

const FOOT_COORDS: Record<FsrLocation, { x: number; y: number }> = {
  toe: { x: 52, y: 34 },
  first_metatarsal: { x: 48, y: 66 },
  forefoot: { x: 64, y: 74 },
  metatarsal_2_3: { x: 65, y: 70 },
  metatarsal_4_5: { x: 82, y: 82 },
  medial_midfoot: { x: 52, y: 122 },
  midfoot: { x: 64, y: 124 },
  lateral_midfoot: { x: 78, y: 128 },
  medial_heel: { x: 55, y: 184 },
  heel: { x: 64, y: 186 },
  lateral_heel: { x: 75, y: 184 },
  unassigned: { x: 64, y: 124 }
};

/**
 * Hardware-honest foot sensor map.
 * Displays ONLY physically configured and active FSR sensor channels at their assigned positions.
 * Never fabricates a full-foot heatmap when only 1–4 discrete channels are installed.
 */
export function FootSensorMap({
  channels,
  liveValues
}: {
  channels: FsrChannelSummary[];
  liveValues?: Record<string, number>;
}) {
  const renderFoot = (side: 'left' | 'right', offsetX: number) => {
    const footChannels = channels.filter((c) => c.foot === side);
    const mirror = side === 'left';

    return (
      <g transform={`translate(${offsetX}, 0)`}>
        <text x={65} y={16} textAnchor="middle" className="fill-slate-600 text-[11px] font-medium">
          {side === 'left' ? 'Left Foot' : 'Right Foot'} ({footChannels.length} ch)
        </text>
        {/* Clean anatomical sole outline */}
        <path
          d={
            mirror
              ? 'M 46 28 C 36 32, 34 62, 38 92 C 42 122, 40 156, 46 184 C 50 202, 78 202, 82 184 C 86 162, 84 134, 88 106 C 94 74, 90 36, 68 26 C 60 22, 52 24, 46 28 Z'
              : 'M 84 28 C 94 32, 96 62, 92 92 C 88 122, 90 156, 84 184 C 80 202, 52 202, 48 184 C 44 162, 46 134, 42 106 C 36 74, 40 36, 62 26 C 70 22, 78 24, 84 28 Z'
          }
          fill="#ffffff"
          stroke="#cbd5e1"
          strokeWidth={1.6}
        />

        {footChannels.length === 0 && (
          <text x={65} y={118} textAnchor="middle" className="fill-slate-400 text-[10px]">
            No FSR installed
          </text>
        )}

        {footChannels.map((ch) => {
          const base = FOOT_COORDS[ch.location] ?? FOOT_COORDS.midfoot;
          const cx = mirror ? 130 - base.x : base.x;
          const cy = base.y;
          const val = liveValues
            ? liveValues[ch.channelId] ?? 0
            : ch.calibrated
              ? ch.peakForceN ?? 0
              : ch.rawPeakV;
          const norm = ch.calibrated ? Math.min(1, val / 550) : Math.min(1, val / 3.0);
          const fill =
            ch.healthStatus === 'SATURATED' || ch.healthStatus === 'FLATLINE'
              ? '#dc2626'
              : norm > 0.65
                ? '#0284c7'
                : norm > 0.25
                  ? '#0d9488'
                  : '#94a3b8';

          return (
            <g key={ch.channelId}>
              <circle
                cx={cx}
                cy={cy}
                r={13 + norm * 5}
                fill={fill}
                fillOpacity={0.18 + norm * 0.35}
                stroke={fill}
                strokeWidth={1.8}
              />
              <text
                x={cx}
                y={cy - 1}
                textAnchor="middle"
                className="fill-slate-900 text-[9px] font-mono font-semibold"
              >
                {ch.channelId.replace('FSR_', 'C')}
              </text>
              <text
                x={cx}
                y={cy + 9}
                textAnchor="middle"
                className="fill-slate-700 text-[8.5px] font-mono"
              >
                {ch.calibrated ? `${val.toFixed(0)}N` : `${val.toFixed(1)}V`}
              </text>
            </g>
          );
        })}
      </g>
    );
  };

  return (
    <svg
      viewBox="0 0 300 220"
      className="w-full h-60 bg-slate-50/70 border border-slate-200 rounded-lg"
      role="img"
      aria-label="Configured plantar FSR channel placement map"
    >
      {renderFoot('left', 10)}
      {renderFoot('right', 160)}
      <text x={150} y={214} textAnchor="middle" className="fill-slate-400 text-[9.5px]">
        Discrete sensor map · Displays only configured physical FSR channels
      </text>
    </svg>
  );
}
