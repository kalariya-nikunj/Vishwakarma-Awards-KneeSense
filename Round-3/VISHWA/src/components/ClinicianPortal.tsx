import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Bluetooth,
  Download,
  FileSpreadsheet,
  FileText,
  GitCompare,
  Lock,
  LogOut,
  RefreshCw,
  Save,
  Sliders,
} from 'lucide-react';
import type {
  AssessmentComparison,
  AssessmentReport,
  CalibrationState,
  ClinicianSessionDetail,
  ProtocolId,
  ReferenceRangeRecord,
  SignalSamplePoint,
} from '../types/kneesense';
import {
  downloadAssessmentPdf,
  downloadRawCsv,
  fetchAssessmentComparison,
  fetchCalibrationState,
  fetchClinicianAssessments,
  fetchClinicianAuthStatus,
  fetchClinicianSessionDetail,
  fetchReferenceRanges,
  loginClinician,
  logoutClinician,
  saveReferenceRange,
  setupClinicianPasscode,
  updateCalibration,
} from '../lib/api';

type ClinicianTab = 'sessions' | 'ranges' | 'calibration' | 'comparisons';

interface ClinicianPortalProps {
  onExitToPatient: () => void;
}

const PROTOCOL_LABELS: Record<ProtocolId, string> = {
  comfortable_10m_walk: 'Comfortable 10 m Walk',
  fast_10m_walk: 'Fast-Paced 10 m Walk',
  timed_up_and_go: 'Timed Up & Go (TUG)',
  stair_ascent_descent: 'Stair Ascent & Descent',
};

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function WaveformChart({
  title,
  unit,
  samples,
  series,
  heelStrikesSec,
}: {
  title: string;
  unit: string;
  samples: SignalSamplePoint[];
  series: {
    key: keyof SignalSamplePoint;
    label: string;
    color: string;
    dashed?: boolean;
  }[];
  heelStrikesSec?: number[];
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (samples.length < 2) {
    return (
      <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 text-sm text-[#64748B]">
        No recorded sensor samples available for {title}.
      </div>
    );
  }

  const width = 760;
  const height = 210;
  const padL = 46;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const minT = samples[0].t;
  const maxT = Math.max(samples[samples.length - 1].t, minT + 0.1);

  let minV = Infinity;
  let maxV = -Infinity;
  for (const pt of samples) {
    for (const s of series) {
      const val = Number(pt[s.key]);
      if (val < minV) minV = val;
      if (val > maxV) maxV = val;
    }
  }
  if (!Number.isFinite(minV) || !Number.isFinite(maxV) || minV === maxV) {
    minV = 0;
    maxV = 100;
  } else {
    const pad = (maxV - minV) * 0.12;
    minV -= pad;
    maxV += pad;
  }

  const xOf = (t: number) => padL + ((t - minT) / (maxT - minT)) * plotW;
  const yOf = (v: number) => padT + plotH - ((v - minV) / (maxV - minV)) * plotH;

  const hoverSample = hoverIdx !== null ? samples[hoverIdx] : null;

  return (
    <div className="rounded-xl border border-[#E2E8F0] bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-3">
          <h3 className="font-display text-sm font-semibold text-[#0B1E38]">{title}</h3>
          <span className="font-mono text-xs text-[#64748B]">({unit})</span>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-[#475569]">
          {series.map((s) => (
            <span key={String(s.key)} className="inline-flex items-center gap-1.5">
              <span
                className="w-3 h-0.5 inline-block"
                style={{ backgroundColor: s.color }}
                aria-hidden="true"
              />
              {s.label}
              {hoverSample && (
                <span className="font-mono tabular-nums font-medium text-[#0B1E38]">
                  {Number(hoverSample[s.key]).toFixed(1)}
                </span>
              )}
            </span>
          ))}
          {hoverSample && (
            <span className="font-mono tabular-nums text-[#64748B]">
              t = {hoverSample.t.toFixed(2)}s
            </span>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto cursor-crosshair select-none"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * width;
          const clamped = Math.max(padL, Math.min(width - padR, relX));
          const frac = (clamped - padL) / plotW;
          const idx = Math.round(frac * (samples.length - 1));
          setHoverIdx(Math.max(0, Math.min(samples.length - 1, idx)));
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        {/* Horizontal gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const y = padT + frac * plotH;
          const labelVal = maxV - frac * (maxV - minV);
          return (
            <g key={frac}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="#E2E8F0"
                strokeWidth="1"
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="#64748B"
                fontFamily="IBM Plex Mono, monospace"
              >
                {labelVal.toFixed(0)}
              </text>
            </g>
          );
        })}

        {/* Heel-Strike markers */}
        {heelStrikesSec?.map((hs, idx) => {
          const x = xOf(hs);
          return (
            <line
              key={idx}
              x1={x}
              y1={padT}
              x2={x}
              y2={height - padB}
              stroke="#94A3B8"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
          );
        })}

        {/* Data lines */}
        {series.map((s) => {
          const pathData = samples
            .map((pt, idx) => {
              const x = xOf(pt.t).toFixed(1);
              const y = yOf(Number(pt[s.key])).toFixed(1);
              return `${idx === 0 ? 'M' : 'L'}${x},${y}`;
            })
            .join(' ');
          return (
            <path
              key={String(s.key)}
              d={pathData}
              fill="none"
              stroke={s.color}
              strokeWidth="1.75"
              strokeDasharray={s.dashed ? '4 3' : undefined}
            />
          );
        })}

        {/* Interactive crosshair */}
        {hoverSample && (
          <line
            x1={xOf(hoverSample.t)}
            y1={padT}
            x2={xOf(hoverSample.t)}
            y2={height - padB}
            stroke="#0B1E38"
            strokeWidth="1"
            opacity="0.4"
          />
        )}

        {/* Time axis labels */}
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const tVal = minT + frac * (maxT - minT);
          return (
            <text
              key={frac}
              x={padL + frac * plotW}
              y={height - 8}
              textAnchor="middle"
              fontSize="10"
              fill="#64748B"
              fontFamily="IBM Plex Mono, monospace"
            >
              {tVal.toFixed(1)}s
            </text>
          );
        })}
      </svg>
    </div>
  );
}

export default function ClinicianPortal({ onExitToPatient }: ClinicianPortalProps) {
  const [authStatus, setAuthStatus] = useState<{
    loading: boolean;
    configured: boolean;
    source: 'env' | 'claimed' | 'unclaimed';
  }>({ loading: true, configured: true, source: 'env' });

  // Session Bearer token kept strictly in React memory (never localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [confirmPasscodeInput, setConfirmPasscodeInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // Clinician workspace state
  const [activeTab, setActiveTab] = useState<ClinicianTab>('sessions');
  const [assessments, setAssessments] = useState<AssessmentReport[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sessionDetail, setSessionDetail] = useState<ClinicianSessionDetail | null>(null);
  const [calibration, setCalibration] = useState<CalibrationState | null>(null);
  const [referenceRanges, setReferenceRanges] = useState<ReferenceRangeRecord[]>([]);
  const [rangeProtocolFilter, setRangeProtocolFilter] =
    useState<ProtocolId>('comfortable_10m_walk');
  const [editingRangeId, setEditingRangeId] = useState<string | null>(null);
  const [rangeDraft, setRangeDraft] = useState<{
    lowerLimit: string;
    upperLimit: string;
    populationCriteria: string;
    scientificSource: string;
    version: string;
    approvedForPatient: boolean;
  } | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  // Comparison tab state
  const [compareProtocol, setCompareProtocol] =
    useState<ProtocolId>('comfortable_10m_walk');
  const [compareCurrentId, setCompareCurrentId] = useState<string>('');
  const [comparePreviousId, setComparePreviousId] = useState<string>('');
  const [comparisonData, setComparisonData] = useState<AssessmentComparison | null>(null);

  // Hardware BLE scan note
  const [bleNote, setBleNote] = useState<string | null>(null);
  const [walkTimeOverrideInput, setWalkTimeOverrideInput] = useState<string>('');

  useEffect(() => {
    fetchClinicianAuthStatus()
      .then((s) => setAuthStatus({ loading: false, ...s }))
      .catch(() =>
        setAuthStatus({ loading: false, configured: true, source: 'env' })
      );
  }, []);

  const loadWorkspaceData = useCallback(async (authToken: string) => {
    setWorkspaceError(null);
    try {
      const [sessionList, cal, ranges] = await Promise.all([
        fetchClinicianAssessments(authToken),
        fetchCalibrationState(authToken),
        fetchReferenceRanges(authToken),
      ]);
      setAssessments(sessionList);
      setCalibration(cal);
      setWalkTimeOverrideInput(
        cal.externalWalkTimeOverrideSec !== null
          ? String(cal.externalWalkTimeOverrideSec)
          : ''
      );
      setReferenceRanges(ranges);
      if (sessionList.length > 0) {
        setSelectedSessionId((prev) => prev ?? sessionList[0].id);
      }
    } catch (err) {
      setWorkspaceError(
        err instanceof Error ? err.message : 'Unable to load clinician workspace.'
      );
    }
  }, []);

  useEffect(() => {
    if (token) {
      loadWorkspaceData(token);
    }
  }, [token, loadWorkspaceData]);

  useEffect(() => {
    if (!token || !selectedSessionId) return;
    fetchClinicianSessionDetail(token, selectedSessionId)
      .then(setSessionDetail)
      .catch((err) =>
        setWorkspaceError(
          err instanceof Error ? err.message : 'Unable to load session waveforms.'
        )
      );
  }, [token, selectedSessionId]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      if (!authStatus.configured) {
        if (passcodeInput.trim().length < 6) {
          setAuthError('Passcode must be at least 6 characters.');
          setAuthSubmitting(false);
          return;
        }
        if (passcodeInput !== confirmPasscodeInput) {
          setAuthError('Passcodes do not match.');
          setAuthSubmitting(false);
          return;
        }
        const issuedToken = await setupClinicianPasscode(passcodeInput);
        setToken(issuedToken);
        setAuthStatus({ loading: false, configured: true, source: 'claimed' });
      } else {
        const issuedToken = await loginClinician(passcodeInput);
        setToken(issuedToken);
      }
      setPasscodeInput('');
      setConfirmPasscodeInput('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (token) {
      await logoutClinician(token).catch(() => {});
    }
    setToken(null);
    onExitToPatient();
  };

  const handleRunCalibration = async () => {
    if (!token) return;
    setStatusNotice(null);
    setWorkspaceError(null);
    try {
      const updated = await updateCalibration(token, { action: 'run_zero_calibration' });
      setCalibration(updated);
      setStatusNotice('Neutral-standing IMU zero-angle calibration completed.');
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Calibration failed.');
    }
  };

  const handleSaveHardwareSettings = async (
    nextIssue: CalibrationState['simulateQualityIssue']
  ) => {
    if (!token) return;
    setStatusNotice(null);
    setWorkspaceError(null);
    try {
      const parsedTime =
        walkTimeOverrideInput.trim() === '' ? null : Number(walkTimeOverrideInput.trim());
      if (parsedTime !== null && (!Number.isFinite(parsedTime) || parsedTime <= 1 || parsedTime >= 120)) {
        setWorkspaceError('External 10 m timing must be between 1 and 120 seconds, or blank for automatic timing gates.');
        return;
      }
      const updated = await updateCalibration(token, {
        externalWalkTimeOverrideSec: parsedTime,
        simulateQualityIssue: nextIssue,
      });
      setCalibration(updated);
      setStatusNotice('Acquisition & quality settings saved.');
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Could not update settings.');
    }
  };

  const handleBleDiscovery = async () => {
    const nav = navigator as Navigator & {
      bluetooth?: {
        requestDevice: (opts: { acceptAllDevices: boolean }) => Promise<{ name?: string; id: string }>;
      };
    };
    if (!nav.bluetooth) {
      setBleNote(
        'Web Bluetooth API is unavailable in this browser context. Using local KneeSense hardware bridge for dual IMU pods (KS-IMU-THIGH-01, KS-IMU-SHANK-02).'
      );
      return;
    }
    try {
      const device = await nav.bluetooth.requestDevice({ acceptAllDevices: true });
      setBleNote(`Paired BLE device: ${device.name || device.id}`);
    } catch {
      setBleNote('BLE scan cancelled. Dual IMU bridge remains active.');
    }
  };

  const startEditingRange = (r: ReferenceRangeRecord) => {
    setEditingRangeId(r.id);
    setRangeDraft({
      lowerLimit: r.lowerLimit === null ? '' : String(r.lowerLimit),
      upperLimit: r.upperLimit === null ? '' : String(r.upperLimit),
      populationCriteria: r.populationCriteria,
      scientificSource: r.scientificSource,
      version: r.version,
      approvedForPatient: r.approvedForPatient,
    });
  };

  const handleSaveRange = async (id: string) => {
    if (!token || !rangeDraft) return;
    setStatusNotice(null);
    setWorkspaceError(null);
    try {
      const updated = await saveReferenceRange(token, id, {
        lowerLimit: rangeDraft.lowerLimit.trim() === '' ? null : Number(rangeDraft.lowerLimit),
        upperLimit: rangeDraft.upperLimit.trim() === '' ? null : Number(rangeDraft.upperLimit),
        populationCriteria: rangeDraft.populationCriteria,
        scientificSource: rangeDraft.scientificSource,
        version: rangeDraft.version,
        approvedForPatient: rangeDraft.approvedForPatient,
      });
      setReferenceRanges((prev) => prev.map((r) => (r.id === id ? updated : r)));
      setEditingRangeId(null);
      setRangeDraft(null);
      setStatusNotice(`Updated reference range for ${updated.measurementName}.`);
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Unable to save reference range.');
    }
  };

  const protocolMatchingSessions = useMemo(
    () => assessments.filter((a) => a.protocolId === compareProtocol),
    [assessments, compareProtocol]
  );

  const handleRunComparison = async () => {
    if (!compareCurrentId || !comparePreviousId || compareCurrentId === comparePreviousId) {
      setWorkspaceError('Select two different assessments with the same protocol to compare.');
      return;
    }
    setWorkspaceError(null);
    try {
      const res = await fetchAssessmentComparison(compareCurrentId, comparePreviousId);
      setComparisonData(res);
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Comparison failed.');
    }
  };

  const handleExportJson = () => {
    if (!sessionDetail) return;
    const blob = new Blob([JSON.stringify(sessionDetail, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `KneeSense_Research_${sessionDetail.report.id}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ============================================================================
  // PROTECTED CLINICIAN AUTHENTICATION GATE
  // ============================================================================
  if (!token) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] text-[#0B1E38] flex flex-col">
        <header className="w-full max-w-5xl mx-auto px-6 py-6 flex items-center justify-between">
          <span className="font-display text-lg font-bold tracking-tight">
            KneeSense
          </span>
          <button
            type="button"
            onClick={onExitToPatient}
            className="inline-flex items-center gap-2 text-sm font-medium text-[#475569] hover:text-[#0B1E38] cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Return to Patient Mode
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center px-6 pb-16">
          <div className="w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-white p-8">
            <div className="w-11 h-11 rounded-xl bg-[#F1F5F9] flex items-center justify-center text-[#0B1E38] mb-5">
              <Lock className="w-5 h-5" />
            </div>

            <h1 className="font-display text-2xl font-bold text-[#0B1E38] mb-2">
              {authStatus.configured
                ? 'Clinician & Research Portal'
                : 'Set Up Clinician Passcode'}
            </h1>
            <p className="text-sm text-[#475569] mb-6 leading-relaxed">
              {authStatus.configured
                ? 'Enter the clinician passcode to access raw IMU/FSR waveforms, calibration controls, reference ranges, and research exports.'
                : 'Create a one-time clinician passcode (at least 6 characters) to protect research tools and reference range configuration.'}
            </p>

            {authError && (
              <div
                role="alert"
                className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900"
              >
                {authError}
              </div>
            )}

            <form onSubmit={handleAuthSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="clinician-passcode"
                  className="block text-xs font-medium text-[#475569] mb-1.5"
                >
                  {authStatus.configured ? 'Clinician Passcode' : 'New Clinician Passcode'}
                </label>
                <input
                  id="clinician-passcode"
                  type="password"
                  required
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3.5 py-2.5 text-sm text-[#0B1E38] focus:border-[#1D4ED8]"
                  placeholder="Enter passcode"
                  autoComplete="current-password"
                />
              </div>

              {!authStatus.configured && (
                <div>
                  <label
                    htmlFor="clinician-passcode-confirm"
                    className="block text-xs font-medium text-[#475569] mb-1.5"
                  >
                    Confirm Passcode
                  </label>
                  <input
                    id="clinician-passcode-confirm"
                    type="password"
                    required
                    value={confirmPasscodeInput}
                    onChange={(e) => setConfirmPasscodeInput(e.target.value)}
                    className="w-full rounded-lg border border-[#CBD5E1] px-3.5 py-2.5 text-sm text-[#0B1E38] focus:border-[#1D4ED8]"
                    placeholder="Re-enter passcode"
                    autoComplete="new-password"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authSubmitting || authStatus.loading}
                className="w-full bg-[#0B1E38] hover:bg-[#16325C] disabled:opacity-60 text-white font-display font-semibold text-sm py-3 rounded-lg transition-colors cursor-pointer"
              >
                {authSubmitting
                  ? 'Verifying...'
                  : authStatus.configured
                    ? 'Sign In to Clinician Mode'
                    : 'Claim Passcode & Enter'}
              </button>
            </form>
          </div>
        </main>
      </div>
    );
  }

  // ============================================================================
  // AUTHENTICATED CLINICIAN / RESEARCH WORKSPACE
  // ============================================================================
  const filteredRanges = referenceRanges.filter(
    (r) => r.protocolId === rangeProtocolFilter
  );

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0B1E38] flex flex-col">
      {/* Clean Top Bar (3-zone contract) */}
      <header className="bg-white border-b border-[#E2E8F0] px-6 py-4">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-8">
          <span className="font-display text-lg font-bold tracking-tight text-[#0B1E38] whitespace-nowrap shrink-0">
            KneeSense Clinician
          </span>

          <nav className="flex items-center gap-1 bg-[#F1F5F9] p-1 rounded-lg overflow-x-auto">
            {(
              [
                { id: 'sessions', label: 'Sessions & Signals', icon: Activity },
                { id: 'ranges', label: 'Reference Ranges', icon: Sliders },
                { id: 'calibration', label: 'Calibration & Sensors', icon: Bluetooth },
                { id: 'comparisons', label: 'Comparisons', icon: GitCompare },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-[#0B1E38] shadow-xs'
                      : 'text-[#475569] hover:text-[#0B1E38]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#0B1E38] border border-[#CBD5E1] rounded-lg hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Exit to Patient Mode
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-6 space-y-5">
        {statusNotice && (
          <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2.5 text-sm text-teal-900">
            {statusNotice}
          </div>
        )}
        {workspaceError && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
            {workspaceError}
          </div>
        )}

        {/* TAB 1: SESSIONS & RAW WAVEFORMS */}
        {activeTab === 'sessions' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Session History Sidebar */}
            <aside className="lg:col-span-4 rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
              <div className="px-4 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-[#0B1E38]">
                  Recorded Assessments ({assessments.length})
                </h2>
                <button
                  type="button"
                  onClick={() => loadWorkspaceData(token)}
                  className="p-1.5 text-[#64748B] hover:text-[#0B1E38] rounded-md cursor-pointer"
                  aria-label="Refresh sessions"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="divide-y divide-[#F1F5F9] max-h-[680px] overflow-y-auto">
                {assessments.map((a) => {
                  const selected = a.id === selectedSessionId;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => setSelectedSessionId(a.id)}
                      className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                        selected ? 'bg-[#EFF6FF]' : 'hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="font-medium text-sm text-[#0B1E38] truncate">
                          {a.protocolTitle}
                        </span>
                        <span
                          className={`text-xs font-mono ${
                            a.status === 'completed'
                              ? 'text-[#0F766E]'
                              : 'text-[#B45309]'
                          }`}
                        >
                          {a.status === 'completed' ? 'Valid' : 'Quality Flag'}
                        </span>
                      </div>
                      <div className="text-xs text-[#64748B] flex items-center gap-2 font-mono tabular-nums">
                        <span>{a.participantCode}</span>
                        <span>·</span>
                        <span>{formatDateTime(a.completedAt || a.startedAt)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Detailed Analysis & Waveforms */}
            <section className="lg:col-span-8 space-y-5">
              {sessionDetail ? (
                <>
                  {/* Session Header & Research Exports */}
                  <div className="rounded-xl border border-[#E2E8F0] bg-white p-5">
                    <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
                      <div>
                        <h2 className="font-display text-lg font-bold text-[#0B1E38]">
                          {sessionDetail.report.protocolTitle}
                        </h2>
                        <p className="text-xs text-[#64748B] font-mono tabular-nums mt-1">
                          {sessionDetail.report.id} · {sessionDetail.report.participantCode} ·{' '}
                          {formatDateTime(
                            sessionDetail.report.completedAt ||
                              sessionDetail.report.startedAt
                          )}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            downloadRawCsv(token, sessionDetail.report.id).catch((e) =>
                              setWorkspaceError(e.message)
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#CBD5E1] rounded-lg hover:bg-[#F1F5F9] cursor-pointer"
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5" />
                          Raw CSV
                        </button>
                        <button
                          type="button"
                          onClick={handleExportJson}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#CBD5E1] rounded-lg hover:bg-[#F1F5F9] cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Research JSON
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadAssessmentPdf(sessionDetail.report.id).catch((e) =>
                              setWorkspaceError(e.message)
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#0B1E38] text-white rounded-lg hover:bg-[#16325C] cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          Patient PDF
                        </button>
                      </div>
                    </div>

                    {/* Data-Quality & Hardware Telemetry Strip */}
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 pt-4 border-t border-[#F1F5F9] text-xs">
                      <div>
                        <span className="text-[#64748B] block">Calibration</span>
                        <span className="font-mono font-semibold text-[#0B1E38]">
                          {sessionDetail.report.calibrationValid ? 'Verified' : 'Incomplete'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[#64748B] block">Valid Strides</span>
                        <span className="font-mono tabular-nums font-semibold text-[#0B1E38]">
                          {sessionDetail.report.dataQuality.detectedStrides}
                        </span>
                      </div>
                      <div>
                        <span className="text-[#64748B] block">Packet Loss</span>
                        <span className="font-mono tabular-nums font-semibold text-[#0B1E38]">
                          {sessionDetail.report.dataQuality.packetLossPct.toFixed(1)}%
                        </span>
                      </div>
                      <div>
                        <span className="text-[#64748B] block">Sync Offset</span>
                        <span className="font-mono tabular-nums font-semibold text-[#0B1E38]">
                          {sessionDetail.report.dataQuality.syncOffsetMs.toFixed(1)} ms
                        </span>
                      </div>
                      <div>
                        <span className="text-[#64748B] block">Raw Samples</span>
                        <span className="font-mono tabular-nums font-semibold text-[#0B1E38]">
                          {sessionDetail.totalRawSamples} @{' '}
                          {sessionDetail.report.dataQuality.samplingRateHz} Hz
                        </span>
                      </div>
                    </div>
                  </div>

                  {sessionDetail.report.dataSource !== 'EXTERNAL_SENSOR_STREAM' && (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4">
                      <p className="text-xs font-bold uppercase tracking-wide text-amber-900 mb-1">
                        {sessionDetail.report.dataSource === 'SIMULATED_DEMO_DATA'
                          ? 'Demo data — not participant measurements'
                          : 'Sensor data source unverified'}
                      </p>
                      <p className="text-sm text-amber-900 leading-relaxed">
                        {sessionDetail.report.dataSource === 'SIMULATED_DEMO_DATA'
                          ? 'No external sensor frames reached the Vishwa assessment endpoint. The session uses the built-in simulated data stream and is for software workflow demonstration only.'
                          : 'The acquisition source is not stored for this session. Treat the reported values as unverified.'}
                      </p>
                    </div>
                  )}

                  {/* Kinematics Chart */}
                  <WaveformChart
                    title="Relative Sagittal Knee Flexion & Segment Pitch"
                    unit="degrees"
                    samples={sessionDetail.waveform}
                    heelStrikesSec={sessionDetail.gaitEvents.map((g) => g.heelStrikeSec)}
                    series={[
                      { key: 'kneeAngleDeg', label: 'Knee Flexion', color: '#1D4ED8' },
                      {
                        key: 'thighPitchDeg',
                        label: 'Thigh Pitch',
                        color: '#0F766E',
                        dashed: true,
                      },
                      {
                        key: 'shankPitchDeg',
                        label: 'Shank Pitch',
                        color: '#64748B',
                        dashed: true,
                      },
                    ]}
                  />

                  {/* 4-Channel FSR Chart */}
                  <WaveformChart
                    title="Four-Channel Plantar FSR Signals"
                    unit="ADC counts"
                    samples={sessionDetail.waveform}
                    heelStrikesSec={sessionDetail.gaitEvents.map((g) => g.heelStrikeSec)}
                    series={[
                      { key: 'fsrMedialHeel', label: 'Medial Heel', color: '#0B1E38' },
                      { key: 'fsrLateralHeel', label: 'Lateral Heel', color: '#2563EB' },
                      {
                        key: 'fsrMedialForefoot',
                        label: 'Medial Forefoot',
                        color: '#0D9488',
                      },
                      {
                        key: 'fsrLateralForefoot',
                        label: 'Lateral Forefoot',
                        color: '#D97706',
                      },
                    ]}
                  />

                  {/* Measurements Table */}
                  <div className="rounded-xl border border-[#E2E8F0] bg-white p-5">
                    <h3 className="font-display text-sm font-semibold text-[#0B1E38] mb-3">
                      Calculated Protocol Measurements & Data-Quality Audit
                    </h3>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-[#E2E8F0] text-[#64748B]">
                            <th className="py-2 pr-3 font-medium">Measurement</th>
                            <th className="py-2 px-3 font-medium">Value</th>
                            <th className="py-2 px-3 font-medium">Reference Range</th>
                            <th className="py-2 px-3 font-medium">Classification</th>
                            <th className="py-2 pl-3 font-medium">Source / Note</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F1F5F9]">
                          {sessionDetail.report.measurements.map((m) => (
                            <tr key={m.id}>
                              <td className="py-2.5 pr-3 font-medium text-[#0B1E38]">
                                {m.measurementName}
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-[#0B1E38]">
                                {m.measuredValue !== null
                                  ? `${m.measuredValue} ${m.unit}`
                                  : 'Unavailable'}
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-[#475569]">
                                {m.approvedForPatient &&
                                m.lowerLimit !== null &&
                                m.upperLimit !== null
                                  ? `${m.lowerLimit} – ${m.upperLimit} ${m.unit}`
                                  : 'Not established'}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-semibold text-[#0B1E38]">
                                {m.classification}
                              </td>
                              <td className="py-2.5 pl-3 text-[#64748B]">
                                {m.qualityNote || m.referenceSource || m.explanation}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {sessionDetail.report.dataQuality.notes.length > 0 && (
                      <div className="mt-4 pt-3 border-t border-[#F1F5F9] text-xs text-[#475569] space-y-1">
                        {sessionDetail.report.dataQuality.notes.map((n, idx) => (
                          <p key={idx}>• {n}</p>
                        ))}
                      </div>
                    )}
                    {sessionDetail.report.aiReport && (
                      <div className="mt-5 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-5">
                        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#1D4ED8] mb-1">
                          GPT-assisted research note
                        </p>
                        <h3 className="font-display text-base font-semibold text-[#0B1E38] mb-2">
                          {sessionDetail.report.aiReport.headline}
                        </h3>
                        <p className="text-sm text-[#475569] leading-relaxed mb-3">
                          {sessionDetail.report.aiReport.plainLanguageSummary}
                        </p>
                        <p className="text-sm text-[#475569] leading-relaxed mt-3">
                          <strong>Expected research outcome:</strong> {sessionDetail.report.aiReport.expectedResearchOutcome}
                        </p>
                        <p className="text-xs font-semibold text-[#92400E] mt-3">
                          OA status: NOT DETERMINED
                        </p>
                        <p className="text-xs text-[#78350F] leading-relaxed mt-1">
                          {sessionDetail.report.aiReport.oaStatusExplanation}
                        </p>
                        <p className="text-[10px] text-[#64748B] mt-3">
                          {sessionDetail.report.aiReport.model} · {formatDateTime(sessionDetail.report.aiReport.generatedAt)}
                        </p>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="rounded-xl border border-[#E2E8F0] bg-white p-10 text-center text-sm text-[#64748B]">
                  Select a recorded assessment from the left panel to inspect waveforms and metrics.
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: CONFIGURABLE VALIDATED REFERENCE RANGES */}
        {activeTab === 'ranges' && (
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#0B1E38]">
                  Configurable Reference Ranges
                </h2>
                <p className="text-sm text-[#475569] mt-0.5">
                  Patient reports only classify measurements when an approved, protocol-specific reference interval is established.
                </p>
              </div>

              <div className="flex flex-wrap gap-1 bg-[#F1F5F9] p-1 rounded-lg">
                {(Object.keys(PROTOCOL_LABELS) as ProtocolId[]).map((pid) => (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => {
                      setRangeProtocolFilter(pid);
                      setEditingRangeId(null);
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                      rangeProtocolFilter === pid
                        ? 'bg-white text-[#0B1E38] shadow-xs'
                        : 'text-[#475569] hover:text-[#0B1E38]'
                    }`}
                  >
                    {PROTOCOL_LABELS[pid]}
                  </button>
                ))}
              </div>
            </div>

            <div className="divide-y divide-[#E2E8F0]">
              {filteredRanges.map((r) => {
                const isEditing = editingRangeId === r.id && rangeDraft !== null;
                return (
                  <div key={r.id} className="py-4">
                    {!isEditing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-3">
                            <h3 className="font-display text-sm font-semibold text-[#0B1E38]">
                              {r.measurementName}
                            </h3>
                            <span className="font-mono tabular-nums text-xs text-[#1D4ED8] font-medium">
                              {r.lowerLimit !== null && r.upperLimit !== null
                                ? `${r.lowerLimit} – ${r.upperLimit} ${r.unit}`
                                : 'Limits not established'}
                            </span>
                            <span
                              className={`text-xs font-medium ${
                                r.approvedForPatient
                                  ? 'text-[#0F766E]'
                                  : 'text-[#64748B]'
                              }`}
                            >
                              {r.approvedForPatient
                                ? 'Approved for patient comparison'
                                : 'Not approved for patient comparison'}
                            </span>
                          </div>
                          <p className="text-xs text-[#475569]">
                            Criteria: {r.populationCriteria}
                          </p>
                          <p className="text-xs text-[#64748B]">
                            Source: {r.scientificSource} · v{r.version}
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => startEditingRange(r)}
                          className="px-3.5 py-1.5 text-xs font-medium border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] self-start sm:self-center cursor-pointer whitespace-nowrap"
                        >
                          Edit Range
                        </button>
                      </div>
                    ) : (
                      <div className="rounded-xl bg-[#F8FAFC] border border-[#CBD5E1] p-4 space-y-4">
                        <div className="flex items-center justify-between">
                          <h3 className="font-display text-sm font-semibold text-[#0B1E38]">
                            Editing: {r.measurementName} ({r.unit})
                          </h3>
                          <button
                            type="button"
                            onClick={() => setEditingRangeId(null)}
                            className="text-xs text-[#64748B] hover:text-[#0B1E38] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div>
                            <label className="block text-xs text-[#475569] mb-1">
                              Lower Limit ({r.unit})
                            </label>
                            <input
                              type="number"
                              step="any"
                              value={rangeDraft.lowerLimit}
                              onChange={(e) =>
                                setRangeDraft({ ...rangeDraft, lowerLimit: e.target.value })
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-sm font-mono"
                              placeholder="Unset"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-[#475569] mb-1">
                              Upper Limit ({r.unit})
                            </label>
                            <input
                              type="number"
                              step="any"
                              value={rangeDraft.upperLimit}
                              onChange={(e) =>
                                setRangeDraft({ ...rangeDraft, upperLimit: e.target.value })
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-sm font-mono"
                              placeholder="Unset"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-[#475569] mb-1">
                              Version
                            </label>
                            <input
                              type="text"
                              value={rangeDraft.version}
                              onChange={(e) =>
                                setRangeDraft({ ...rangeDraft, version: e.target.value })
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-sm font-mono"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs text-[#475569] mb-1">
                              Population / Participant Criteria
                            </label>
                            <input
                              type="text"
                              value={rangeDraft.populationCriteria}
                              onChange={(e) =>
                                setRangeDraft({
                                  ...rangeDraft,
                                  populationCriteria: e.target.value,
                                })
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-[#475569] mb-1">
                              Scientific Source / Validation Reference
                            </label>
                            <input
                              type="text"
                              value={rangeDraft.scientificSource}
                              onChange={(e) =>
                                setRangeDraft({
                                  ...rangeDraft,
                                  scientificSource: e.target.value,
                                })
                              }
                              className="w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-sm"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
                          <label className="inline-flex items-center gap-2 text-xs font-medium text-[#0B1E38] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={rangeDraft.approvedForPatient}
                              onChange={(e) =>
                                setRangeDraft({
                                  ...rangeDraft,
                                  approvedForPatient: e.target.checked,
                                })
                              }
                              className="rounded border-[#CBD5E1]"
                            />
                            Approved for patient-facing comparison
                          </label>

                          <button
                            type="button"
                            onClick={() => handleSaveRange(r.id)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0B1E38] text-white text-xs font-semibold rounded-lg hover:bg-[#16325C] cursor-pointer"
                          >
                            <Save className="w-3.5 h-3.5" />
                            Save Reference Range
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 3: CALIBRATION, BLE PODS & EXTERNAL TIMING */}
        {activeTab === 'calibration' && calibration && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-5">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-bold text-[#0B1E38]">
                  Dual IMU Pods & Synchronization
                </h2>
                <button
                  type="button"
                  onClick={handleBleDiscovery}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] cursor-pointer"
                >
                  <Bluetooth className="w-3.5 h-3.5" />
                  Scan BLE Pods
                </button>
              </div>

              {bleNote && (
                <p className="text-xs text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3.5 py-2.5">
                  {bleNote}
                </p>
              )}

              <div className="grid grid-cols-2 gap-4 text-sm">
                <div className="rounded-lg border border-[#E2E8F0] p-4">
                  <p className="text-xs text-[#64748B]">Thigh IMU Pod</p>
                  <p className="font-mono font-semibold text-[#0B1E38] mt-1">
                    {calibration.imuThighPodId}
                  </p>
                  <p className="text-xs font-mono text-[#475569] mt-1">
                    Zero offset: {calibration.thighZeroOffsetDeg}° · Battery{' '}
                    {calibration.imuThighBatteryPct}%
                  </p>
                </div>
                <div className="rounded-lg border border-[#E2E8F0] p-4">
                  <p className="text-xs text-[#64748B]">Shank IMU Pod</p>
                  <p className="font-mono font-semibold text-[#0B1E38] mt-1">
                    {calibration.imuShankPodId}
                  </p>
                  <p className="text-xs font-mono text-[#475569] mt-1">
                    Zero offset: {calibration.shankZeroOffsetDeg}° · Battery{' '}
                    {calibration.imuShankBatteryPct}%
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-[#E2E8F0] p-4 text-xs space-y-1.5 font-mono tabular-nums text-[#475569]">
                <p>
                  Calibration Status:{' '}
                  <strong className="text-[#0B1E38]">
                    {calibration.calibrated ? 'Calibrated' : 'Uncalibrated'}
                  </strong>
                </p>
                <p>
                  Sync Offset: <strong className="text-[#0B1E38]">{calibration.syncOffsetMs} ms</strong>{' '}
                  · Sampling Rate:{' '}
                  <strong className="text-[#0B1E38]">{calibration.samplingRateHz} Hz</strong>
                </p>
                <p>
                  FSR Baselines (mV): {calibration.fsrBaselineMv.join(' / ')}
                </p>
                {calibration.calibratedAt && (
                  <p>Last Calibrated: {formatDateTime(calibration.calibratedAt)}</p>
                )}
              </div>

              <button
                type="button"
                onClick={handleRunCalibration}
                className="w-full bg-[#0B1E38] hover:bg-[#16325C] text-white font-display font-semibold text-sm py-3 rounded-lg transition-colors cursor-pointer"
              >
                Run Neutral-Standing Calibration
              </button>
            </div>

            <div className="rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-5">
              <h2 className="font-display text-base font-bold text-[#0B1E38]">
                External Timing & Data-Quality Controls
              </h2>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1.5">
                  External 10 m Walkway Time Override (seconds, optional)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={walkTimeOverrideInput}
                  onChange={(e) => setWalkTimeOverrideInput(e.target.value)}
                  placeholder="Leave blank for automatic walkway timing gates"
                  className="w-full rounded-lg border border-[#CBD5E1] px-3.5 py-2 text-sm font-mono"
                />
                <p className="text-xs text-[#64748B] mt-1.5">
                  When provided, 10 m walking speed is computed directly as 10.0 m divided by this external timing gate measurement.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1.5">
                  Sensor Data-Quality Validation Test Mode
                </label>
                <div className="space-y-2">
                  {(
                    [
                      {
                        id: 'none',
                        label: 'Normal Calibrated Acquisition',
                        desc: 'Standard synchronized dual-IMU and 4-channel FSR acquisition.',
                      },
                      {
                        id: 'uncalibrated',
                        label: 'Simulate Uncalibrated Sensors',
                        desc: 'Verifies that uncalibrated knee angles are marked unavailable instead of classified.',
                      },
                      {
                        id: 'packet_drop',
                        label: 'Simulate High Packet Drop & Sync Drift',
                        desc: 'Verifies that low-quality recordings are flagged and not marked as valid assessments.',
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleSaveHardwareSettings(opt.id)}
                      className={`w-full text-left rounded-lg border p-3.5 transition-colors cursor-pointer ${
                        calibration.simulateQualityIssue === opt.id
                          ? 'border-[#1D4ED8] bg-[#EFF6FF]'
                          : 'border-[#E2E8F0] hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <p className="text-sm font-medium text-[#0B1E38]">{opt.label}</p>
                      <p className="text-xs text-[#475569] mt-0.5">{opt.desc}</p>
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  handleSaveHardwareSettings(calibration.simulateQualityIssue)
                }
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                Save External Timing Setting
              </button>
            </div>
          </div>
        )}

        {/* TAB 4: HISTORICAL PROTOCOL-MATCHED COMPARISONS */}
        {activeTab === 'comparisons' && (
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-6">
            <div>
              <h2 className="font-display text-lg font-bold text-[#0B1E38]">
                Historical Assessment Comparison
              </h2>
              <p className="text-sm text-[#475569] mt-0.5">
                Compare two assessments recorded under the exact same walking protocol with calibration and quality verification.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1.5">
                  Walking Protocol
                </label>
                <select
                  value={compareProtocol}
                  onChange={(e) => {
                    setCompareProtocol(e.target.value as ProtocolId);
                    setCompareCurrentId('');
                    setComparePreviousId('');
                    setComparisonData(null);
                  }}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm bg-white"
                >
                  {(Object.keys(PROTOCOL_LABELS) as ProtocolId[]).map((pid) => (
                    <option key={pid} value={pid}>
                      {PROTOCOL_LABELS[pid]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1.5">
                  Earlier Assessment
                </label>
                <select
                  value={comparePreviousId}
                  onChange={(e) => setComparePreviousId(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm bg-white"
                >
                  <option value="">Select earlier session...</option>
                  {protocolMatchingSessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatDateTime(s.completedAt || s.startedAt)} ({s.participantCode})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#475569] mb-1.5">
                  Newer Assessment
                </label>
                <select
                  value={compareCurrentId}
                  onChange={(e) => setCompareCurrentId(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm bg-white"
                >
                  <option value="">Select newer session...</option>
                  {protocolMatchingSessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatDateTime(s.completedAt || s.startedAt)} ({s.participantCode})
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={handleRunComparison}
                className="bg-[#0B1E38] hover:bg-[#16325C] text-white font-display font-semibold text-sm py-2.5 px-5 rounded-lg cursor-pointer"
              >
                Compare Sessions
              </button>
            </div>

            {protocolMatchingSessions.length < 2 && (
              <p className="text-sm text-[#64748B]">
                Complete at least two assessments for {PROTOCOL_LABELS[compareProtocol]} to compare them side by side.
              </p>
            )}

            {comparisonData && (
              <div className="space-y-4 pt-4 border-t border-[#E2E8F0]">
                {comparisonData.qualityWarning && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                    {comparisonData.qualityWarning}
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-[#E2E8F0] text-xs text-[#64748B]">
                        <th className="py-2.5 pr-4 font-medium">Measurement</th>
                        <th className="py-2.5 px-3 font-medium">
                          Earlier ({formatDateTime(comparisonData.previousDate)})
                        </th>
                        <th className="py-2.5 px-3 font-medium">
                          Newer ({formatDateTime(comparisonData.currentDate)})
                        </th>
                        <th className="py-2.5 pl-3 font-medium text-right">
                          Numerical Difference
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5F9]">
                      {comparisonData.items.map((item) => (
                        <tr key={item.measurementKey}>
                          <td className="py-3 pr-4 font-medium text-[#0B1E38]">
                            {item.measurementName}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-[#475569]">
                            {item.previousValue !== null
                              ? `${item.previousValue} ${item.unit} (${item.previousClassification})`
                              : 'Unavailable'}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-[#0B1E38]">
                            {item.currentValue !== null
                              ? `${item.currentValue} ${item.unit} (${item.currentClassification})`
                              : 'Unavailable'}
                          </td>
                          <td className="py-3 pl-3 font-mono tabular-nums text-right text-[#475569]">
                            {item.comparable && item.numericalDifference !== null
                              ? `${item.numericalDifference > 0 ? '+' : ''}${item.numericalDifference} ${item.unit}`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <p className="text-xs text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-4 py-3">
                  {comparisonData.notice}
                </p>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
