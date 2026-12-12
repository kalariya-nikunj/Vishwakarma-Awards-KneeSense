import { useState } from 'react';
import PatientFlow from './components/PatientFlow';
import ClinicianPortal from './components/ClinicianPortal';
import SensorDiagnostics from './components/SensorDiagnostics';
import { MarkerAnalysis, type MarkerResult } from '../kneesense-markers/src/index.ts';
import '../kneesense-markers/src/pages/research.css';
import '../kneesense-markers/src/standalone.css';

type AppMode = 'patient' | 'sensor_diagnostics' | 'clinician' | 'marker_analysis';

export default function App() {
  const [mode, setMode] = useState<AppMode>('patient');

  async function saveMarkerAnalysis(result: MarkerResult) {
    const response = await fetch('/api/marker-analysis/results', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(result),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || 'Could not save the marker analysis.');
    }
  }

  if (mode === 'sensor_diagnostics') {
    return <SensorDiagnostics onExitToPatient={() => setMode('patient')} />;
  }

  if (mode === 'clinician') {
    return <ClinicianPortal onExitToPatient={() => setMode('patient')} />;
  }

  if (mode === 'marker_analysis') {
    return (
      <main className="min-h-screen bg-[#F8FAFC] p-4 sm:p-8">
        <div className="mx-auto max-w-7xl space-y-4">
          <button
            type="button"
            onClick={() => setMode('patient')}
            className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-sm font-semibold text-[#0B1E38] hover:bg-[#F1F5F9]"
          >
            ← Back to KneeSense
          </button>
          <MarkerAnalysis apiBase="/api/marker-analysis" onResult={saveMarkerAnalysis} />
        </div>
      </main>
    );
  }

  return (
    <PatientFlow
      onOpenClinicianPortal={() => setMode('clinician')}
      onOpenSensorDiagnostics={() => setMode('sensor_diagnostics')}
      onOpenMarkerAnalysis={() => setMode('marker_analysis')}
    />
  );
}
