import { useState } from 'react';
import { MarkerAnalysis, type MarkerResult } from 'kneesense-markers';
import 'kneesense-markers/styles.css';

export function VideoAnalysisTab() {
  const [result, setResult] = useState<MarkerResult | null>(null);
  return <section>
    <MarkerAnalysis apiBase="/api/marker-analysis" onResult={setResult} />
    {result && <aside>Analysis for {result.sessionId}: {result.metrics.cycles.length} gait cycles</aside>}
  </section>;
}
