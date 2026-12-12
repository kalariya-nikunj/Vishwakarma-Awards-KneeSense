import { useState } from 'react';
import { Check, ChevronRight, Send, X } from 'lucide-react';
import type { OverallActivityStatus, RecentActivityItem } from '../types/kneesense';

interface RecentActivityDashboardProps {
  activities: RecentActivityItem[];
  loading: boolean;
  onViewReport: (assessmentId: string) => void;
  onSendToDoctor: (assessmentId: string, doctorRecipient: string) => Promise<void>;
}

function formatShortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function OverallStatusReadout({
  overallStatus,
  belowCount,
  aboveCount,
}: {
  overallStatus: OverallActivityStatus;
  belowCount: number;
  aboveCount: number;
}) {
  if (overallStatus === 'NORMAL') {
    return (
      <div className="flex flex-col">
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0F766E] whitespace-nowrap">
          <span aria-hidden="true">●</span>
          Normal
        </span>
        <span className="text-xs text-[#64748B]">All values within range</span>
      </div>
    );
  }

  if (overallStatus === 'OUTSIDE_RANGE') {
    const outsideTotal = belowCount + aboveCount;
    return (
      <div className="flex flex-col">
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#B45309] whitespace-nowrap">
          <span aria-hidden="true">▲</span>
          Not Normal
        </span>
        <span className="text-xs text-[#64748B] tabular-nums">
          {outsideTotal} {outsideTotal === 1 ? 'value' : 'values'} outside range
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#475569] whitespace-nowrap">
        <span aria-hidden="true">—</span>
        Incomplete
      </span>
      <span className="text-xs text-[#64748B]">Unable to classify</span>
    </div>
  );
}

export default function RecentActivityDashboard({
  activities,
  loading,
  onViewReport,
  onSendToDoctor,
}: RecentActivityDashboardProps) {
  const [sendTarget, setSendTarget] = useState<RecentActivityItem | null>(null);
  const [doctorInput, setDoctorInput] = useState('Dr. Priya Nair (Physiotherapy)');
  const [sending, setSending] = useState(false);

  const normalCount = activities.filter((a) => a.overallStatus === 'NORMAL').length;
  const sentCount = activities.filter((a) => a.sentToDoctor).length;

  const handleConfirmSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sendTarget || sending) return;
    setSending(true);
    try {
      await onSendToDoctor(sendTarget.id, doctorInput.trim());
      setSendTarget(null);
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-labelledby="recent-activity-heading"
      className="w-full mt-12 pt-10 border-t border-[#E2E8F0]"
    >
      {/* Simple Header + Clean Unboxed Metadata */}
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 mb-6">
        <h2
          id="recent-activity-heading"
          className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[#0B1E38]"
        >
          Recent Activity
        </h2>

        {!loading && activities.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-[#64748B] tabular-nums">
            <span>Last {activities.length} activities</span>
            <span aria-hidden="true">·</span>
            <span className="text-[#0F766E] font-medium">{normalCount} Normal</span>
            <span aria-hidden="true">·</span>
            <span>{sentCount} Sent to doctor</span>
          </div>
        )}
      </div>

      {/* Clean Single-Elevation Activity List */}
      <div className="rounded-2xl border border-[#E2E8F0] bg-white overflow-hidden">
        {loading ? (
          <div className="px-6 py-10 text-center text-sm text-[#64748B]">
            Loading recent activities...
          </div>
        ) : activities.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-[#64748B]">
            No walking assessments recorded yet. Press START ASSESSMENT above to begin.
          </div>
        ) : (
          <ul className="divide-y divide-[#E2E8F0]">
            {activities.map((item) => (
              <li
                key={item.id}
                className="px-5 sm:px-6 py-4.5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-[#FAFCFF] transition-colors"
              >
                {/* 1. Activity Name & Date */}
                <div className="min-w-0 md:w-[34%]">
                  <button
                    type="button"
                    onClick={() => onViewReport(item.id)}
                    className="text-left group cursor-pointer"
                  >
                    <p className="font-display text-base font-semibold text-[#0B1E38] group-hover:text-[#1D4ED8] transition-colors truncate">
                      {item.protocolTitle}
                    </p>
                    <p className="text-xs text-[#64748B] mt-0.5 tabular-nums">
                      {formatShortDate(item.date)}
                    </p>
                  </button>
                </div>

                {/* 2. Overall Status (Normal or Not Normal) */}
                <div className="md:w-[26%]">
                  <OverallStatusReadout
                    overallStatus={item.overallStatus}
                    belowCount={item.belowRangeCount}
                    aboveCount={item.aboveRangeCount}
                  />
                </div>

                {/* 3. Doctor Status + View Report */}
                <div className="flex flex-wrap items-center justify-between md:justify-end gap-3 md:w-[40%]">
                  {item.sentToDoctor ? (
                    <div className="flex flex-col md:items-end">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1D4ED8] whitespace-nowrap">
                        <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                        Sent to Doctor
                      </span>
                      <span className="text-xs text-[#64748B] truncate max-w-[200px]">
                        {item.doctorRecipient || 'Clinician'}
                        {item.sentToDoctorAt
                          ? ` · ${formatShortDate(item.sentToDoctorAt)}`
                          : ''}
                      </span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSendTarget(item)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] border border-[#BFDBFE] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Send to Doctor
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onViewReport(item.id)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#475569] hover:text-[#0B1E38] px-2 py-2 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Report
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Simple 1-Step Send to Doctor Modal */}
      {sendTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#0B1E38]/40 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="send-doctor-title"
        >
          <div className="bg-white rounded-2xl border border-[#E2E8F0] w-full max-w-md p-6">
            <div className="flex items-start justify-between gap-4 mb-4">
              <div>
                <h3
                  id="send-doctor-title"
                  className="font-display text-lg font-bold text-[#0B1E38]"
                >
                  Send Report to Your Doctor
                </h3>
                <p className="text-xs text-[#64748B] mt-1">
                  {sendTarget.protocolTitle} · {formatShortDate(sendTarget.date)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSendTarget(null)}
                className="p-1.5 text-[#64748B] hover:text-[#0B1E38] rounded-lg cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmSend} className="space-y-4">
              <div>
                <label
                  htmlFor="doctor-recipient-input"
                  className="block text-xs font-medium text-[#475569] mb-1.5"
                >
                  Doctor or Clinic Name
                </label>
                <input
                  id="doctor-recipient-input"
                  type="text"
                  required
                  value={doctorInput}
                  onChange={(e) => setDoctorInput(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3.5 py-2.5 text-sm text-[#0B1E38] focus:border-[#1D4ED8]"
                  placeholder="e.g., Dr. Priya Nair (Physiotherapy)"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setSendTarget(null)}
                  disabled={sending}
                  className="px-4 py-2.5 text-xs font-medium text-[#475569] hover:text-[#0B1E38] rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sending}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-xs font-semibold rounded-lg cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  {sending ? 'Sending...' : 'Confirm & Send'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
