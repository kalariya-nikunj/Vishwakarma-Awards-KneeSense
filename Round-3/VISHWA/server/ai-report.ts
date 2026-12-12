import type { AIReport, AssessmentReport } from '../src/types/kneesense.ts';
import { db } from './db.ts';
import { getAssessmentReport } from './processing.ts';

const DEFAULT_MODEL = 'gpt-6.2-sol';
const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

const RESEARCH_CONTEXT = {
  citation:
    'A Wearable System for Knee Osteoarthritis: Based on Multimodal Physiological Signal Assessment and Intelligent Rehabilitation. Sensors. 2025;25:7334. https://doi.org/10.3390/s25237334',
  methods:
    'The paper discusses IMU-derived cadence, step count, step speed and step length, and pressure-derived impulse, peak pressure, stance/swing durations and gait-phase durations/proportions. Its wearable setup includes eight plantar-pressure sensing locations and other modalities; it is not the same hardware configuration as this KneeSense prototype.',
  boundary:
    'Use this paper only as methodological research context. Do not import its thresholds, measurement values, model performance, or clinical conclusions into this individual report. This KneeSense report does not collect sEMG. A similarity to a published gait feature is not evidence that an individual has knee osteoarthritis.',
};

const REPORT_RESEARCH_CONTEXT =
  'Research context: “A Wearable System for Knee Osteoarthritis: Based on Multimodal Physiological Signal Assessment and Intelligent Rehabilitation” (Sensors. 2025;25:7334; DOI: 10.3390/s25237334) discusses IMU-derived cadence, step count, step speed and step length, together with pressure-derived impulse, peak pressure and stance/swing or gait-phase timing. The paper used a different multimodal configuration, including eight plantar-pressure sensing locations and sEMG. KneeSense uses its own four-channel plantar FSR and IMU pipeline; therefore the paper is methodological context only. Its reference values, thresholds, accuracy and conclusions are not transferred to this participant or treated as KneeSense validation. This project report does not include sEMG.';

const AI_REPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    headline: { type: 'string' },
    plainLanguageSummary: { type: 'string' },
    movementFindings: { type: 'array', items: { type: 'string' } },
    dataQualityInterpretation: { type: 'string' },
    researchContext: { type: 'string' },
    expectedResearchOutcome: { type: 'string' },
    expectedFollowUp: { type: 'array', items: { type: 'string' } },
    limitations: { type: 'array', items: { type: 'string' } },
    oaStatus: { type: 'string', enum: ['NOT_DETERMINED'] },
    oaStatusExplanation: { type: 'string' },
  },
  required: [
    'headline',
    'plainLanguageSummary',
    'movementFindings',
    'dataQualityInterpretation',
    'researchContext',
    'expectedResearchOutcome',
    'expectedFollowUp',
    'limitations',
    'oaStatus',
    'oaStatusExplanation',
  ],
} as const;

type OpenAIResponse = {
  status?: string;
  output_text?: string;
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string; refusal?: string }>;
  }>;
  error?: { message?: string };
  incomplete_details?: { reason?: string };
};

function buildDeidentifiedInput(report: AssessmentReport) {
  return {
    protocol: report.protocolTitle,
    assessmentStatus: report.status,
    dataSource: report.dataSource,
    durationSeconds: report.dataQuality.durationSec,
    dataQuality: {
      overallValid: report.dataQuality.overallValid,
      calibrationValid: report.dataQuality.calibrationValid,
      samplingRateHz: report.dataQuality.samplingRateHz,
      detectedStrides: report.dataQuality.detectedStrides,
      packetLossPercent: report.dataQuality.packetLossPct,
      synchronizationOffsetMs: report.dataQuality.syncOffsetMs,
      activeFsrChannels: report.dataQuality.fsrChannelsActive,
      notes: report.dataQuality.notes,
    },
    measurements: report.measurements.map((measurement) => ({
      metric: measurement.measurementName,
      value:
        measurement.qualityValid && measurement.measuredValue !== null
          ? measurement.measuredValue
          : null,
      unit: measurement.unit,
      qualityValid: measurement.qualityValid,
      qualityNote: measurement.qualityNote,
      classification:
        measurement.qualityValid && measurement.approvedForPatient
          ? measurement.classification
          : 'UNAVAILABLE',
      approvedReferenceRange:
        measurement.approvedForPatient &&
        measurement.lowerLimit !== null &&
        measurement.upperLimit !== null
          ? {
              lower: measurement.lowerLimit,
              upper: measurement.upperLimit,
              unit: measurement.unit,
              population: measurement.populationCriteria,
              source: measurement.referenceSource,
              version: measurement.referenceVersion,
            }
          : null,
    })),
    researchContext: RESEARCH_CONTEXT,
    interpretationRules: [
      'Use only the supplied measurements; do not estimate or invent missing values.',
      'A LOW/NORMAL/HIGH label is only a comparison with the supplied approved movement reference interval. It is not an OA threshold.',
      'If overall data quality is invalid, explain that conclusions are limited. Mention which measurements are unavailable.',
      'Never calculate an OA probability, risk score, diagnosis, or positive/negative screening result.',
      'Do not give medication, treatment, or exercise prescriptions.',
      'expectedResearchOutcome must describe a cautious research-level expectation for what repeated, quality-controlled movement sessions could help evaluate; it must not predict this participant’s future condition or invent expected numeric values.',
      'Expected follow-up means what to re-measure in a future session, not a predicted disease outcome.',
      'Do not claim bilateral comparison, left/right asymmetry, or longitudinal change from a single session.',
      'If dataSource is SIMULATED_DEMO_DATA or UNKNOWN, clearly describe the output as demo/unverified data and do not interpret any measurement as participant movement. The application also enforces this rule after generation.',
      'Use plain, cautious language suitable for a patient and clinician.',
    ],
  };
}

function extractOutputText(response: OpenAIResponse): string {
  if (typeof response.output_text === 'string' && response.output_text.trim()) {
    return response.output_text.trim();
  }

  const chunks: string[] = [];
  for (const item of response.output ?? []) {
    for (const content of item.content ?? []) {
      if (content.type === 'refusal') {
        throw new Error('The AI provider declined to generate this report.');
      }
      if (content.type === 'output_text' && typeof content.text === 'string') {
        chunks.push(content.text);
      }
    }
  }
  return chunks.join('\n').trim();
}

function validateAIReport(
  value: unknown,
  dataSource: AssessmentReport['dataSource']
): Omit<AIReport, 'model' | 'generatedAt'> {
  if (typeof value !== 'object' || value === null) {
    throw new Error('The AI provider returned an invalid report structure.');
  }
  const candidate = value as Record<string, unknown>;
  const stringFields = [
    'headline',
    'plainLanguageSummary',
    'dataQualityInterpretation',
    'researchContext',
    'expectedResearchOutcome',
    'oaStatusExplanation',
  ];
  for (const field of stringFields) {
    if (typeof candidate[field] !== 'string') {
      throw new Error(`The AI report is missing the required field: ${field}.`);
    }
  }
  const arrayFields = ['movementFindings', 'expectedFollowUp', 'limitations'];
  for (const field of arrayFields) {
    if (
      !Array.isArray(candidate[field]) ||
      !(candidate[field] as unknown[]).every((item) => typeof item === 'string')
    ) {
      throw new Error(`The AI report contains an invalid list: ${field}.`);
    }
  }
  if (candidate.oaStatus !== 'NOT_DETERMINED') {
    throw new Error('The AI report attempted to provide an unsupported OA result.');
  }

  const isVerifiedExternalStream = dataSource === 'EXTERNAL_SENSOR_STREAM';
  const sourceWarning =
    dataSource === 'SIMULATED_DEMO_DATA'
      ? 'This assessment used simulated demo data generated by the Vishwa server because no external sensor frames were received by its assessment endpoint. These values do not represent a participant’s measured movement.'
      : dataSource === 'UNKNOWN'
        ? 'The acquisition source for this older or incomplete assessment is not recorded. Treat all reported values as unverified until the sensor data source is confirmed.'
        : '';

  return {
    headline: isVerifiedExternalStream
      ? (candidate.headline as string)
      : `DEMO / UNVERIFIED DATA — ${candidate.headline as string}`,
    plainLanguageSummary: isVerifiedExternalStream
      ? (candidate.plainLanguageSummary as string)
      : `${sourceWarning} The generated explanation is limited to checking the software report workflow and must not be interpreted as a participant-level movement assessment.`,
    movementFindings: isVerifiedExternalStream
      ? (candidate.movementFindings as string[])
      : (candidate.movementFindings as string[]).map((item) => `Demo output only: ${item}`),
    dataQualityInterpretation: isVerifiedExternalStream
      ? (candidate.dataQualityInterpretation as string)
      : sourceWarning,
    researchContext: REPORT_RESEARCH_CONTEXT,
    expectedResearchOutcome: isVerifiedExternalStream
      ? (candidate.expectedResearchOutcome as string)
      : 'This session can be used to evaluate the software calculation and reporting workflow only. It cannot establish a participant-specific movement outcome or predict a clinical result.',
    expectedFollowUp: isVerifiedExternalStream
      ? (candidate.expectedFollowUp as string[])
      : [
          'Verify that validated sensor packets are forwarded into the Vishwa assessment endpoint before recording a participant session.',
          'Repeat the protocol only after live acquisition, calibration, and data-quality checks have been confirmed.',
        ],
    limitations: isVerifiedExternalStream
      ? (candidate.limitations as string[])
      : [
          ...(candidate.limitations as string[]),
          sourceWarning,
          'Do not use demo or unverified-source values for patient interpretation, clinical decisions, model training, or research conclusions.',
        ],
    oaStatus: 'NOT_DETERMINED',
    oaStatusExplanation:
      'OA status cannot be determined by KneeSense. No clinically validated OA classifier or participant-level diagnostic validation is implemented.',
  };
}

export async function generateAndPersistAIReport(
  assessmentId: string,
  force = false
): Promise<AssessmentReport> {
  const row = db.prepare('SELECT id, ai_report_json FROM assessments WHERE id = ?').get(
    assessmentId
  ) as { id: string; ai_report_json: string | null } | undefined;

  if (!row) {
    throw new Error('Assessment session not found.');
  }

  const existingReport = row.ai_report_json ? JSON.parse(row.ai_report_json) as AIReport : null;
  if (existingReport && !force) {
    const current = getAssessmentReport(assessmentId);
    if (current) return current;
  }

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'OpenAI is not configured. Add OPENAI_API_KEY to the Vishwa/.env file, then restart the server.'
    );
  }

  const report = getAssessmentReport(assessmentId);
  if (!report) {
    throw new Error('Assessment report not found. Analyze the assessment before generating AI insights.');
  }
  if (report.status === 'recording' || report.status === 'analyzing') {
    throw new Error('Complete deterministic assessment analysis before generating AI insights.');
  }

  const model = process.env.OPENAI_MODEL?.trim() || DEFAULT_MODEL;
  const input = buildDeidentifiedInput(report);
  const systemPrompt = [
    'You write a structured, research-support explanation for KneeSense, a wearable movement-assessment prototype.',
    'You are not diagnosing, screening, or predicting a medical condition.',
    'It is mandatory that oaStatus remains NOT_DETERMINED and that you explain no OA diagnosis can be made from this report.',
    'Do not invent any metric, reference interval, statistical significance, accuracy, probability, or clinical threshold.',
    'Do not describe the supplied movement reference intervals as OA-specific thresholds.',
    'Treat the research paper as methodological context only. Its hardware, population, and methods differ from this prototype.',
    'Do not imply that this software is clinically validated. Do not recommend treatment, medication, or prescribe exercises.',
    'Use calm, patient-friendly language. Make limitations explicit and suggest repeat measurement or clinician review where appropriate.',
    'When quality is insufficient, say so directly and avoid drawing conclusions from invalid or unavailable measurements.',
  ].join(' ');

  let response: Response;
  try {
    response = await fetch(OPENAI_RESPONSES_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        model,
        reasoning: { effort: 'medium' },
        store: false,
        max_output_tokens: 1800,
        input: [
          { role: 'system', content: [{ type: 'input_text', text: systemPrompt }] },
          { role: 'user', content: [{ type: 'input_text', text: JSON.stringify(input) }] },
        ],
        text: {
          format: {
            type: 'json_schema',
            name: 'kneesense_ai_assessment_report',
            strict: true,
            schema: AI_REPORT_SCHEMA,
          },
        },
      }),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error('The AI report request timed out. Please retry.');
    }
    throw new Error('Could not connect to the OpenAI API. Check your internet connection and retry.');
  }

  const responseBody = (await response.json().catch(() => ({}))) as OpenAIResponse;
  if (!response.ok) {
    const detail = responseBody.error?.message || `HTTP ${response.status}`;
    throw new Error(`OpenAI request failed: ${detail}`);
  }
  if (responseBody.status === 'incomplete') {
    throw new Error(
      `The AI report was incomplete (${responseBody.incomplete_details?.reason || 'unknown reason'}). Please retry.`
    );
  }

  const outputText = extractOutputText(responseBody);
  if (!outputText) {
    throw new Error('The AI provider returned an empty report. Please retry.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(outputText);
  } catch {
    throw new Error('The AI provider returned unreadable report data. Please retry.');
  }

  const validated = validateAIReport(parsed, report.dataSource);
  const aiReport: AIReport = {
    ...validated,
    model,
    generatedAt: new Date().toISOString(),
  };

  db.prepare('UPDATE assessments SET ai_report_json = ? WHERE id = ?').run(
    JSON.stringify(aiReport),
    assessmentId
  );

  const updated = getAssessmentReport(assessmentId);
  if (!updated) {
    throw new Error('AI report was generated, but the assessment could not be reloaded.');
  }
  return updated;
}
