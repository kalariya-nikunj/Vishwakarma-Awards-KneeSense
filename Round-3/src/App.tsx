import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Footprints,
  Gauge,
  History,
  LayoutDashboard,
  Radio,
  SlidersHorizontal
} from 'lucide-react';
import type {
  ImuCalibrationParams,
  SessionRecord,
  SystemConfig
} from './types/kneesense';
import { OverviewPage } from './pages/OverviewPage';
import { LiveMonitorPage } from './pages/LiveMonitorPage';
import { KneeMovementPage } from './pages/KneeMovementPage';
import { GaitAnalysisPage } from './pages/GaitAnalysisPage';
import { PressurePage } from './pages/PressurePage';
import { HistoryComparisonPage } from './pages/HistoryComparisonPage';
import { DeviceSetupPage } from './pages/DeviceSetupPage';

type NavKey = 'overview' | 'live' | 'knee' | 'gait' | 'pressure' | 'history' | 'setup';

const NAV_ITEMS: Array<{ key: NavKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard },
  { key: 'live', label: 'Live Monitoring', icon: Radio },
  { key: 'knee', label: 'Knee Movement', icon: Activity },
  { key: 'gait', label: 'Gait Analysis', icon: Footprints },
  { key: 'pressure', label: 'Pressure Map', icon: Gauge },
  { key: 'history', label: 'History & Compare', icon: History },
  { key: 'setup', label: 'Device & Calibration', icon: SlidersHorizontal }
];

export default function App() {
  const [activePage, setActivePage] = useState<NavKey>('overview');
  const [config, setConfig] = useState<SystemConfig | null>(null);
  const [calibrations, setCalibrations] = useState<ImuCalibrationParams[]>([]);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [cfgRes, sessRes] = await Promise.all([fetch('/api/config'), fetch('/api/sessions')]);
      if (!cfgRes.ok || !sessRes.ok) throw new Error('Failed to load local KneeSense backend state.');
      const cfgData = await cfgRes.json();
      const sessData = await sessRes.json();

      setConfig(cfgData.config);
      setCalibrations(cfgData.calibrations);
      setBridgeConnected(Boolean(cfgData.bridge?.connected));
      setSessions(sessData.sessions);
      setActiveSessionId((prev) => {
        if (prev && sessData.sessions.some((s: SessionRecord) => s.id === prev)) return prev;
        return sessData.sessions[0]?.id ?? null;
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Listen to optional local WebSocket telemetry status from server.ts
  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}/ws/stream`);
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'status' && msg.bridge) {
          setBridgeConnected(Boolean(msg.bridge.connected));
        } else if (msg.type === 'hardware_batch') {
          setBridgeConnected(true);
        }
      } catch {
        // Ignore non-JSON frames
      }
    };
    return () => ws.close();
  }, []);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null;

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Persistent Research Sidebar */}
      <aside className="w-60 shrink-0 bg-white border-r border-slate-200 flex flex-col justify-between sticky top-0 h-screen">
        <div className="p-4 space-y-6">
          {/* Brand Wordmark */}
          <div className="px-2 pt-1">
            <div className="text-lg font-bold tracking-tight text-slate-900">KneeSense</div>
            <div className="text-[11px] font-mono text-slate-500 mt-0.5">
              VK26-IITI-HT-0186 · Research
            </div>
          </div>

          {/* Primary Navigation */}
          <nav className="space-y-1" aria-label="KneeSense Navigation">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activePage === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActivePage(item.key)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-sky-50 text-sky-800 border border-sky-200/80'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 border border-transparent'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Active Session Selector & Research Scope Notice */}
        <div className="p-4 border-t border-slate-200 space-y-3">
          <div>
            <label
              htmlFor="sidebar-session-select"
              className="block text-[11px] font-medium text-slate-500 mb-1"
            >
              Active Session
            </label>
            <select
              id="sidebar-session-select"
              value={activeSession?.id ?? ''}
              onChange={(e) => setActiveSessionId(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-800 truncate"
            >
              {sessions.length === 0 ? (
                <option value="">No saved sessions</option>
              ) : (
                sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id} · {s.participantId}
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="text-[11px] text-slate-500 leading-snug">
            Research assessment platform only. Not a clinically approved diagnostic device.
          </div>
        </div>
      </aside>

      {/* Main Content Stage */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Contextual Top Bar */}
        <header className="no-print h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-6 sticky top-0 z-20">
          <div className="flex items-center gap-2 text-xs text-slate-500 truncate">
            <span className="font-semibold text-slate-900">
              {NAV_ITEMS.find((i) => i.key === activePage)?.label}
            </span>
            {activeSession && (
              <>
                <span aria-hidden="true">/</span>
                <span className="font-mono text-slate-700">{activeSession.id}</span>
                <span aria-hidden="true">·</span>
                <span>{activeSession.participantId}</span>
                <span aria-hidden="true">·</span>
                <span className="capitalize">{activeSession.protocol.replace(/_/g, ' ')}</span>
              </>
            )}
          </div>

          <div className="flex items-center gap-4 shrink-0 text-xs">
            {activeSession?.sourceMode === 'SIMULATED_DEMO' && (
              <span className="font-mono text-amber-800 font-medium whitespace-nowrap">
                ▲ Simulated Reference Mode
              </span>
            )}
            {activeSession?.sourceMode === 'CSV_IMPORT' && (
              <span className="font-mono text-sky-800 font-medium whitespace-nowrap">
                Offline CSV Archive
              </span>
            )}
            {activeSession?.sourceMode === 'HARDWARE_BLE' && (
              <span className="font-mono text-teal-700 font-medium whitespace-nowrap">
                ● Live BLE Hardware
              </span>
            )}
            <button
              type="button"
              onClick={() => setActivePage('live')}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap"
            >
              Record Trial
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-[1360px] w-full mx-auto">
          {loading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
              Loading KneeSense local SQLite database and sensor configuration...
            </div>
          ) : error || !config ? (
            <div className="bg-red-50 border border-red-200 rounded-lg p-6 text-sm text-red-800">
              Backend connection error: {error ?? 'Missing configuration.'}
            </div>
          ) : (
            <>
              {activePage === 'overview' && (
                <OverviewPage
                  session={activeSession}
                  config={config}
                  bridgeConnected={bridgeConnected}
                  onNavigate={(p) => setActivePage(p as NavKey)}
                />
              )}
              {activePage === 'live' && (
                <LiveMonitorPage
                  config={config}
                  calibrations={calibrations}
                  bridgeConnected={bridgeConnected}
                  onSessionSaved={async (saved) => {
                    await loadAll();
                    setActiveSessionId(saved.id);
                    setActivePage('overview');
                  }}
                />
              )}
              {activePage === 'knee' && <KneeMovementPage session={activeSession} />}
              {activePage === 'gait' && <GaitAnalysisPage session={activeSession} />}
              {activePage === 'pressure' && <PressurePage session={activeSession} />}
              {activePage === 'history' && (
                <HistoryComparisonPage
                  sessions={sessions}
                  activeSessionId={activeSession?.id ?? null}
                  onSelectSession={(s) => setActiveSessionId(s.id)}
                  onSessionsChanged={loadAll}
                />
              )}
              {activePage === 'setup' && (
                <DeviceSetupPage
                  config={config}
                  calibrations={calibrations}
                  bridgeConnected={bridgeConnected}
                  onConfigUpdated={loadAll}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
