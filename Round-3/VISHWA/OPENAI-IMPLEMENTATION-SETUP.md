# KneeSense OpenAI report integration

This patch adds an optional GPT-generated narrative to the existing Vishwa assessment report. The existing sensor processing and reference-range comparison remain deterministic and unchanged.

## Apply the patch

1. Close the running Vishwa app.
2. Extract the ZIP so its `Vishwa` folder merges into your existing `D:\Vishwa` folder. When Windows asks, replace the files in the destination.
3. Do not delete or replace your existing `D:\Vishwa\.env` file. The patch contains `.env.example`, not `.env`.

## Configure your API key

Open PowerShell:

```powershell
notepad D:\Vishwa\.env
```

Keep every existing setting in that file. Add these two lines at the bottom:

```env
OPENAI_API_KEY=PASTE_YOUR_OWN_API_KEY_HERE
OPENAI_MODEL=gpt-6.2-sol
```

Replace the placeholder locally with your API key. Do not send the key in chat, put it in a React/Vite variable, or commit it to Git. The key is read only by the Node backend from `process.env`. Your existing `.gitignore` ignores `.env*` while allowing `.env.example`.

`gpt-6.2-sol` is the default model selected for this implementation, with medium reasoning effort. Current OpenAI deployment guidance recommends this model for most API workflows. Change `OPENAI_MODEL` only to a model ID that your API project can access.

## Run Vishwa

```powershell
cd D:\Vishwa
npm run dev
```

Open `http://localhost:3000`.

No new npm package is required for the OpenAI call: the Node backend uses native `fetch` and the Responses API.

## Test one assessment

1. Start Vishwa and complete a walking assessment as usual.
2. On the preparation screen, tick **Optional GPT explanation** only when you agree to send a de-identified summary of the calculated movement measurements and data-quality fields to OpenAI.
3. Stop the assessment. Vishwa calculates the sensor metrics and data-quality checks first.
4. With consent, the Node backend sends those summary values to OpenAI and stores the schema-validated narrative in the local SQLite assessment row.
5. The report screen shows the measurement reference chart and GPT Research Summary. Download the PDF to include the chart and AI narrative.
6. If the API request fails, the deterministic report remains available. The report screen offers a retry while consent remains enabled.

## Files changed

- `server/ai-report.ts` — new server-only OpenAI Responses API client, de-identified input builder, strict JSON schema, output validation, source-aware safeguards, error handling, and local persistence.
- `server/db.ts` — safe SQLite migrations adding `assessments.ai_report_json` and `assessments.data_source`.
- `server/hardware.ts` — records whether the Node assessment received external frames or used its built-in simulated fallback.
- `server/processing.ts` — reads the saved AI report back into the assessment report object.
- `server.ts` — adds `POST /api/assessments/:id/ai-report`.
- `server/pdf.ts` — adds approved-reference measurement chart and GPT narrative to the PDF.
- `src/types/kneesense.ts` — adds the structured AI report type.
- `src/lib/api.ts` — adds the frontend API call.
- `src/components/PatientFlow.tsx` — optional consent, automatic generation after deterministic analysis, retry action, reference-range chart, AI narrative, and a clear demo/unverified-source warning.
- `src/components/PatientSensorConnect.tsx` — allows the patient flow to continue when either thigh or shank sensor is streaming; warns that two-sensor measurements may be unavailable.
- `src/components/ClinicianPortal.tsx` — displays the GPT research note and sensor-source warning in the clinician session view.
- `.env.example` — documents `OPENAI_API_KEY` and `OPENAI_MODEL`.

## What is sent to OpenAI

Only the assessment protocol, recorded data-source label, quality summary/notes, calculated measurement values, and any already-approved movement reference intervals. Participant code, assessment ID, raw CSV recording, and raw sensor waveform are not included in the request.


## Important: simulated fallback vs verified sensor data

The uploaded Vishwa source contains a built-in simulated frame generator in `server/hardware.ts`. It produces demo frames unless the Node assessment receives external frames through `POST /api/assessments/:id/frames`. The patch records that fact in SQLite and the report:

- `EXTERNAL_SENSOR_STREAM` means that external frames reached the Node assessment endpoint.
- `SIMULATED_DEMO_DATA` means the built-in synthetic stream was used because the Node endpoint received no external frames.
- `UNKNOWN` is used for older sessions whose source was not recorded.

Patient and clinician screens, PDFs, and GPT narratives now visibly flag simulated or unknown sessions. For those sessions, the GPT summary is forcibly rewritten as demo/unverified output after the API response; it cannot present those values as a participant's measured movement. This is especially important because merely seeing one pod in the BLE connection screen does not, by itself, prove that sensor frames are being forwarded into the report-processing service.

The one-sensor gate only allows the patient flow to continue with either KS-THIGH or KS-SHANK streaming. It does not make a one-sensor knee angle available. Values requiring both segment IMUs or plantar FSR data must remain unavailable unless the acquisition and quality pipeline actually provides them.

## Clinical and research boundary

- The `LOW`, `NORMAL`, and `HIGH` labels compare a movement measurement with the corresponding approved movement reference range already stored in Vishwa. They are not OA thresholds.
- The report always sets **OA status: NOT DETERMINED**. GPT does not calculate an OA probability or positive/negative diagnosis.
- The chart visualizes only quality-valid measured values with approved lower and upper reference limits. It is not an OA score.
- The paper cited in the narrative is: *A Wearable System for Knee Osteoarthritis: Based on Multimodal Physiological Signal Assessment and Intelligent Rehabilitation*, Sensors, 2025, 25, 7334, https://doi.org/10.3390/s25237334. The paper's eight pressure-sensing locations and additional modalities differ from this prototype. It is methodological context, not clinical validation of KneeSense; its thresholds, accuracy, and participant outcomes are not copied into the KneeSense report.
- A single KS-THIGH IMU cannot provide a valid thigh-to-shank knee flexion angle by itself. This integration does not repair a sensor/BLE connection problem or create missing measurements.

## Local checks performed on this patch

- `npm run lint` (TypeScript `tsc --noEmit`): passed in a reconstructed copy of the supplied project.
- `npm run build`: could not be verified in this Linux test environment because the supplied `node_modules` archive contains platform-specific Rolldown bindings without the Linux native binding. This is an environment/package-platform issue, not proof that the Windows build fails. Run the build on the Windows Vishwa machine if you want a production bundle.
- A live OpenAI request was not executed here. It requires your private API key and your API project's access to the configured model.
