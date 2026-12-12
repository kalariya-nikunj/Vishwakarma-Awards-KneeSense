import type {
  AssessmentComparison,
  AssessmentReport,
  CalibrationState,
  ClinicianSessionDetail,
  ProtocolId,
  RecentActivityItem,
  ReferenceRangeRecord,
  WalkingProtocol,
} from '../types/kneesense';

async function apiJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function fetchProtocols(): Promise<WalkingProtocol[]> {
  const data = await apiJson<{ protocols: WalkingProtocol[] }>('/api/protocols');
  return data.protocols;
}

export async function startAssessment(
  protocolId: ProtocolId,
  participantCode?: string
): Promise<{
  assessmentId: string;
  protocolId: ProtocolId;
  protocolTitle: string;
  targetDurationSec: number;
  startedAt: string;
}> {
  return apiJson('/api/assessments/start', {
    method: 'POST',
    body: JSON.stringify({ protocolId, participantCode }),
  });
}

export async function fetchLiveRecordingStatus(assessmentId: string): Promise<{
  active: boolean;
  elapsedSec: number;
  sampleCount: number;
}> {
  return apiJson(`/api/assessments/${encodeURIComponent(assessmentId)}/live-status`);
}

export async function stopAssessment(
  assessmentId: string,
  externalWalkTimeSec?: number
): Promise<{
  assessmentId: string;
  status: string;
  durationSec: number;
  sampleCount: number;
}> {
  return apiJson(`/api/assessments/${encodeURIComponent(assessmentId)}/stop`, {
    method: 'POST',
    body: JSON.stringify(
      externalWalkTimeSec !== undefined ? { externalWalkTimeSec } : {}
    ),
  });
}

export async function analyzeAssessment(assessmentId: string): Promise<AssessmentReport> {
  const data = await apiJson<{ report: AssessmentReport }>(
    `/api/assessments/${encodeURIComponent(assessmentId)}/analyze`,
    { method: 'POST' }
  );
  return data.report;
}

export async function generateAIReport(
  assessmentId: string,
  regenerate = false
): Promise<AssessmentReport> {
  const data = await apiJson<{ report: AssessmentReport }>(
    `/api/assessments/${encodeURIComponent(assessmentId)}/ai-report`,
    {
      method: 'POST',
      body: JSON.stringify({ regenerate }),
    }
  );
  return data.report;
}

export async function fetchRecentActivities(limit = 5): Promise<RecentActivityItem[]> {
  const data = await apiJson<{ activities: RecentActivityItem[] }>(
    `/api/assessments/recent?limit=${encodeURIComponent(String(limit))}`
  );
  return data.activities;
}

export async function fetchAssessmentReport(assessmentId: string): Promise<AssessmentReport> {
  const data = await apiJson<{ report: AssessmentReport }>(
    `/api/assessments/${encodeURIComponent(assessmentId)}`
  );
  return data.report;
}

export async function sendAssessmentToDoctor(
  assessmentId: string,
  doctorRecipient?: string
): Promise<AssessmentReport> {
  const data = await apiJson<{ report: AssessmentReport }>(
    `/api/assessments/${encodeURIComponent(assessmentId)}/send-to-doctor`,
    {
      method: 'POST',
      body: JSON.stringify(doctorRecipient ? { doctorRecipient } : {}),
    }
  );
  return data.report;
}

export async function fetchAssessmentComparison(
  assessmentId: string,
  previousId?: string
): Promise<AssessmentComparison> {
  const query = previousId ? `?previousId=${encodeURIComponent(previousId)}` : '';
  const data = await apiJson<{ comparison: AssessmentComparison }>(
    `/api/assessments/${encodeURIComponent(assessmentId)}/compare${query}`
  );
  return data.comparison;
}

export async function downloadAssessmentPdf(assessmentId: string): Promise<void> {
  const res = await fetch(
    `/api/assessments/${encodeURIComponent(assessmentId)}/report.pdf`
  );
  if (!res.ok) {
    throw new Error('Could not generate the PDF report. Please try again.');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `KneeSense_Report_${assessmentId}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// CLINICIAN / RESEARCH API (In-memory Bearer Token Auth)
// ============================================================================

export async function fetchClinicianAuthStatus(): Promise<{
  configured: boolean;
  source: 'env' | 'claimed' | 'unclaimed';
}> {
  return apiJson('/api/clinician/auth/status');
}

export async function setupClinicianPasscode(passcode: string): Promise<string> {
  const data = await apiJson<{ token: string }>('/api/clinician/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ passcode }),
  });
  return data.token;
}

export async function loginClinician(passcode: string): Promise<string> {
  const data = await apiJson<{ token: string }>('/api/clinician/auth/login', {
    method: 'POST',
    body: JSON.stringify({ passcode }),
  });
  return data.token;
}

export async function logoutClinician(token: string): Promise<void> {
  await apiJson('/api/clinician/auth/logout', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function fetchClinicianAssessments(
  token: string
): Promise<AssessmentReport[]> {
  const data = await apiJson<{ assessments: AssessmentReport[] }>(
    '/api/clinician/assessments',
    { headers: { Authorization: `Bearer ${token}` } }
  );
  return data.assessments;
}

export async function fetchClinicianSessionDetail(
  token: string,
  assessmentId: string
): Promise<ClinicianSessionDetail> {
  const data = await apiJson<{ detail: ClinicianSessionDetail }>(
    `/api/clinician/assessments/${encodeURIComponent(assessmentId)}/detail`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  return data.detail;
}

export async function downloadRawCsv(token: string, assessmentId: string): Promise<void> {
  const res = await fetch(
    `/api/clinician/assessments/${encodeURIComponent(assessmentId)}/raw.csv`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    throw new Error('Could not export raw CSV recording.');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `KneeSense_Raw_${assessmentId}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function fetchCalibrationState(token: string): Promise<CalibrationState> {
  const data = await apiJson<{ calibration: CalibrationState }>(
    '/api/clinician/calibration',
    { headers: { Authorization: `Bearer ${token}` } }
  );
  return data.calibration;
}

export async function updateCalibration(
  token: string,
  payload: Record<string, unknown>
): Promise<CalibrationState> {
  const data = await apiJson<{ calibration: CalibrationState }>(
    '/api/clinician/calibration',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    }
  );
  return data.calibration;
}

export async function fetchReferenceRanges(
  token: string,
  protocolId?: ProtocolId
): Promise<ReferenceRangeRecord[]> {
  const query = protocolId ? `?protocolId=${encodeURIComponent(protocolId)}` : '';
  const data = await apiJson<{ referenceRanges: ReferenceRangeRecord[] }>(
    `/api/clinician/reference-ranges${query}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  return data.referenceRanges;
}

export async function saveReferenceRange(
  token: string,
  id: string,
  payload: {
    lowerLimit: number | null;
    upperLimit: number | null;
    populationCriteria: string;
    scientificSource: string;
    version: string;
    approvedForPatient: boolean;
  }
): Promise<ReferenceRangeRecord> {
  const data = await apiJson<{ referenceRange: ReferenceRangeRecord }>(
    `/api/clinician/reference-ranges/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    }
  );
  return data.referenceRange;
}
