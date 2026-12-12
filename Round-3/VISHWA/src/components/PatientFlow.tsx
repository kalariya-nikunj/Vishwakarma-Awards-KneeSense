import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  Check,
  Download,
  History,
  Send,
  Square,
  X,
} from 'lucide-react';
import type {
  AssessmentComparison,
  AssessmentMeasurement,
  AssessmentReport,
  ProtocolId,
  RecentActivityItem,
  WalkingProtocol,
} from '../types/kneesense';
import { HERO_KNEE_IMAGE, PROTOCOL_ILLUSTRATIONS } from '../lib/assets';
import {
  analyzeAssessment,
  downloadAssessmentPdf,
  fetchAssessmentComparison,
  fetchAssessmentReport,
  fetchLiveRecordingStatus,
  fetchProtocols,
  fetchRecentActivities,
  generateAIReport,
  sendAssessmentToDoctor,
  startAssessment,
  stopAssessment,
} from '../lib/api';

import PatientSensorConnect from './PatientSensorConnect';
import RecentActivityDashboard from './RecentActivityDashboard';

type PatientStep =
  | 'welcome'
  | 'select_pattern'
  | 'sensor_connect'
  | 'ready'
  | 'live_recording'
  | 'analyzing'
  | 'report';

interface PatientFlowProps {
  onOpenClinicianPortal: () => void;
  onOpenSensorDiagnostics: () => void;
  onOpenMarkerAnalysis: () => void;
}

function ResilientIllustration({
  src,
  alt,
  className,
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className={`flex items-center justify-center bg-[#F8FAFC] text-[#0B1E38]/40 ${className ?? ''}`}
        role="img"
        aria-label={alt}
      >
        <svg viewBox="0 0 120 120" className="w-20 h-20" fill="none">
          <circle cx="60" cy="60" r="46" stroke="currentColor" strokeWidth="2" />
          <path
            d="M48 34 L60 60 L54 90"
            stroke="#1D4ED8"
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="60" cy="60" r="6" fill="#0B1E38" />
        </svg>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

function formatReportDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function ClassificationIndicator({
  classification,
}: {
  classification: AssessmentMeasurement['classification'];
}) {
  if (classification === 'NORMAL') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] px-3 py-1 rounded-md whitespace-nowrap shrink-0">
        <span aria-hidden="true">●</span>
        NORMAL
      </span>
    );
  }
  if (classification === 'LOW' || classification === 'HIGH') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-[#B45309] bg-[#FFFBEB] border border-[#FDE68A] px-3 py-1 rounded-md whitespace-nowrap shrink-0">
        <span aria-hidden="true">{classification === 'LOW' ? '▼' : '▲'}</span>
        {classification}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-[#475569] bg-[#F1F5F9] border border-[#E2E8F0] px-3 py-1 rounded-md whitespace-nowrap shrink-0">
      <span aria-hidden="true">—</span>
      UNAVAILABLE
    </span>
  );
}

function ReferenceRangeOverview({
  measurements,
}: {
  measurements: AssessmentMeasurement[];
}) {
  const chartable = measurements.filter(
    (m) =>
      m.qualityValid &&
      m.measuredValue !== null &&
      m.approvedForPatient &&
      m.lowerLimit !== null &&
      m.upperLimit !== null &&
      m.upperLimit > m.lowerLimit
  );

  return (
    <section className="rounded-2xl border border-[#E2E8F0] bg-white p-6 sm:p-7 mb-10">
      <div className="mb-5">
        <h2 className="font-display text-xl font-semibold text-[#0B1E38]">
          Measurement Reference Chart
        </h2>
        <p className="text-sm text-[#64748B] mt-1">
          Each marker shows this session&apos;s measured value against the approved reference interval for that metric.
          The chart does not represent an OA score.
        </p>
      </div>
      {chartable.length === 0 ? (
        <p className="text-sm text-[#64748B]">
          No quality-valid measurements with approved reference intervals are available to plot for this session.
        </p>
      ) : (
        <div className="space-y-5">
          {chartable.map((m) => {
            const value = m.measuredValue as number;
            const lower = m.lowerLimit as number;
            const upper = m.upperLimit as number;
            const padding = Math.max((upper - lower) * 0.18, 0.01);
            const minScale = Math.min(lower, value) - padding;
            const maxScale = Math.max(upper, value) + padding;
            const scale = Math.max(maxScale - minScale, 0.001);
            const lowerPct = ((lower - minScale) / scale) * 100;
            const upperPct = ((upper - minScale) / scale) * 100;
            const valuePct = ((value - minScale) / scale) * 100;
            const markerColor =
              m.classification === 'NORMAL' ? '#0F766E' : '#B45309';

            return (
              <div key={m.id}>
                <div className="flex flex-wrap justify-between gap-2 mb-2">
                  <span className="text-sm font-semibold text-[#0B1E38]">{m.measurementName}</span>
                  <span className="font-mono text-sm font-semibold text-[#0B1E38]">
                    {value} {m.unit}
                  </span>
                </div>
                <div className="relative h-3 rounded-full bg-[#E2E8F0]">
                  <div
                    className="absolute top-0 h-3 rounded-full bg-[#BFDBFE]"
                    style={{
                      left: `${lowerPct}%`,
                      width: `${Math.max(upperPct - lowerPct, 1)}%`,
                    }}
                  />
                  <div
                    className="absolute -top-1.5 h-6 w-1.5 rounded-full shadow-sm"
                    style={{ left: `calc(${valuePct}% - 3px)`, backgroundColor: markerColor }}
                    aria-label={`Measured value ${value} ${m.unit}`}
                  />
                </div>
                <div className="flex justify-between text-[11px] text-[#64748B] mt-2 font-mono">
                  <span>Scale {minScale.toFixed(2)}</span>
                  <span>Reference {lower}–{upper} {m.unit}</span>
                  <span>{maxScale.toFixed(2)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-4 mt-5 pt-4 border-t border-[#F1F5F9] text-xs text-[#64748B]">
        <span className="inline-flex items-center gap-2">
          <span className="w-5 h-2 rounded-full bg-[#BFDBFE]" /> Reference interval
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="w-1.5 h-4 rounded-full bg-[#0F766E]" /> Measured value
        </span>
      </div>
    </section>
  );
}

export default function PatientFlow({
  onOpenClinicianPortal,
  onOpenSensorDiagnostics,
  onOpenMarkerAnalysis,
}: PatientFlowProps) {
  const [step, setStep] = useState<PatientStep>('welcome');
  const [protocols, setProtocols] = useState<WalkingProtocol[]>([]);
  const [selectedProtocolId, setSelectedProtocolId] = useState<ProtocolId | null>(null);
  const [activeAssessmentId, setActiveAssessmentId] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [report, setReport] = useState<AssessmentReport | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [aiConsent, setAiConsent] = useState(false);
  const [aiReportLoading, setAiReportLoading] = useState(false);
  const [aiReportNotice, setAiReportNotice] = useState<string | null>(null);

  const [recentActivities, setRecentActivities] = useState<RecentActivityItem[]>([]);
  const [recentLoading, setRecentLoading] = useState(true);
  const [sendingReportToDoctor, setSendingReportToDoctor] = useState(false);

  // Secondary comparison modal state
  const [comparison, setComparison] = useState<AssessmentComparison | null>(null);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [comparisonLoading, setComparisonLoading] = useState(false);

  const loadRecentActivities = useCallback(async () => {
    setRecentLoading(true);
    try {
      const items = await fetchRecentActivities(5);
      setRecentActivities(items);
    } catch {
      // Quietly keep empty list if unavailable
    } finally {
      setRecentLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchProtocols()
      .then((list) => {
        setProtocols(list);
      })
      .catch((err) => {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to load walking patterns.');
      });
    loadRecentActivities();
  }, [loadRecentActivities]);

  const selectedProtocol =
    protocols.find((p) => p.id === selectedProtocolId) ?? null;

  // Poll live recording elapsed duration quietly while in live_recording state
  useEffect(() => {
    if (step !== 'live_recording' || !activeAssessmentId) return;
    let cancelled = false;
    const poll = setInterval(async () => {
      try {
        const status = await fetchLiveRecordingStatus(activeAssessmentId);
        if (!cancelled) {
          setElapsedSec(status.elapsedSec);
        }
      } catch {
        // Silent retry on transient poll hiccup
      }
    }, 350);

    return () => {
      cancelled = true;
      clearInterval(poll);
    };
  }, [step, activeAssessmentId]);

  const handleBeginPatternSelection = () => {
    setErrorMessage(null);
    setStep('select_pattern');
  };

  const handleConfirmPattern = () => {
    if (!selectedProtocolId) return;
    setErrorMessage(null);
    setStep('sensor_connect');
  };

  const handleStartLiveAssessment = async () => {
    if (!selectedProtocolId || isBusy) return;
    setIsBusy(true);
    setErrorMessage(null);
    try {
      const started = await startAssessment(selectedProtocolId);
      setActiveAssessmentId(started.assessmentId);
      setElapsedSec(0);
      setReport(null);
      setAiReportNotice(null);
      setComparison(null);
      setStep('live_recording');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to start the walking assessment.'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleStopAndAnalyze = async () => {
    if (!activeAssessmentId || isBusy) return;
    setIsBusy(true);
    setErrorMessage(null);
    try {
      await stopAssessment(activeAssessmentId);
      setStep('analyzing');

      // The backend first computes deterministic sensor metrics and quality checks.
      const [analyzedReport] = await Promise.all([
        analyzeAssessment(activeAssessmentId),
        new Promise((resolve) => setTimeout(resolve, 900)),
      ]);

      let finalReport = analyzedReport;
      if (aiConsent) {
        setAiReportLoading(true);
        try {
          // Only a de-identified summary is sent; raw CSV and participant code stay local.
          finalReport = await generateAIReport(activeAssessmentId);
          setAiReportNotice(null);
        } catch (aiError) {
          setAiReportNotice(
            aiError instanceof Error
              ? aiError.message
              : 'The GPT explanation could not be generated. You can retry from this report.'
          );
        } finally {
          setAiReportLoading(false);
        }
      } else {
        setAiReportNotice(
          'GPT explanation was not requested because consent for external AI processing was not selected.'
        );
      }

      setReport(finalReport);
      setStep('report');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to process your assessment.'
      );
      setStep('ready');
    } finally {
      setIsBusy(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!report || isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    setErrorMessage(null);
    try {
      await downloadAssessmentPdf(report.id);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not download your PDF report.'
      );
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handleGenerateAIReport = async () => {
    if (!report || !aiConsent || aiReportLoading) return;
    setAiReportLoading(true);
    setAiReportNotice(null);
    try {
      const updated = await generateAIReport(report.id, true);
      setReport(updated);
    } catch (err) {
      setAiReportNotice(
        err instanceof Error ? err.message : 'The GPT report could not be generated. Please retry.'
      );
    } finally {
      setAiReportLoading(false);
    }
  };

  const handleOpenComparison = async () => {
    if (!report) return;
    setComparisonOpen(true);
    setComparisonLoading(true);
    try {
      const data = await fetchAssessmentComparison(report.id);
      setComparison(data);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to load previous assessment comparison.'
      );
      setComparisonOpen(false);
    } finally {
      setComparisonLoading(false);
    }
  };

  const handleViewPastReport = async (assessmentId: string) => {
    setErrorMessage(null);
    setAiConsent(false);
    setAiReportNotice(null);
    setIsBusy(true);
    try {
      const pastReport = await fetchAssessmentReport(assessmentId);
      setReport(pastReport);
      setStep('report');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to open that assessment report.'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleSendToDoctor = async (assessmentId: string, doctorRecipient: string) => {
    setErrorMessage(null);
    try {
      const updated = await sendAssessmentToDoctor(assessmentId, doctorRecipient);
      if (report && report.id === assessmentId) {
        setReport(updated);
      }
      await loadRecentActivities();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not send report to your doctor.'
      );
      throw err;
    }
  };

  const handleQuickSendActiveReport = async () => {
    if (!report || sendingReportToDoctor || report.sentToDoctor) return;
    setSendingReportToDoctor(true);
    try {
      await handleSendToDoctor(report.id, 'Dr. Priya Nair (Physiotherapy)');
    } finally {
      setSendingReportToDoctor(false);
    }
  };

  const handleFinishJourney = () => {
    setStep('welcome');
    setSelectedProtocolId(null);
    setActiveAssessmentId(null);
    setElapsedSec(0);
    setReport(null);
    setAiConsent(false);
    setAiReportNotice(null);
    setComparison(null);
    setComparisonOpen(false);
    setErrorMessage(null);
    loadRecentActivities();
  };

  // Compute gentle live prompt index & smooth progress fraction
  const targetSec = selectedProtocol?.targetDurationSec ?? 9;
  const progressPct = Math.min(96, Math.max(6, Math.round((elapsedSec / targetSec) * 100)));
  const livePrompts = selectedProtocol?.livePrompts ?? [
    'Please walk comfortably.',
    'Keep following the assessment instructions.',
  ];
  const currentLivePrompt =
    livePrompts[Math.floor(elapsedSec / 3.5) % livePrompts.length];

  return (
    <div className="min-h-screen flex flex-col bg-white text-[#0B1E38]">
      {/* Minimal Single-Line Brand Header */}
      <header className="w-full max-w-6xl mx-auto px-6 sm:px-10 py-6 flex items-center justify-between">
        <span className="font-display text-xl font-bold tracking-tight text-[#0B1E38] whitespace-nowrap shrink-0">
          KneeSense
        </span>
        {step !== 'welcome' && step !== 'live_recording' && step !== 'analyzing' && (
          <button
            type="button"
            onClick={handleFinishJourney}
            className="text-sm font-medium text-[#475569] hover:text-[#0B1E38] transition-colors whitespace-nowrap shrink-0"
          >
            Start over
          </button>
        )}
      </header>

      {/* Main Centered Journey Stage */}
      <main className="flex-1 w-full max-w-5xl mx-auto px-6 sm:px-10 flex flex-col justify-center pb-12">
        {errorMessage && (
          <div
            role="alert"
            className="mb-8 max-w-xl mx-auto w-full rounded-xl border border-amber-200 bg-amber-50 px-5 py-3.5 text-sm text-amber-900 flex items-center justify-between gap-4"
          >
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              className="text-amber-800 hover:text-amber-950 p-1"
              aria-label="Dismiss message"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <AnimatePresence mode="wait">
          {/* ================================================================
              SCREEN 1: SIMPLE PATIENT DASHBOARD (START + LAST 4-5 ACTIVITIES)
              ================================================================ */}
          {step === 'welcome' && (
            <motion.section
              key="welcome"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
              className="w-full py-4 sm:py-6"
            >
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
                <div className="lg:col-span-7 flex flex-col items-center lg:items-start text-center lg:text-left">
                  <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-[#0B1E38] mb-4 max-w-xl">
                    Welcome to KneeSense
                  </h1>

                  <p className="text-lg sm:text-xl text-[#475569] mb-8 max-w-md leading-relaxed">
                    Let&apos;s understand your knee movement.
                  </p>

                  <button
                    type="button"
                    onClick={handleBeginPatternSelection}
                    className="inline-flex items-center justify-center bg-[#0B1E38] hover:bg-[#16325C] active:scale-[0.99] text-white font-display font-semibold text-base sm:text-lg tracking-wide px-12 py-4 rounded-xl transition-all duration-150 shadow-sm min-h-[56px] whitespace-nowrap cursor-pointer"
                  >
                    START ASSESSMENT
                  </button>
                </div>

                <div className="lg:col-span-5 flex items-center justify-center">
                  <div className="w-56 h-56 sm:w-68 sm:h-68 flex items-center justify-center">
                    <ResilientIllustration
                      src={HERO_KNEE_IMAGE}
                      alt="3D illustration of a human knee wearing KneeSense movement sensors"
                      className="w-full h-full object-contain animate-gentle-float select-none"
                    />
                  </div>
                </div>
              </div>

              <RecentActivityDashboard
                activities={recentActivities}
                loading={recentLoading}
                onViewReport={handleViewPastReport}
                onSendToDoctor={handleSendToDoctor}
              />
            </motion.section>
          )}

          {/* ================================================================
              SCREEN 2: SELECT WALKING PATTERN (4 PROTOCOL CARDS)
              ================================================================ */}
          {step === 'select_pattern' && (
            <motion.section
              key="select_pattern"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="w-full py-4"
            >
              <div className="mb-8 flex flex-col items-center text-center">
                <button
                  type="button"
                  onClick={() => setStep('welcome')}
                  className="self-start inline-flex items-center gap-2 text-sm font-medium text-[#475569] hover:text-[#0B1E38] mb-4 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Back
                </button>
                <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#0B1E38] mb-2">
                  Select Your Walking Pattern
                </h1>
                <p className="text-base text-[#475569] max-w-lg">
                  Choose the walking assessment you are ready to perform.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mb-10">
                {protocols.map((protocol) => {
                  const isSelected = selectedProtocolId === protocol.id;
                  return (
                    <button
                      key={protocol.id}
                      type="button"
                      onClick={() => setSelectedProtocolId(protocol.id)}
                      aria-pressed={isSelected}
                      className={`group text-left rounded-2xl p-5 sm:p-6 transition-all duration-150 cursor-pointer border-2 flex flex-col ${
                        isSelected
                          ? 'border-[#1D4ED8] bg-[#F5F9FF] shadow-sm'
                          : 'border-[#E2E8F0] bg-white hover:border-[#94A3B8] hover:bg-[#FAFCFF]'
                      }`}
                    >
                      <div className="w-full aspect-[4/3] rounded-xl overflow-hidden bg-[#F8FAFC] mb-5 border border-[#E2E8F0]/70">
                        <ResilientIllustration
                          src={PROTOCOL_ILLUSTRATIONS[protocol.id]}
                          alt={`${protocol.title} walking illustration`}
                          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                        />
                      </div>

                      <div className="flex items-start justify-between gap-4 mb-2">
                        <h2 className="font-display text-lg sm:text-xl font-semibold text-[#0B1E38]">
                          {protocol.title}
                        </h2>
                        <span
                          className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                            isSelected
                              ? 'bg-[#1D4ED8] text-white'
                              : 'border-2 border-[#CBD5E1] bg-white'
                          }`}
                          aria-hidden="true"
                        >
                          {isSelected && <Check className="w-4 h-4 stroke-[2.5]" />}
                        </span>
                      </div>

                      <p className="text-sm sm:text-base text-[#475569] leading-relaxed">
                        {protocol.shortInstruction}
                      </p>

                      <div className="mt-4 pt-3 border-t border-[#E2E8F0]/80 flex items-center justify-between text-xs font-medium">
                        <span className={isSelected ? 'text-[#1D4ED8]' : 'text-[#64748B]'}>
                          {isSelected ? 'Selected' : 'Tap to select'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={handleConfirmPattern}
                  disabled={!selectedProtocolId}
                  className="inline-flex items-center justify-center bg-[#0B1E38] hover:bg-[#16325C] disabled:bg-[#CBD5E1] disabled:text-[#64748B] disabled:cursor-not-allowed text-white font-display font-semibold text-base tracking-wide px-12 py-4 rounded-xl transition-all duration-150 min-h-[56px] whitespace-nowrap cursor-pointer"
                >
                  START WALKING TEST
                </button>
              </div>
            </motion.section>
          )}

          {/* ================================================================
              SCREEN 2B: PATIENT-FRIENDLY SENSOR CONNECTION (REAL BLE STATUS)
              ================================================================ */}
          {step === 'sensor_connect' && selectedProtocol && (
            <PatientSensorConnect
              protocolTitle={selectedProtocol.title}
              onBack={() => setStep('select_pattern')}
              onSensorsReady={() => setStep('ready')}
            />
          )}

          {/* ================================================================
              SCREEN 3: ASSESSMENT START / PREPARATION SCREEN
              ================================================================ */}
          {step === 'ready' && selectedProtocol && (
            <motion.section
              key="ready"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-xl mx-auto py-4 flex flex-col items-center text-center"
            >
              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#0B1E38] mb-3">
                You&apos;re ready!
              </h1>

              <p className="text-base sm:text-lg text-[#475569] mb-8 max-w-md leading-relaxed">
                Please follow the walking instructions and move comfortably.
              </p>

              <div className="w-full rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-6 mb-9">
                <p className="text-sm font-medium text-[#1D4ED8] mb-4">
                  {selectedProtocol.title}
                </p>

                <div className="w-full max-w-sm mx-auto aspect-[4/3] rounded-xl overflow-hidden bg-white border border-[#E2E8F0] mb-5">
                  <ResilientIllustration
                    src={PROTOCOL_ILLUSTRATIONS[selectedProtocol.id]}
                    alt={`${selectedProtocol.title} illustration`}
                    className="w-full h-full object-cover"
                  />
                </div>

                <p className="text-base text-[#334155] leading-relaxed max-w-md mx-auto">
                  {selectedProtocol.preparationInstruction}
                </p>
              </div>

              <label className="w-full flex items-start gap-3 text-left rounded-xl border border-[#E2E8F0] bg-white p-4 mb-5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={aiConsent}
                  onChange={(event) => setAiConsent(event.target.checked)}
                  className="mt-1 h-4 w-4 accent-[#1D4ED8]"
                />
                <span className="text-sm text-[#475569] leading-relaxed">
                  <span className="block font-semibold text-[#0B1E38] mb-1">
                    Optional GPT explanation
                  </span>
                  I agree to send a de-identified summary of my movement measurements and data quality to OpenAI to create an AI-assisted explanation. My participant code and raw sensor recording are not sent. This is research support, not an OA diagnosis.
                </span>
              </label>

              <button
                type="button"
                onClick={handleStartLiveAssessment}
                disabled={isBusy}
                className="inline-flex items-center justify-center bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white font-display font-semibold text-lg tracking-wide px-16 py-4 rounded-xl transition-all duration-150 min-h-[56px] whitespace-nowrap cursor-pointer"
              >
                {isBusy ? 'STARTING...' : 'START'}
              </button>

              <button
                type="button"
                onClick={() => setStep('select_pattern')}
                disabled={isBusy}
                className="mt-5 text-sm font-medium text-[#475569] hover:text-[#0B1E38] transition-colors cursor-pointer"
              >
                Choose a different walking pattern
              </button>
            </motion.section>
          )}

          {/* ================================================================
              SCREEN 4: LIVE ASSESSMENT SCREEN (ZERO TECHNICAL CLUTTER)
              ================================================================ */}
          {step === 'live_recording' && selectedProtocol && (
            <motion.section
              key="live_recording"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-xl mx-auto py-4 flex flex-col items-center text-center"
            >
              <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#1D4ED8] mb-3">
                <span
                  className="w-2.5 h-2.5 rounded-full bg-[#1D4ED8] animate-pulse"
                  aria-hidden="true"
                />
                <span>Recording</span>
                <span className="text-[#94A3B8]" aria-hidden="true">
                  ·
                </span>
                <span className="text-[#475569] font-medium">
                  {selectedProtocol.title}
                </span>
              </div>

              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#0B1E38] mb-3">
                Your assessment is in progress.
              </h1>

              <p className="text-lg text-[#475569] mb-8 min-h-[28px]">
                {currentLivePrompt}
              </p>

              <div className="w-full max-w-sm mx-auto aspect-[4/3] rounded-2xl overflow-hidden bg-[#F8FAFC] border border-[#E2E8F0] mb-8">
                <ResilientIllustration
                  src={PROTOCOL_ILLUSTRATIONS[selectedProtocol.id]}
                  alt={`${selectedProtocol.title} active walking guidance`}
                  className="w-full h-full object-cover"
                />
              </div>

              {/* Clean Smooth Progress Indicator */}
              <div className="w-full max-w-md mb-9">
                <div className="w-full h-2.5 rounded-full bg-[#E2E8F0] overflow-hidden">
                  <motion.div
                    className="h-full bg-[#1D4ED8] rounded-full"
                    initial={{ width: '6%' }}
                    animate={{ width: `${progressPct}%` }}
                    transition={{ duration: 0.35, ease: 'easeOut' }}
                  />
                </div>
                <p className="mt-3 text-sm text-[#64748B]">
                  {elapsedSec < selectedProtocol.minValidDurationSec
                    ? 'Keep walking smoothly until you complete the distance.'
                    : 'Press STOP whenever you have finished walking.'}
                </p>
              </div>

              <button
                type="button"
                onClick={handleStopAndAnalyze}
                disabled={isBusy}
                className="inline-flex items-center justify-center gap-3 bg-[#0B1E38] hover:bg-[#16325C] disabled:opacity-60 text-white font-display font-semibold text-lg tracking-wide px-14 py-4 rounded-xl transition-all duration-150 min-h-[56px] whitespace-nowrap cursor-pointer"
              >
                <Square className="w-4 h-4 fill-current" />
                {isBusy ? 'FINISHING...' : 'STOP'}
              </button>
            </motion.section>
          )}

          {/* ================================================================
              SCREEN 4B: AUTOMATIC ANALYSIS (NO COMPLETION MESSAGE UNTIL VERIFIED)
              ================================================================ */}
          {step === 'analyzing' && (
            <motion.section
              key="analyzing"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-md mx-auto py-16 flex flex-col items-center text-center"
            >
              <div
                className="w-16 h-16 rounded-full border-4 border-[#E2E8F0] border-t-[#1D4ED8] animate-spin mb-8"
                aria-hidden="true"
              />
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#0B1E38] mb-3">
                Your results are being processed.
              </h1>
              <p className="text-base text-[#475569] leading-relaxed">
                {aiReportLoading
                  ? 'Your measurements are ready. GPT is preparing the de-identified research explanation for your report.'
                  : 'KneeSense is verifying your walking recording, calculating movement measurements and preparing your report.'}
              </p>
            </motion.section>
          )}

          {/* ================================================================
              SCREEN 5: FINAL PATIENT REPORT (MOST IMPORTANT)
              ================================================================ */}
          {step === 'report' && report && (
            <motion.section
              key="report"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
              className="w-full py-4"
            >
              {/* Report Title & Unboxed Session Metadata */}
              <div className="mb-8">
                <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#0B1E38] mb-2">
                  Your KneeSense Assessment Report
                </h1>
                <p className="text-base sm:text-lg text-[#475569] mb-4">
                  Here is what we measured during your walking assessment.
                </p>
                <div className="flex flex-wrap items-center gap-2 text-sm text-[#64748B]">
                  <span className="font-medium text-[#0B1E38]">{report.protocolTitle}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatReportDate(report.completedAt || report.startedAt)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{report.participantCode}</span>
                </div>
              </div>

              {report.dataSource !== 'EXTERNAL_SENSOR_STREAM' && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 mb-8">
                  <p className="text-xs font-bold uppercase tracking-[0.12em] text-amber-900 mb-1">
                    {report.dataSource === 'SIMULATED_DEMO_DATA'
                      ? 'Demo data — not a participant measurement'
                      : 'Sensor data source unverified'}
                  </p>
                  <p className="text-sm text-amber-900 leading-relaxed">
                    {report.dataSource === 'SIMULATED_DEMO_DATA'
                      ? 'Vishwa did not receive external sensor frames for this assessment and used its built-in simulated data stream. Use this report only to demonstrate the software workflow, not to assess a person.'
                      : 'This assessment does not have a recorded sensor source. Treat its values as unverified and do not use them for patient interpretation.'}
                  </p>
                </div>
              )}

              {/* Report Summary (Exact 5 Counts, No Combined Diagnosis or Health Score) */}
              <div className="rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-6 sm:p-7 mb-10">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-6">
                  <div>
                    <h2 className="font-display text-xl font-semibold text-[#0B1E38]">
                      {report.status === 'completed'
                        ? 'Your assessment is complete.'
                        : 'Your assessment recording is complete.'}
                    </h2>
                    {report.status !== 'completed' && (
                      <p className="mt-1 text-sm text-[#B45309]">
                        Some measurements could not be calculated reliably due to recording length or sensor quality checks.
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-4 self-start sm:self-center">
                    {report.sentToDoctor ? (
                      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-[#0F766E] whitespace-nowrap">
                        <Check className="w-4 h-4 stroke-[2.5]" />
                        Sent to Doctor
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleQuickSendActiveReport}
                        disabled={sendingReportToDoctor}
                        className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#1D4ED8] hover:text-[#1E40AF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Send className="w-4 h-4" />
                        {sendingReportToDoctor ? 'Sending...' : 'Send to Doctor'}
                      </button>
                    )}

                    {report.hasComparablePrevious && (
                      <button
                        type="button"
                        onClick={handleOpenComparison}
                        className="inline-flex items-center gap-2 text-sm font-medium text-[#475569] hover:text-[#0B1E38] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <History className="w-4 h-4" />
                        Compare with previous
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 pt-5 border-t border-[#E2E8F0]">
                  <div>
                    <p className="font-mono tabular-nums text-2xl sm:text-3xl font-semibold text-[#0B1E38]">
                      {report.summary.calculatedCount}
                    </p>
                    <p className="text-xs sm:text-sm text-[#475569] mt-1">
                      Calculated
                    </p>
                  </div>
                  <div>
                    <p className="font-mono tabular-nums text-2xl sm:text-3xl font-semibold text-[#0F766E]">
                      {report.summary.withinRangeCount}
                    </p>
                    <p className="text-xs sm:text-sm text-[#475569] mt-1">
                      Within reference range
                    </p>
                  </div>
                  <div>
                    <p className="font-mono tabular-nums text-2xl sm:text-3xl font-semibold text-[#B45309]">
                      {report.summary.belowRangeCount}
                    </p>
                    <p className="text-xs sm:text-sm text-[#475569] mt-1">
                      Below reference range
                    </p>
                  </div>
                  <div>
                    <p className="font-mono tabular-nums text-2xl sm:text-3xl font-semibold text-[#B45309]">
                      {report.summary.aboveRangeCount}
                    </p>
                    <p className="text-xs sm:text-sm text-[#475569] mt-1">
                      Above reference range
                    </p>
                  </div>
                  <div>
                    <p className="font-mono tabular-nums text-2xl sm:text-3xl font-semibold text-[#64748B]">
                      {report.summary.unavailableCount}
                    </p>
                    <p className="text-xs sm:text-sm text-[#475569] mt-1">
                      Unavailable
                    </p>
                  </div>
                </div>
              </div>

              {/* Measurement Cards: 3 Key Elements per Card */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mb-10">
                {report.measurements.map((m) => (
                  <article
                    key={m.id}
                    className="rounded-2xl border border-[#E2E8F0] bg-white p-6 flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3 mb-4">
                        <h3 className="font-display text-base font-semibold text-[#0B1E38] leading-snug">
                          {m.measurementName}
                        </h3>
                        <ClassificationIndicator classification={m.classification} />
                      </div>

                      {/* 1. Measured Value */}
                      <div className="mb-3">
                        {m.measuredValue !== null ? (
                          <p className="font-mono tabular-nums text-3xl font-semibold text-[#0B1E38]">
                            {m.measuredValue}
                            <span className="text-base font-normal text-[#64748B] ml-2 font-sans">
                              {m.unit}
                            </span>
                          </p>
                        ) : (
                          <p className="text-xl font-medium text-[#64748B]">
                            Unavailable
                          </p>
                        )}
                      </div>

                      {/* 2. Reference Range */}
                      <p className="text-sm text-[#475569] font-medium tabular-nums">
                        {m.approvedForPatient &&
                        m.lowerLimit !== null &&
                        m.upperLimit !== null
                          ? `Reference range: ${m.lowerLimit} – ${m.upperLimit} ${m.unit}`
                          : 'Reference range not established.'}
                      </p>
                    </div>

                    {/* 3. Plain-Language Result Classification Explanation */}
                    <p className="text-sm text-[#475569] pt-3 border-t border-[#F1F5F9]">
                      {m.explanation}
                    </p>
                  </article>
                ))}
              </div>

              <ReferenceRangeOverview measurements={report.measurements} />

              {/* GPT report uses measured data and published work only as methodological context. */}
              <section className="rounded-2xl border border-[#CBD5E1] bg-[#F8FAFC] p-6 sm:p-7 mb-10">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <div>
                    <p className="text-xs font-semibold tracking-[0.14em] uppercase text-[#1D4ED8] mb-1">
                      AI-assisted interpretation
                    </p>
                    <h2 className="font-display text-xl font-semibold text-[#0B1E38]">
                      GPT Research Summary
                    </h2>
                  </div>
                  {report.aiReport && (
                    <span className="text-xs text-[#64748B]">
                      {report.aiReport.model} · {formatReportDate(report.aiReport.generatedAt)}
                    </span>
                  )}
                </div>

                {report.aiReport ? (
                  <div className="space-y-5">
                    <div>
                      <h3 className="font-semibold text-[#0B1E38] mb-2">{report.aiReport.headline}</h3>
                      <p className="text-sm text-[#334155] leading-relaxed">
                        {report.aiReport.plainLanguageSummary}
                      </p>
                    </div>

                    <div>
                      <h3 className="text-sm font-semibold text-[#0B1E38] mb-2">Movement findings</h3>
                      <ul className="list-disc pl-5 space-y-1.5 text-sm text-[#475569]">
                        {report.aiReport.movementFindings.map((item, index) => (
                          <li key={`finding-${index}`}>{item}</li>
                        ))}
                      </ul>
                    </div>

                    <div>
                      <h3 className="text-sm font-semibold text-[#0B1E38] mb-2">Data-quality interpretation</h3>
                      <p className="text-sm text-[#475569] leading-relaxed">
                        {report.aiReport.dataQualityInterpretation}
                      </p>
                    </div>

                    <div>
                      <h3 className="text-sm font-semibold text-[#0B1E38] mb-2">
                        Research context
                      </h3>
                      <p className="text-sm text-[#475569] leading-relaxed">
                        {report.aiReport.researchContext}
                      </p>
                    </div>

                    <div>
                      <h3 className="text-sm font-semibold text-[#0B1E38] mb-2">
                        Expected research outcome (not a clinical prediction)
                      </h3>
                      <p className="text-sm text-[#475569] leading-relaxed">
                        {report.aiReport.expectedResearchOutcome}
                      </p>
                    </div>

                    <div>
                      <h3 className="text-sm font-semibold text-[#0B1E38] mb-2">
                        Expected follow-up
                      </h3>
                      <ul className="list-disc pl-5 space-y-1.5 text-sm text-[#475569]">
                        {report.aiReport.expectedFollowUp.map((item, index) => (
                          <li key={`followup-${index}`}>{item}</li>
                        ))}
                      </ul>
                    </div>

                    <div>
                      <h3 className="text-sm font-semibold text-[#0B1E38] mb-2">Limitations</h3>
                      <ul className="list-disc pl-5 space-y-1.5 text-sm text-[#475569]">
                        {report.aiReport.limitations.map((item, index) => (
                          <li key={`limitation-${index}`}>{item}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-4">
                      <p className="text-xs font-bold uppercase tracking-wide text-[#92400E] mb-1">
                        OA status: Not determined
                      </p>
                      <p className="text-sm text-[#78350F] leading-relaxed">
                        {report.aiReport.oaStatusExplanation}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div>
                    <p className="text-sm text-[#475569] leading-relaxed">
                      {aiReportNotice || 'No GPT explanation has been generated for this assessment.'}
                    </p>
                    {aiConsent && (
                      <button
                        type="button"
                        onClick={handleGenerateAIReport}
                        disabled={aiReportLoading}
                        className="mt-4 inline-flex items-center justify-center rounded-lg bg-[#1D4ED8] px-5 py-3 text-sm font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60"
                      >
                        {aiReportLoading ? 'GENERATING...' : 'GENERATE GPT REPORT'}
                      </button>
                    )}
                  </div>
                )}
              </section>

              {/* Mandatory Clinical Disclaimer */}
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-6 py-4 mb-10 text-sm text-[#475569] leading-relaxed">
                {report.disclaimer}
              </div>

              {/* Report Actions — ONLY TWO BUTTONS */}
              <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  disabled={isDownloadingPdf}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white font-display font-semibold text-base tracking-wide px-10 py-4 rounded-xl transition-all duration-150 min-h-[54px] whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-5 h-5" />
                  {isDownloadingPdf ? 'PREPARING PDF...' : 'DOWNLOAD MY REPORT'}
                </button>

                <button
                  type="button"
                  onClick={handleFinishJourney}
                  className="w-full sm:w-auto inline-flex items-center justify-center bg-[#0B1E38] hover:bg-[#16325C] text-white font-display font-semibold text-base tracking-wide px-12 py-4 rounded-xl transition-all duration-150 min-h-[54px] whitespace-nowrap cursor-pointer"
                >
                  DONE
                </button>
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </main>

      {/* Quiet Footer with Discreet Sensor Diagnostics & Protected Clinician Entry */}
      <footer className="w-full max-w-6xl mx-auto px-6 sm:px-10 py-5 flex items-center justify-between text-xs text-[#94A3B8]">
        <span>KneeSense Movement Assessment</span>
        {step !== 'live_recording' && step !== 'analyzing' && (
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={onOpenSensorDiagnostics}
              className="text-[#64748B] hover:text-[#0B1E38] transition-colors whitespace-nowrap cursor-pointer"
            >
              Sensor Diagnostics
            </button>
            <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
            <button
              type="button"
              onClick={onOpenMarkerAnalysis}
              className="text-[#64748B] hover:text-[#0B1E38] transition-colors whitespace-nowrap cursor-pointer"
            >
              Video Marker Analysis
            </button>
            <span aria-hidden="true" className="text-[#CBD5E1]">
              ·
            </span>
            <button
              type="button"
              onClick={onOpenClinicianPortal}
              className="text-[#64748B] hover:text-[#0B1E38] transition-colors whitespace-nowrap cursor-pointer"
            >
              Clinician Portal
            </button>
          </div>
        )}
      </footer>

      {/* Secondary Previous Assessment Comparison Modal */}
      {comparisonOpen && (
        <div
          className="fixed inset-0 z-50 bg-[#0B1E38]/40 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="comparison-title"
        >
          <div className="bg-white rounded-2xl border border-[#E2E8F0] w-full max-w-3xl max-h-[86vh] overflow-hidden flex flex-col">
            <div className="px-6 py-5 border-b border-[#E2E8F0] flex items-center justify-between gap-4">
              <div>
                <h2
                  id="comparison-title"
                  className="font-display text-xl font-bold text-[#0B1E38]"
                >
                  Previous Assessment Comparison
                </h2>
                {comparison && (
                  <p className="text-sm text-[#64748B] mt-0.5">
                    {comparison.protocolTitle} · {formatReportDate(comparison.previousDate)} vs.{' '}
                    {formatReportDate(comparison.currentDate)}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setComparisonOpen(false)}
                className="p-2 text-[#64748B] hover:text-[#0B1E38] rounded-lg cursor-pointer"
                aria-label="Close comparison"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-5">
              {comparisonLoading && (
                <p className="text-center py-8 text-sm text-[#64748B]">
                  Loading matching assessment...
                </p>
              )}

              {!comparisonLoading && comparison && (
                <>
                  {comparison.qualityWarning && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                      {comparison.qualityWarning}
                    </div>
                  )}

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-[#E2E8F0] text-xs text-[#64748B]">
                          <th className="py-2.5 pr-4 font-medium">Measurement</th>
                          <th className="py-2.5 px-3 font-medium">
                            Previous ({formatReportDate(comparison.previousDate)})
                          </th>
                          <th className="py-2.5 px-3 font-medium">
                            Current ({formatReportDate(comparison.currentDate)})
                          </th>
                          <th className="py-2.5 pl-3 font-medium text-right">
                            Numerical Change
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F1F5F9]">
                        {comparison.items.map((item) => (
                          <tr key={item.measurementKey}>
                            <td className="py-3 pr-4 font-medium text-[#0B1E38]">
                              {item.measurementName}
                              {item.note && (
                                <p className="text-xs font-normal text-[#64748B] mt-0.5">
                                  {item.note}
                                </p>
                              )}
                            </td>
                            <td className="py-3 px-3 font-mono tabular-nums text-[#475569]">
                              {item.previousValue !== null
                                ? `${item.previousValue} ${item.unit}`
                                : 'Unavailable'}
                            </td>
                            <td className="py-3 px-3 font-mono tabular-nums text-[#0B1E38] font-medium">
                              {item.currentValue !== null
                                ? `${item.currentValue} ${item.unit}`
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

                  <p className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3 text-xs text-[#475569] leading-relaxed">
                    {comparison.notice}
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
