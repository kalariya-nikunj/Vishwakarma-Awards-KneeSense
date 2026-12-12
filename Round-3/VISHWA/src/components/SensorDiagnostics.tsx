import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bluetooth,
  CheckCircle2,
  Circle,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Square,
  WifiOff,
} from 'lucide-react';
import type {
  BleConnectionState,
  PodName,
  PodStatus,
  SessionDiagnosticsResponse,
  SupportedTask,
  TelemetrySample,
} from '../types/ble';
import { useBleBackend } from '../lib/bleClient';

interface SensorDiagnosticsProps {
  onExitToPatient: () => void;
}

function movingAverage(values: number[], radius = 2): number[] {
  if (values.length < radius * 2 + 1) return values;
  return values.map((_, i) => {
    let sum = 0;
    let count = 0;
    const start = Math.max(0, i - radius);
    const end = Math.min(values.length - 1, i + radius);
    for (let j = start; j <= end; j += 1) {
      sum += values[j];
      count += 1;
    }
    return sum / count;
  });
}

function StateTag({ state }: { state: BleConnectionState }) {
  const styles: Record<BleConnectionState, string> = {
    STREAMING: 'text-[#0F766E] bg-[#F0FDFA] border-[#CCFBF1]',
    CONNECTED: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
    WAITING_FOR_DATA: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
    DISCOVERED: 'text-[#0B1E38] bg-[#F1F5F9] border-[#CBD5E1]',
    SCANNING: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
    CONNECTING: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
    STALE: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
    NOT_FOUND: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
    INVALID_DATA: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
    ERROR: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
    DISCONNECTED: 'text-[#475569] bg-[#F1F5F9] border-[#E2E8F0]',
  };
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-md border text-[11px] font-mono font-semibold tracking-wide whitespace-nowrap shrink-0 ${styles[state]}`}
    >
      {state}
    </span>
  );
}

function ChannelChart({
  title,
  channelKey,
  unitLabel,
  color,
  samples,
  showFilteredOverlay,
  fixedRange,
}: {
  title: string;
  channelKey: keyof TelemetrySample;
  unitLabel: string;
  color: string;
  samples: TelemetrySample[];
  showFilteredOverlay: boolean;
  fixedRange?: [number, number];
}) {
  const values = useMemo(
    () =>
      samples
        .map((s) => s[channelKey])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
    [samples, channelKey]
  );

  const filtered = useMemo(
    () => (showFilteredOverlay ? movingAverage(values, 3) : []),
    [values, showFilteredOverlay]
  );

  const latest = values.length > 0 ? values[values.length - 1] : null;
  const width = 360;
  const height = 112;
  const padL = 42;
  const padR = 8;
  const padT = 10;
  const padB = 16;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  let minV = fixedRange ? fixedRange[0] : Infinity;
  let maxV = fixedRange ? fixedRange[1] : -Infinity;
  if (!fixedRange && values.length > 0) {
    for (const v of values) {
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    if (minV === maxV) {
      minV -= 50;
      maxV += 50;
    } else {
      const margin = (maxV - minV) * 0.12;
      minV -= margin;
      maxV += margin;
    }
  }
  if (!Number.isFinite(minV) || !Number.isFinite(maxV)) {
    minV = -1000;
    maxV = 1000;
  }

  const buildPath = (arr: number[]) => {
    if (arr.length < 2) return '';
    return arr
      .map((v, idx) => {
        const x = padL + (idx / Math.max(1, arr.length - 1)) * plotW;
        const clamped = Math.max(minV, Math.min(maxV, v));
        const y = padT + plotH - ((clamped - minV) / (maxV - minV)) * plotH;
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  return (
    <div className="rounded-xl border border-[#E2E8F0] bg-white p-3.5">
      <div className="flex items-baseline justify-between gap-2 mb-1.5">
        <div>
          <h4 className="font-display text-xs font-semibold text-[#0B1E38]">{title}</h4>
          <span className="text-[11px] font-mono text-[#64748B]">{unitLabel}</span>
        </div>
        <span className="font-mono tabular-nums text-sm font-semibold text-[#0B1E38]">
          {latest !== null ? latest : '—'}
        </span>
      </div>

      {values.length < 2 ? (
        <div className="h-[112px] flex items-center justify-center text-xs text-[#94A3B8] bg-[#F8FAFC] rounded-lg border border-dashed border-[#E2E8F0]">
          Waiting for real samples...
        </div>
      ) : (
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto block">
          {[0, 0.5, 1].map((frac) => {
            const y = padT + frac * plotH;
            const label = maxV - frac * (maxV - minV);
            return (
              <g key={frac}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke="#F1F5F9"
                  strokeWidth="1"
                />
                <text
                  x={padL - 5}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="9"
                  fill="#64748B"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {Math.round(label)}
                </text>
              </g>
            );
          })}

          <path
            d={buildPath(values)}
            fill="none"
            stroke={color}
            strokeWidth={showFilteredOverlay ? '1.1' : '1.6'}
            opacity={showFilteredOverlay ? '0.45' : '1'}
          />
          {showFilteredOverlay && filtered.length >= 2 && (
            <path
              d={buildPath(filtered)}
              fill="none"
              stroke="#0B1E38"
              strokeWidth="1.6"
            />
          )}
        </svg>
      )}
    </div>
  );
}

function PodDiagnosticCard({
  podStatus,
  positionLabel,
  stageLabel,
  disabled,
  busyAction,
  onConnect,
  onDisconnect,
}: {
  podStatus: PodStatus;
  positionLabel: string;
  stageLabel: string;
  disabled: boolean;
  busyAction: string | null;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const isConnected = podStatus.ble_connected;

  return (
    <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-medium text-[#64748B]">{stageLabel}</p>
          <h2 className="font-display text-lg font-bold text-[#0B1E38] flex items-center gap-2">
            {podStatus.pod}
            <span className="font-mono text-xs font-normal text-[#64748B]">
              ID {podStatus.device_id}
            </span>
          </h2>
          <p className="text-xs text-[#475569]">{positionLabel}</p>
        </div>
        <StateTag state={podStatus.state} />
      </div>

      {podStatus.state === 'WAITING_FOR_DATA' && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs text-blue-900">
          Connected — waiting for sensor data.
        </div>
      )}

      {podStatus.overflow_review_required && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs text-amber-950 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
          <span>
            OVERFLOW flag observed ({podStatus.firmware_flags.overflow_packets} packets). Capture must be reviewed and repeated before timing or sample-loss validation.
          </span>
        </div>
      )}

      {podStatus.last_error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-900">
          {podStatus.last_error}
        </div>
      )}

      {/* Technical Diagnostics Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-3 border-t border-[#F1F5F9] text-xs">
        <div>
          <span className="text-[#64748B] block">BLE Address</span>
          <span className="font-mono text-[#0B1E38] break-all">
            {podStatus.address || 'Not discovered'}
          </span>
        </div>
        <div>
          <span className="text-[#64748B] block">RSSI</span>
          <span className="font-mono tabular-nums text-[#0B1E38]">
            {podStatus.rssi !== null ? `${podStatus.rssi} dBm` : '—'}
          </span>
        </div>
        <div>
          <span className="text-[#64748B] block">Service / Notify</span>
          <span className="font-mono text-[#0B1E38]">
            {podStatus.service_verified ? 'Verified' : 'Pending'} /{' '}
            {podStatus.notifications_enabled ? 'Enabled' : 'Off'}
          </span>
        </div>
        <div>
          <span className="text-[#64748B] block">Valid Samples</span>
          <span className="font-mono tabular-nums font-semibold text-[#0B1E38]">
            {podStatus.total_valid_samples}
          </span>
        </div>
        <div>
          <span className="text-[#64748B] block">Rate (Rolling / Total)</span>
          <span className="font-mono tabular-nums font-semibold text-[#0B1E38]">
            {podStatus.rolling_rate_hz !== null
              ? `${podStatus.rolling_rate_hz} Hz`
              : '—'}{' '}
            /{' '}
            {podStatus.total_rate_hz !== null
              ? `${podStatus.total_rate_hz} Hz`
              : '—'}
          </span>
          <span className="block text-[10px] text-[#64748B]">
            Target {podStatus.target_rate_hz} Hz (
            {podStatus.rolling_rate_hz === null
              ? 'unmeasured'
              : podStatus.meets_target_rate
                ? 'within target'
                : 'outside ±5% target'}
            )
          </span>
        </div>
        <div>
          <span className="text-[#64748B] block">Current Seq / Missing</span>
          <span className="font-mono tabular-nums text-[#0B1E38]">
            {podStatus.current_seq !== null ? podStatus.current_seq : '—'} /{' '}
            {podStatus.missing_sample_count}
          </span>
        </div>
        <div>
          <span className="text-[#64748B] block">Invalid Packets</span>
          <span
            className={`font-mono tabular-nums font-semibold ${
              podStatus.total_invalid_notifications > 0
                ? 'text-rose-700'
                : 'text-[#0B1E38]'
            }`}
          >
            {podStatus.total_invalid_notifications}
          </span>
        </div>
        <div>
          <span className="text-[#64748B] block">Timestamp (t_dev_us)</span>
          <span className="font-mono tabular-nums text-[#0B1E38]">
            {podStatus.last_t_dev_us !== null ? podStatus.last_t_dev_us : '—'}
          </span>
          <span className="block text-[10px] text-[#64748B]">
            Gaps: {podStatus.timestamp_gap_events}
          </span>
        </div>
        <div>
          <span className="text-[#64748B] block">Flags (L / I / O)</span>
          <span className="font-mono tabular-nums text-[#0B1E38]">
            {podStatus.firmware_flags.late_packets} /{' '}
            {podStatus.firmware_flags.imu_error_packets} /{' '}
            {podStatus.firmware_flags.overflow_packets}
          </span>
          <span className="block text-[10px] text-[#64748B]">
            LATE / IMU_ERR / OVF
          </span>
        </div>
      </div>

      {/* Independent Pod Action Buttons */}
      <div className="flex items-center gap-3 pt-2">
        {!isConnected ? (
          <button
            type="button"
            disabled={disabled || busyAction !== null}
            onClick={onConnect}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#0B1E38] hover:bg-[#16325C] disabled:bg-[#CBD5E1] disabled:text-[#64748B] text-white rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Bluetooth className="w-3.5 h-3.5" />
            {busyAction === `connect_${podStatus.pod}`
              ? 'Connecting...'
              : `Connect ${podStatus.pod}`}
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled || busyAction !== null}
            onClick={onDisconnect}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border border-[#CBD5E1] text-[#0B1E38] hover:bg-[#F1F5F9] disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap"
          >
            {busyAction === `disconnect_${podStatus.pod}`
              ? 'Disconnecting...'
              : `Disconnect ${podStatus.pod}`}
          </button>
        )}
      </div>
    </div>
  );
}

export default function SensorDiagnostics({ onExitToPatient }: SensorDiagnosticsProps) {
  const ble = useBleBackend();
  const [urlInput, setUrlInput] = useState(ble.baseUrl);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showFilteredOverlay, setShowFilteredOverlay] = useState(false);
  const [showShankImuCharts, setShowShankImuCharts] = useState(false);
  const [staleTimeoutInput, setStaleTimeoutInput] = useState('500');

  // Session recording metadata state (Part 13)
  const [participant, setParticipant] = useState('P02');
  const [task, setTask] = useState<SupportedTask>('walk10m');
  const [trial, setTrial] = useState(1);
  const [leg, setLeg] = useState('right');
  const [ageGroup, setAgeGroup] = useState('25-34');
  const [age, setAge] = useState('');
  const [sex, setSex] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [weightKg, setWeightKg] = useState('');
  const [firmwareVersion, setFirmwareVersion] = useState('draft-v1');
  const [mounting, setMounting] = useState('outer_thigh_and_outer_shank');
  const [notes, setNotes] = useState('');

  const [lastDiagnostics, setLastDiagnostics] =
    useState<SessionDiagnosticsResponse | null>(null);

  useEffect(() => {
    const completedId = ble.acquisition.last_completed_session_id;
    if (completedId && ble.backendReachable) {
      ble
        .fetchSessionDiagnostics(completedId)
        .then(setLastDiagnostics)
        .catch(() => {});
    }
  }, [ble.acquisition.last_completed_session_id, ble.backendReachable]);

  const thigh = ble.pods['KS-THIGH'];
  const shank = ble.pods['KS-SHANK'];

  // Part 15: Automated First-Sensor Verification Checklist for KS-THIGH
  const verificationSteps = [
    {
      label: 'Local Python Bleak backend reachable',
      passed: ble.backendReachable && Boolean(ble.health?.bleak_available),
    },
    {
      label: 'KS-THIGH discovered via BLE scan',
      passed: Boolean(thigh.discovered || thigh.ble_connected),
    },
    {
      label: 'BLE connection confirmed',
      passed: thigh.ble_connected,
    },
    {
      label: 'Fixed KneeSense service & notify characteristic verified',
      passed: thigh.service_verified && thigh.characteristic_verified,
    },
    {
      label: 'Notifications enabled',
      passed: thigh.notifications_enabled,
    },
    {
      label: 'Multiple valid decoded packets & increasing sequence numbers',
      passed:
        thigh.total_valid_notifications >= 1 &&
        thigh.total_valid_samples >= 2 &&
        thigh.current_seq !== null,
    },
    {
      label: 'Advancing device timestamps & measured sample rate',
      passed:
        thigh.state === 'STREAMING' &&
        thigh.last_t_dev_us !== null &&
        thigh.rolling_rate_hz !== null,
    },
    {
      label: 'No unexplained invalid packets or firmware overflow',
      passed:
        thigh.total_valid_samples >= 2 &&
        thigh.total_invalid_notifications === 0 &&
        !thigh.overflow_review_required,
    },
    {
      label: 'Real KS-THIGH raw CSV written on disk',
      passed: Boolean(
        lastDiagnostics?.pods['KS-THIGH']?.csv_created &&
          lastDiagnostics.pods['KS-THIGH'].rows_written > 0
      ),
    },
  ];

  const handleScan = async () => {
    setBusyAction('scan');
    try {
      await ble.scanDevices(5.0);
    } catch {
      // Error surfaced via ble.lastError
    } finally {
      setBusyAction(null);
    }
  };

  const handleConnect = async (pod: PodName) => {
    setBusyAction(`connect_${pod}`);
    try {
      await ble.connectPod(pod);
    } catch {
      // Error surfaced via ble.lastError
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async (pod: PodName) => {
    setBusyAction(`disconnect_${pod}`);
    try {
      await ble.disconnectPod(pod);
    } catch {
      // Error surfaced via ble.lastError
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartRecording = async () => {
    setBusyAction('rec_start');
    try {
      await ble.startRecording({
        participant: participant.trim() || 'P01',
        task,
        trial,
        leg,
        age_group: ageGroup,
        age: age ? Number(age) : null,
        sex,
        height_cm: heightCm ? Number(heightCm) : null,
        weight_kg: weightKg ? Number(weightKg) : null,
        firmware_version: firmwareVersion,
        mounting,
        reference: 'uncalibrated_raw_counts',
        notes,
      });
    } catch {
      // Error surfaced via ble.lastError
    } finally {
      setBusyAction(null);
    }
  };

  const handleStopRecording = async () => {
    setBusyAction('rec_stop');
    try {
      const res = await ble.stopRecording();
      setLastDiagnostics(res.diagnostics);
      setTrial((t) => t + 1);
    } catch {
      // Error surfaced via ble.lastError
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0B1E38] flex flex-col">
      {/* Top 3-Zone Header */}
      <header className="bg-white border-b border-[#E2E8F0] px-6 py-4">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <span className="font-display text-lg font-bold tracking-tight text-[#0B1E38] whitespace-nowrap shrink-0">
            KneeSense Sensor Diagnostics
          </span>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`font-mono font-medium ${
                ble.backendReachable ? 'text-[#0F766E]' : 'text-[#B45309]'
              }`}
            >
              {ble.backendReachable
                ? ble.wsConnected
                  ? '● Local BLE Backend Live'
                  : '● Backend Reachable (WS reconnecting)'
                : '○ Local BLE Backend Offline'}
            </span>
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              aria-label="Local Python BLE Backend URL"
              className="rounded-md border border-[#CBD5E1] px-2.5 py-1 font-mono text-xs w-48 bg-white"
            />
            <button
              type="button"
              onClick={() => ble.setBaseUrl(urlInput.trim())}
              className="px-2.5 py-1 border border-[#CBD5E1] rounded-md text-xs font-medium hover:bg-[#F1F5F9] cursor-pointer"
            >
              Connect URL
            </button>
          </div>

          <button
            type="button"
            onClick={onExitToPatient}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#0B1E38] border border-[#CBD5E1] rounded-lg hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Return to Patient Mode
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-6 space-y-6">
        {/* Offline Local Windows Backend Guidance (Never Fakes BLE!) */}
        {!ble.backendReachable && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <WifiOff className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h2 className="font-display text-sm font-semibold text-amber-950">
                  Local Python BLE Backend Is Not Running
                </h2>
                <p className="text-xs text-amber-900 leading-relaxed max-w-2xl">
                  Physical Bluetooth Low Energy communication for KS-THIGH and KS-SHANK runs locally on your Windows laptop using Python + FastAPI + Bleak (never simulated in the cloud). Start the local backend with{' '}
                  <code className="font-mono bg-amber-100 px-1.5 py-0.5 rounded">
                    python backend/main.py
                  </code>{' '}
                  and verify it listens on <code className="font-mono">{ble.baseUrl}</code>.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => ble.refreshHealth()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#0B1E38] text-white rounded-lg hover:bg-[#16325C] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Connection
            </button>
          </div>
        )}

        {/* Draft Firmware & Hardware Status Banner (Part 16) */}
        <div className="rounded-xl border border-[#E2E8F0] bg-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-[#475569]">
          <span>
            <strong className="text-[#0B1E38]">Protocol v1 (DRAFT):</strong> Service{' '}
            <code className="font-mono text-[#0B1E38]">831692ae-...-5f63f3dc99c1</code> ·
            Notify{' '}
            <code className="font-mono text-[#0B1E38]">9c0c8873-...-798d99c4b733</code> ·
            Raw counts kept separate from nominal sensitivities (±8 g = 0.244 mg/LSB; ±2000 dps = 70 mdps/LSB).
          </span>
          <div className="flex items-center gap-2">
            <label htmlFor="stale-ms" className="text-[#64748B]">
              Stale timeout (ms):
            </label>
            <input
              id="stale-ms"
              type="number"
              min={150}
              max={10000}
              value={staleTimeoutInput}
              onChange={(e) => setStaleTimeoutInput(e.target.value)}
              className="w-20 rounded border border-[#CBD5E1] px-2 py-1 font-mono text-xs"
            />
            <button
              type="button"
              disabled={!ble.backendReachable}
              onClick={() =>
                ble.updateStaleTimeout(Number(staleTimeoutInput) || 500).catch(() => {})
              }
              className="px-2.5 py-1 border border-[#CBD5E1] rounded text-xs font-medium hover:bg-[#F1F5F9] disabled:opacity-50 cursor-pointer"
            >
              Apply
            </button>
          </div>
        </div>

        {ble.lastError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900"
          >
            {ble.lastError}
          </div>
        )}

        {/* Primary BLE Scan Toolbar + Stage 1-6 Independent Pod Cards */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="font-display text-xl font-bold text-[#0B1E38]">
                BLE Device Discovery & Independent Pod Connections
              </h1>
              <p className="text-xs text-[#475569]">
                Connect KS-THIGH first and confirm valid streaming before adding KS-SHANK. Each pod maintains an independent BLE link and clock.
              </p>
            </div>
            <button
              type="button"
              disabled={!ble.backendReachable || busyAction !== null}
              onClick={handleScan}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-display font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-[#CBD5E1] disabled:text-[#64748B] text-white rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Radio className="w-4 h-4" />
              {busyAction === 'scan' ? 'Scanning BLE (5s)...' : 'SCAN FOR BLE PODS'}
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <PodDiagnosticCard
              podStatus={thigh}
              positionLabel="Outer thigh, above the knee · 6-axis IMU (ax..gz, HAS_FSR=0)"
              stageLabel="SENSOR 01 — PRIMARY MILESTONE (STAGES 1–5)"
              disabled={!ble.backendReachable}
              busyAction={busyAction}
              onConnect={() => handleConnect('KS-THIGH')}
              onDisconnect={() => handleDisconnect('KS-THIGH')}
            />
            <PodDiagnosticCard
              podStatus={shank}
              positionLabel="Outer shank, below the knee · 6-axis IMU + 4 FSR channels (0–4095 ADC, HAS_FSR=1)"
              stageLabel="SENSOR 02 — DUAL-POD EXTENSION (STAGE 6)"
              disabled={!ble.backendReachable}
              busyAction={busyAction}
              onConnect={() => handleConnect('KS-SHANK')}
              onDisconnect={() => handleDisconnect('KS-SHANK')}
            />
          </div>
        </section>

        {/* Stage 4: Live Six-Channel KS-THIGH Waveforms (Raw Counts) */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-[#0B1E38]">
                KS-THIGH Live Six-Axis Waveforms (Raw IMU Counts)
              </h2>
              <p className="text-xs text-[#64748B]">
                Bounded rolling window ({ble.thighSamples.length}/300 samples). Raw counts are stored unmodified; optional filter is display-only.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => ble.setVisualizationPaused((p) => !p)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium border border-[#CBD5E1] bg-white rounded-lg hover:bg-[#F1F5F9] cursor-pointer"
              >
                {ble.visualizationPaused ? (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    Resume Charts
                  </>
                ) : (
                  <>
                    <Pause className="w-3.5 h-3.5" />
                    Pause Charts (Keep Acquiring)
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setShowFilteredOverlay((v) => !v)}
                className={`px-3.5 py-1.5 text-xs font-medium border rounded-lg cursor-pointer ${
                  showFilteredOverlay
                    ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'border-[#CBD5E1] bg-white text-[#475569] hover:bg-[#F1F5F9]'
                }`}
              >
                {showFilteredOverlay
                  ? 'Software-Filtered Overlay: ON'
                  : 'Software-Filtered Overlay: OFF'}
              </button>

              <button
                type="button"
                onClick={ble.clearChartBuffers}
                className="px-3 py-1.5 text-xs font-medium border border-[#CBD5E1] bg-white text-[#475569] rounded-lg hover:bg-[#F1F5F9] cursor-pointer"
              >
                Clear Display
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <ChannelChart
              title="Accelerometer X (ax)"
              channelKey="ax"
              unitLabel="raw int16 counts (±8 g nominal)"
              color="#1D4ED8"
              samples={ble.thighSamples}
              showFilteredOverlay={showFilteredOverlay}
            />
            <ChannelChart
              title="Accelerometer Y (ay)"
              channelKey="ay"
              unitLabel="raw int16 counts (±8 g nominal)"
              color="#2563EB"
              samples={ble.thighSamples}
              showFilteredOverlay={showFilteredOverlay}
            />
            <ChannelChart
              title="Accelerometer Z (az)"
              channelKey="az"
              unitLabel="raw int16 counts (±8 g nominal)"
              color="#0284C7"
              samples={ble.thighSamples}
              showFilteredOverlay={showFilteredOverlay}
            />
            <ChannelChart
              title="Gyroscope X (gx)"
              channelKey="gx"
              unitLabel="raw int16 counts (±2000 dps nominal)"
              color="#0F766E"
              samples={ble.thighSamples}
              showFilteredOverlay={showFilteredOverlay}
            />
            <ChannelChart
              title="Gyroscope Y (gy)"
              channelKey="gy"
              unitLabel="raw int16 counts (±2000 dps nominal)"
              color="#0D9488"
              samples={ble.thighSamples}
              showFilteredOverlay={showFilteredOverlay}
            />
            <ChannelChart
              title="Gyroscope Z (gz)"
              channelKey="gz"
              unitLabel="raw int16 counts (±2000 dps nominal)"
              color="#059669"
              samples={ble.thighSamples}
              showFilteredOverlay={showFilteredOverlay}
            />
          </div>
        </section>

        {/* Stage 6: KS-SHANK 4 Regional FSR Channels (0-4095 Raw ADC Counts) */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-[#0B1E38]">
                KS-SHANK Four Plantar FSR Channels (0–4095 Raw ADC Counts)
              </h2>
              <p className="text-xs text-[#64748B]">
                Uncalibrated 12-bit ADC counts only — not converted to Newtons or kPa prior to calibration.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowShankImuCharts((v) => !v)}
              className="px-3.5 py-1.5 text-xs font-medium border border-[#CBD5E1] bg-white rounded-lg hover:bg-[#F1F5F9] cursor-pointer"
            >
              {showShankImuCharts ? 'Hide KS-SHANK 6-Axis IMU' : 'Show KS-SHANK 6-Axis IMU'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <ChannelChart
              title="Heel (fsr_heel · A0)"
              channelKey="fsr_heel"
              unitLabel="0–4095 ADC counts"
              color="#0B1E38"
              samples={ble.shankSamples}
              showFilteredOverlay={showFilteredOverlay}
              fixedRange={[0, 4095]}
            />
            <ChannelChart
              title="First Metatarsal Head (fsr_mt1 · A1)"
              channelKey="fsr_mt1"
              unitLabel="0–4095 ADC counts"
              color="#1D4ED8"
              samples={ble.shankSamples}
              showFilteredOverlay={showFilteredOverlay}
              fixedRange={[0, 4095]}
            />
            <ChannelChart
              title="Fifth Metatarsal Head (fsr_mt5 · A2)"
              channelKey="fsr_mt5"
              unitLabel="0–4095 ADC counts"
              color="#0F766E"
              samples={ble.shankSamples}
              showFilteredOverlay={showFilteredOverlay}
              fixedRange={[0, 4095]}
            />
            <ChannelChart
              title="Big Toe (fsr_toe · A3)"
              channelKey="fsr_toe"
              unitLabel="0–4095 ADC counts"
              color="#B45309"
              samples={ble.shankSamples}
              showFilteredOverlay={showFilteredOverlay}
              fixedRange={[0, 4095]}
            />
          </div>

          {showShankImuCharts && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 pt-2">
              <ChannelChart
                title="KS-SHANK Accel X (ax)"
                channelKey="ax"
                unitLabel="raw int16 counts"
                color="#1D4ED8"
                samples={ble.shankSamples}
                showFilteredOverlay={showFilteredOverlay}
              />
              <ChannelChart
                title="KS-SHANK Accel Y (ay)"
                channelKey="ay"
                unitLabel="raw int16 counts"
                color="#2563EB"
                samples={ble.shankSamples}
                showFilteredOverlay={showFilteredOverlay}
              />
              <ChannelChart
                title="KS-SHANK Accel Z (az)"
                channelKey="az"
                unitLabel="raw int16 counts"
                color="#0284C7"
                samples={ble.shankSamples}
                showFilteredOverlay={showFilteredOverlay}
              />
              <ChannelChart
                title="KS-SHANK Gyro X (gx)"
                channelKey="gx"
                unitLabel="raw int16 counts"
                color="#0F766E"
                samples={ble.shankSamples}
                showFilteredOverlay={showFilteredOverlay}
              />
              <ChannelChart
                title="KS-SHANK Gyro Y (gy)"
                channelKey="gy"
                unitLabel="raw int16 counts"
                color="#0D9488"
                samples={ble.shankSamples}
                showFilteredOverlay={showFilteredOverlay}
              />
              <ChannelChart
                title="KS-SHANK Gyro Z (gz)"
                channelKey="gz"
                unitLabel="raw int16 counts"
                color="#059669"
                samples={ble.shankSamples}
                showFilteredOverlay={showFilteredOverlay}
              />
            </div>
          )}
        </section>

        {/* Stages 5 & 7: Raw CSV Recording + Verification Checklist + Event Log */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Session Recording & Metadata Controls */}
          <div className="lg:col-span-7 rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-[#0B1E38]">
                  Raw CSV Session Recording (data/&lt;session_id&gt;/)
                </h2>
                <p className="text-xs text-[#64748B]">
                  Use anonymized participant codes only. Separate Start/Stop controls never alter raw values or overwrite prior folders.
                </p>
              </div>
              {ble.acquisition.recording ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleStopRecording}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold bg-[#0B1E38] hover:bg-[#16325C] text-white rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  Stop Recording
                </button>
              ) : (
                <button
                  type="button"
                  disabled={
                    !ble.backendReachable ||
                    busyAction !== null ||
                    (thigh.state !== 'STREAMING' && shank.state !== 'STREAMING')
                  }
                  onClick={handleStartRecording}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold bg-[#0F766E] hover:bg-[#115E59] disabled:bg-[#CBD5E1] disabled:text-[#64748B] text-white rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Start Recording
                </button>
              )}
            </div>

            {ble.acquisition.recording && ble.acquisition.capture_status && (
              <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-xs text-teal-950 font-mono space-y-1">
                <p className="font-semibold">
                  RECORDING ACTIVE: {ble.acquisition.active_session_id}
                </p>
                <p>
                  Rows written — KS-THIGH:{' '}
                  {ble.acquisition.capture_status.total_samples['KS-THIGH']} · KS-SHANK:{' '}
                  {ble.acquisition.capture_status.total_samples['KS-SHANK']}
                </p>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block text-[#64748B] mb-1">Participant Code *</label>
                <input
                  type="text"
                  value={participant}
                  onChange={(e) => setParticipant(e.target.value)}
                  disabled={ble.acquisition.recording}
                  className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5 font-mono"
                  placeholder="P02"
                />
              </div>
              <div>
                <label className="block text-[#64748B] mb-1">Task *</label>
                <select
                  value={task}
                  onChange={(e) => setTask(e.target.value as SupportedTask)}
                  disabled={ble.acquisition.recording}
                  className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5 bg-white"
                >
                  <option value="walk10m">walk10m</option>
                  <option value="chairstand30">chairstand30</option>
                  <option value="standing">standing</option>
                  <option value="rig">rig</option>
                  <option value="sync_bench">sync_bench</option>
                </select>
              </div>
              <div>
                <label className="block text-[#64748B] mb-1">Trial #</label>
                <input
                  type="number"
                  min={1}
                  value={trial}
                  onChange={(e) => setTrial(Number(e.target.value) || 1)}
                  disabled={ble.acquisition.recording}
                  className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block text-[#64748B] mb-1">Leg</label>
                <select
                  value={leg}
                  onChange={(e) => setLeg(e.target.value)}
                  disabled={ble.acquisition.recording}
                  className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5 bg-white"
                >
                  <option value="right">right</option>
                  <option value="left">left</option>
                </select>
              </div>
              <div>
                <label className="block text-[#64748B] mb-1">Age Group</label>
                <input
                  type="text"
                  value={ageGroup}
                  onChange={(e) => setAgeGroup(e.target.value)}
                  disabled={ble.acquisition.recording}
                  className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block text-[#64748B] mb-1">Age / Sex</label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    placeholder="Age"
                    value={age}
                    onChange={(e) => setAge(e.target.value)}
                    disabled={ble.acquisition.recording}
                    className="w-1/2 rounded-lg border border-[#CBD5E1] px-2 py-1.5 font-mono"
                  />
                  <input
                    type="text"
                    placeholder="Sex"
                    value={sex}
                    onChange={(e) => setSex(e.target.value)}
                    disabled={ble.acquisition.recording}
                    className="w-1/2 rounded-lg border border-[#CBD5E1] px-2 py-1.5"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[#64748B] mb-1">Height (cm)</label>
                <input
                  type="number"
                  value={heightCm}
                  onChange={(e) => setHeightCm(e.target.value)}
                  disabled={ble.acquisition.recording}
                  className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block text-[#64748B] mb-1">Weight (kg)</label>
                <input
                  type="number"
                  value={weightKg}
                  onChange={(e) => setWeightKg(e.target.value)}
                  disabled={ble.acquisition.recording}
                  className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block text-[#64748B] mb-1">Firmware Version</label>
                <input
                  type="text"
                  value={firmwareVersion}
                  onChange={(e) => setFirmwareVersion(e.target.value)}
                  disabled={ble.acquisition.recording}
                  className="w-full rounded-lg border border-[#CBD5E1] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div className="col-span-2 sm:col-span-3">
                <label className="block text-[#64748B] mb-1">Mounting & Notes</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={mounting}
                    onChange={(e) => setMounting(e.target.value)}
                    disabled={ble.acquisition.recording}
                    className="rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                    placeholder="Mounting arrangement"
                  />
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    disabled={ble.acquisition.recording}
                    className="rounded-lg border border-[#CBD5E1] px-2.5 py-1.5"
                    placeholder="Capture notes"
                  />
                </div>
              </div>
            </div>

            {/* Last Completed Recording Diagnostics & Two-Pod Sync Summary */}
            {lastDiagnostics && (
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-display font-semibold text-[#0B1E38]">
                    Last Recorded Session: {lastDiagnostics.session_id}
                  </span>
                  <span className="font-mono text-[#1D4ED8]">
                    {lastDiagnostics.synchronization.status}
                  </span>
                </div>
                <p className="font-mono text-[#475569]">
                  KS-THIGH: {lastDiagnostics.pods['KS-THIGH'].rows_written} rows (
                  {lastDiagnostics.pods['KS-THIGH'].measured_rate_hz ?? '—'} Hz) ·
                  KS-SHANK: {lastDiagnostics.pods['KS-SHANK'].rows_written} rows (
                  {lastDiagnostics.pods['KS-SHANK'].measured_rate_hz ?? '—'} Hz)
                </p>
                <p className="text-[#475569]">
                  Overlap: {lastDiagnostics.synchronization.overlap_duration_sec}s ·{' '}
                  {lastDiagnostics.synchronization.note}
                </p>
                {lastDiagnostics.synchronization.warnings.map((w, idx) => (
                  <p key={idx} className="text-amber-800">
                    • {w}
                  </p>
                ))}
              </div>
            )}
          </div>

          {/* Automated First-Sensor Verification Checklist + Live Event Stream */}
          <div className="lg:col-span-5 space-y-5">
            <div className="rounded-xl border border-[#E2E8F0] bg-white p-5">
              <h2 className="font-display text-sm font-bold text-[#0B1E38] mb-3">
                First-Sensor Verification Checklist (KS-THIGH)
              </h2>
              <ul className="space-y-2 text-xs">
                {verificationSteps.map((step, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    {step.passed ? (
                      <CheckCircle2 className="w-4 h-4 text-[#0F766E] shrink-0 mt-0.5" />
                    ) : (
                      <Circle className="w-4 h-4 text-[#CBD5E1] shrink-0 mt-0.5" />
                    )}
                    <span
                      className={
                        step.passed ? 'text-[#0B1E38] font-medium' : 'text-[#64748B]'
                      }
                    >
                      {step.label}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-xl border border-[#E2E8F0] bg-white p-5">
              <h2 className="font-display text-sm font-bold text-[#0B1E38] mb-3">
                Live WebSocket Protocol Events
              </h2>
              <div className="max-h-56 overflow-y-auto space-y-1.5 font-mono text-[11px]">
                {ble.events.length === 0 ? (
                  <p className="text-[#94A3B8]">
                    No BLE events yet. Press SCAN FOR BLE PODS when your local backend is running.
                  </p>
                ) : (
                  ble.events.map((ev) => (
                    <div
                      key={ev.id}
                      className={`px-2.5 py-1.5 rounded border ${
                        ev.severity === 'error'
                          ? 'bg-rose-50 border-rose-200 text-rose-900'
                          : ev.severity === 'warning'
                            ? 'bg-amber-50 border-amber-200 text-amber-900'
                            : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#334155]'
                      }`}
                    >
                      <span className="text-[#64748B] mr-2">{ev.timestamp}</span>
                      <span>{ev.detail}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
