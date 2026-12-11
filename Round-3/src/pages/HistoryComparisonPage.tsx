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
import {
  Download,
  FileSpreadsheet,
  GitCompare,
  Printer,
  RefreshCw,
  Star,
  Trash2,
  Upload
} from 'lucide-react';
import type {
  ProtocolType,
  SessionComparisonResult,
  SessionRecord
} from '../types/kneesense';
import { QualityText } from '../components/ScientificUi';

export function HistoryComparisonPage({
  sessions,
  activeSessionId,
  onSelectSession,
  onSessionsChanged
}: {
  sessions: SessionRecord[];
  activeSessionId: string | null;
  onSelectSession: (s: SessionRecord) => void;
  onSessionsChanged: () => Promise<void>;
}) {
  const [participantFilter, setParticipantFilter] = useState('');
  const [protocolFilter, setProtocolFilter] = useState<string>('all');

  const [baselineId, setBaselineId] = useState<string>(() => {
    const base = sessions.find((s) => s.isBaseline && s.protocol === 'normal_walking');
    return base?.id ?? sessions[0]?.id ?? '';
  });
  const [followupId, setFollowupId] = useState<string>(() => {
    const fu = sessions.find((s) => !s.isBaseline && s.protocol === 'normal_walking');
    return fu?.id ?? sessions[1]?.id ?? sessions[0]?.id ?? '';
  });
  const [comparison, setComparison] = useState<SessionComparisonResult | null>(null);
  const [comparing, setComparing] = useState(false);

  // CSV Import state
  const [importParticipant, setImportParticipant] = useState('SUBJ-CSV-01');
  const [importProtocol, setImportProtocol] = useState<ProtocolType>('normal_walking');
  const [importDistance, setImportDistance] = useState('10');
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [reprocessingId, setReprocessingId] = useState<string | null>(null);

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (
        participantFilter.trim() &&
        !s.participantId.toLowerCase().includes(participantFilter.trim().toLowerCase())
      ) {
        return false;
      }
      if (protocolFilter !== 'all' && s.protocol !== protocolFilter) {
        return false;
      }
      return true;
    });
  }, [sessions, participantFilter, protocolFilter]);

  // Longitudinal trend points for matching protocol
  const trendData = useMemo(() => {
    const proto = protocolFilter === 'all' ? 'normal_walking' : protocolFilter;
    return filteredSessions
      .filter((s) => s.protocol === proto)
      .slice()
      .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime())
      .map((s) => ({
        date: s.recordedAt.slice(0, 10),
        sessionId: s.id,
        leftRom: s.processed.kneeKinematics.left.romDeg,
        rightRom: s.processed.kneeKinematics.right.romDeg,
        cadence: s.processed.gait.cadenceSpm
      }));
  }, [filteredSessions, protocolFilter]);

  const runComparison = async () => {
    if (!baselineId || !followupId) return;
    setComparing(true);
    try {
      const resp = await fetch(
        `/api/compare?baselineId=${encodeURIComponent(baselineId)}&followupId=${encodeURIComponent(followupId)}`
      );
      const data = await resp.json();
      if (resp.ok) {
        setComparison(data.comparison);
      }
    } finally {
      setComparing(false);
    }
  };

  const handleCsvUpload = async (file: File) => {
    setImporting(true);
    setImportMessage(null);
    try {
      const csvText = await file.text();
      const resp = await fetch('/api/sessions/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          csvText,
          participantId: importParticipant,
          protocol: importProtocol,
          referenceDistanceM: Number(importDistance) > 0 ? Number(importDistance) : null,
          notes: `Imported from ${file.name}`
        })
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'CSV import failed');
      }
      setImportMessage(
        `Imported ${file.name} → ${data.session.id} (${data.parseSummary.detectedDevices.join(', ')}; ${data.parseSummary.rowCount} rows; Quality: ${data.session.processed.qualityReport.overallStatus})`
      );
      await onSessionsChanged();
      onSelectSession(data.session);
    } catch (err) {
      setImportMessage(`Import error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImporting(false);
    }
  };

  const handleSetBaseline = async (id: string) => {
    await fetch(`/api/sessions/${encodeURIComponent(id)}/baseline`, { method: 'POST' });
    await onSessionsChanged();
  };

  const handleReprocess = async (id: string) => {
    setReprocessingId(id);
    try {
      const resp = await fetch(`/api/sessions/${encodeURIComponent(id)}/reprocess`, {
        method: 'POST'
      });
      if (resp.ok) {
        const data = await resp.json();
        await onSessionsChanged();
        if (activeSessionId === id) onSelectSession(data.session);
      }
    } finally {
      setReprocessingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    await fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await onSessionsChanged();
  };

  const beforeAfterChartData = useMemo(() => {
    if (!comparison || !comparison.compatible) return [];
    return comparison.deltas
      .filter((d) => d.baselineValue !== null && d.followupValue !== null && ['deg', 'steps/min', '%'].includes(d.unit))
      .slice(0, 6)
      .map((d) => ({
        metric: d.metric.replace(' Proportion', ''),
        Baseline: d.baselineValue,
        FollowUp: d.followupValue
      }));
  }, [comparison]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">
            Session History, CSV Archive & Longitudinal Comparison
          </h1>
          <p className="text-xs text-slate-500">
            Local SQLite archive preserving original raw CSVs separately from processed outputs for non-destructive reprocessing.
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="no-print inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
        >
          <Printer className="w-3.5 h-3.5" />
          Print Research Report
        </button>
      </div>

      {/* Offline KneeSense CSV Importer */}
      <div className="no-print bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Import Recorded KneeSense CSV</h2>
            <p className="text-xs text-slate-500">
              Supports 2-node prototype logs (KS_THIGH / KS_SHANK) and 4-node bilateral + FSR CSV files (host_time_s, device, device_t_ms, ax_ms2...gz_dps).
            </p>
          </div>
          <FileSpreadsheet className="w-4 h-4 text-slate-400" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">Participant ID</label>
            <input
              type="text"
              value={importParticipant}
              onChange={(e) => setImportParticipant(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">Protocol</label>
            <select
              value={importProtocol}
              onChange={(e) => setImportProtocol(e.target.value as ProtocolType)}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="normal_walking">Normal Walking</option>
              <option value="sit_to_stand">Sit-to-Stand</option>
              <option value="knee_flexion">Knee Flexion</option>
              <option value="knee_extension">Knee Extension</option>
              <option value="stationary_calibration">Stationary Calibration</option>
              <option value="free_movement">Free Movement</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              Walkway Distance (m, optional)
            </label>
            <input
              type="number"
              step="0.5"
              value={importDistance}
              onChange={(e) => setImportDistance(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <label className="inline-flex w-full items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-md cursor-pointer transition-colors">
              <Upload className="w-3.5 h-3.5" />
              {importing ? 'Importing...' : 'Choose CSV File'}
              <input
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                disabled={importing}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleCsvUpload(file);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>
        {importMessage && (
          <div className="text-xs bg-slate-50 border border-slate-200 rounded px-3 py-2 text-slate-700 font-mono">
            {importMessage}
          </div>
        )}
      </div>

      {/* Stored Sessions Table */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Stored Research Sessions ({filteredSessions.length})
          </h2>
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder="Filter participant ID..."
              value={participantFilter}
              onChange={(e) => setParticipantFilter(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-md w-44"
            />
            <select
              value={protocolFilter}
              onChange={(e) => setProtocolFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="all">All Protocols</option>
              <option value="normal_walking">Normal Walking</option>
              <option value="sit_to_stand">Sit-to-Stand</option>
              <option value="knee_flexion">Knee Flexion</option>
              <option value="knee_extension">Knee Extension</option>
              <option value="stationary_calibration">Stationary</option>
              <option value="free_movement">Free Movement</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2 pr-3">Session / Participant</th>
                <th className="py-2 px-3">Date & Protocol</th>
                <th className="py-2 px-3 text-right">L / R ROM (°)</th>
                <th className="py-2 px-3 text-right">Cadence</th>
                <th className="py-2 px-3">Quality</th>
                <th className="py-2 px-3">Source</th>
                <th className="py-2 pl-3 text-right no-print">Actions & Exports</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredSessions.map((s) => {
                const isActive = s.id === activeSessionId;
                return (
                  <tr
                    key={s.id}
                    className={`transition-colors ${isActive ? 'bg-sky-50/60' : 'hover:bg-slate-50'}`}
                  >
                    <td className="py-2.5 pr-3">
                      <button
                        type="button"
                        onClick={() => onSelectSession(s)}
                        className="text-left group"
                      >
                        <div className="font-mono font-semibold text-slate-900 group-hover:text-sky-700 flex items-center gap-1.5">
                          <span>{s.id}</span>
                          {s.isBaseline && (
                            <span className="text-[10px] font-sans font-semibold text-teal-700">
                              ★ Baseline
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500">{s.participantId}</div>
                      </button>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="text-slate-800 capitalize">{s.protocol.replace(/_/g, ' ')}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {new Date(s.recordedAt).toLocaleDateString()} · {s.processed.durationS.toFixed(1)}s
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900">
                      {s.processed.kneeKinematics.left.romDeg?.toFixed(1) ?? '—'} /{' '}
                      {s.processed.kneeKinematics.right.romDeg?.toFixed(1) ?? '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">
                      {s.processed.gait.cadenceSpm !== null
                        ? `${s.processed.gait.cadenceSpm.toFixed(1)} spm`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-3">
                      <QualityText status={s.processed.qualityReport.overallStatus} compact />
                    </td>
                    <td className="py-2.5 px-3 text-[11px] font-mono text-slate-600">
                      {s.sourceMode === 'SIMULATED_DEMO'
                        ? 'DEMO'
                        : s.sourceMode === 'CSV_IMPORT'
                          ? 'CSV'
                          : 'BLE'}
                    </td>
                    <td className="py-2.5 pl-3 text-right no-print">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          title="Set as Personal Baseline"
                          onClick={() => handleSetBaseline(s.id)}
                          className={`p-1.5 rounded border text-slate-600 hover:bg-slate-100 ${
                            s.isBaseline ? 'border-teal-300 text-teal-700' : 'border-slate-200'
                          }`}
                        >
                          <Star className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Reprocess from original raw CSV"
                          disabled={reprocessingId === s.id}
                          onClick={() => handleReprocess(s.id)}
                          className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${reprocessingId === s.id ? 'animate-spin' : ''}`}
                          />
                        </button>
                        <a
                          href={`/api/sessions/${encodeURIComponent(s.id)}/export/raw-csv`}
                          title="Download Original Raw CSV"
                          className="px-2 py-1 text-[11px] font-mono border border-slate-200 rounded text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1"
                        >
                          <Download className="w-3 h-3" />
                          Raw
                        </a>
                        <a
                          href={`/api/sessions/${encodeURIComponent(s.id)}/export/processed-csv`}
                          title="Download Processed Kinematics CSV"
                          className="px-2 py-1 text-[11px] font-mono border border-slate-200 rounded text-slate-700 hover:bg-slate-100"
                        >
                          Proc
                        </a>
                        <a
                          href={`/api/sessions/${encodeURIComponent(s.id)}/export/json`}
                          title="Download Complete Session JSON"
                          className="px-2 py-1 text-[11px] font-mono border border-slate-200 rounded text-slate-700 hover:bg-slate-100"
                        >
                          JSON
                        </a>
                        <button
                          type="button"
                          title="Delete Session"
                          onClick={() => handleDelete(s.id)}
                          className="p-1.5 rounded border border-slate-200 text-slate-500 hover:text-red-700 hover:border-red-200"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Within-Subject Personal Baseline Comparison */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Within-Subject Personal Baseline Comparison
            </h2>
            <p className="text-xs text-slate-500">
              Compare equivalent protocols only. Reports measured absolute and percentage changes — never clinical diagnosis.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 no-print">
            <select
              value={baselineId}
              onChange={(e) => setBaselineId(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
            >
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  Base: {s.id} ({s.protocol})
                </option>
              ))}
            </select>
            <select
              value={followupId}
              onChange={(e) => setFollowupId(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
            >
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  Follow-up: {s.id} ({s.protocol})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={runComparison}
              disabled={comparing || !baselineId || !followupId}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-md transition-colors"
            >
              <GitCompare className="w-3.5 h-3.5" />
              {comparing ? 'Comparing...' : 'Run Comparison'}
            </button>
          </div>
        </div>

        {comparison && !comparison.compatible && (
          <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-3">
            {comparison.incompatibilityReason}
          </div>
        )}

        {comparison && comparison.compatible && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-7 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-2">Metric</th>
                      <th className="py-2 px-2 text-right">Baseline</th>
                      <th className="py-2 px-2 text-right">Follow-Up</th>
                      <th className="py-2 px-2 text-right">Change (Δ)</th>
                      <th className="py-2 pl-2 text-right">Relative (%)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {comparison.deltas.map((d) => (
                      <tr key={d.metric}>
                        <td className="py-2 pr-2 font-sans font-medium text-slate-800">
                          {d.metric} <span className="text-slate-400">({d.unit})</span>
                        </td>
                        <td className="py-2 px-2 text-right text-slate-600">
                          {d.baselineValue !== null ? d.baselineValue.toFixed(2) : '—'}
                        </td>
                        <td className="py-2 px-2 text-right text-slate-900">
                          {d.followupValue !== null ? d.followupValue.toFixed(2) : '—'}
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-semibold ${
                            d.absoluteDelta === null
                              ? 'text-slate-400'
                              : d.absoluteDelta > 0
                                ? 'text-teal-700'
                                : d.absoluteDelta < 0
                                  ? 'text-amber-700'
                                  : 'text-slate-600'
                          }`}
                        >
                          {d.absoluteDelta !== null
                            ? `${d.absoluteDelta >= 0 ? '+' : ''}${d.absoluteDelta.toFixed(2)}`
                            : '—'}
                        </td>
                        <td className="py-2 pl-2 text-right text-slate-700">
                          {d.percentDelta !== null
                            ? `${d.percentDelta >= 0 ? '+' : ''}${d.percentDelta.toFixed(1)}%`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="lg:col-span-5 h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={beforeAfterChartData} margin={{ top: 8, right: 12, left: 0, bottom: 20 }}>
                    <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                    <XAxis dataKey="metric" tick={{ fontSize: 10 }} angle={-15} textAnchor="end" interval={0} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar dataKey="Baseline" fill="#94a3b8" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="FollowUp" fill="#0284c7" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {comparison.insights.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                {comparison.insights.map((ins) => (
                  <div key={ins.id} className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-1">
                    <div className="flex items-center justify-between text-xs font-semibold text-slate-900">
                      <span>{ins.title}</span>
                      <span className="font-mono text-sky-700">{ins.magnitudeText}</span>
                    </div>
                    <p className="text-xs text-slate-600">{ins.whatChanged}</p>
                    <p className="text-[11px] text-slate-500 italic">{ins.limitations}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Longitudinal Trend Chart */}
      {trendData.length >= 2 && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Longitudinal Trend Across Repeated Sessions
            </h2>
            <p className="text-xs text-slate-500">
              Tracking bilateral knee ROM (deg) and cadence across same-protocol dates.
            </p>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trendData} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Line type="monotone" dataKey="leftRom" name="Left Knee ROM (°)" stroke="#0284c7" strokeWidth={2} />
                <Line type="monotone" dataKey="rightRom" name="Right Knee ROM (°)" stroke="#0d9488" strokeWidth={2} />
                <Line type="monotone" dataKey="cadence" name="Cadence (steps/min)" stroke="#d97706" strokeWidth={1.8} strokeDasharray="4 2" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
    </div>
  );
}
