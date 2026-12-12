import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AcquisitionStartPayload,
  AcquisitionStatus,
  BleHealthResponse,
  BleLogEvent,
  PodName,
  PodStatus,
  SessionDiagnosticsResponse,
  TelemetrySample,
} from '../types/ble';

export const DEFAULT_BLE_BACKEND_URL =
  (import.meta.env.VITE_BLE_BACKEND_URL as string | undefined) || 'http://127.0.0.1:8000';

const MAX_CHART_BUFFER = 300;
const MAX_EVENT_LOG = 40;

function makeEmptyPodStatus(pod: PodName): PodStatus {
  return {
    pod,
    device_id: pod === 'KS-THIGH' ? 1 : 2,
    state: 'DISCONNECTED',
    discovered: null,
    address: null,
    rssi: null,
    ble_connected: false,
    service_uuid: '831692ae-13d6-4d1d-b4a0-5f63f3dc99c1',
    characteristic_uuid: '9c0c8873-4ac1-447e-930a-798d99c4b733',
    service_verified: false,
    characteristic_verified: false,
    notifications_enabled: false,
    stale_timeout_ms: 500,
    last_notification_time: null,
    ms_since_last_valid_sample: null,
    total_valid_samples: 0,
    total_valid_notifications: 0,
    total_invalid_notifications: 0,
    current_seq: null,
    last_t_dev_us: null,
    last_t_dev_unwrapped_us: null,
    missing_sample_count: 0,
    sequence_gap_events: 0,
    timestamp_gap_events: 0,
    reboot_events: 0,
    rolling_rate_hz: null,
    total_rate_hz: null,
    target_rate_hz: 100,
    meets_target_rate: false,
    firmware_flags: {
      late_packets: 0,
      imu_error_packets: 0,
      overflow_packets: 0,
    },
    overflow_review_required: false,
    last_error: null,
    reconnect_attempts: 0,
  };
}

function toWebSocketUrl(httpBaseUrl: string): string {
  const trimmed = httpBaseUrl.replace(/\/+$/, '');
  if (trimmed.startsWith('https://')) {
    return `${trimmed.replace(/^https:\/\//, 'wss://')}/ws/sensors`;
  }
  return `${trimmed.replace(/^http:\/\//, 'ws://')}/ws/sensors`;
}

async function bleFetch<T>(
  baseUrl: string,
  path: string,
  options?: RequestInit
): Promise<T> {
  const url = `${baseUrl.replace(/\/+$/, '')}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = (data as { detail?: string; error?: string }).detail ||
      (data as { error?: string }).error ||
      `BLE backend request failed (${res.status})`;
    throw new Error(detail);
  }
  return data as T;
}

export function useBleBackend(initialBaseUrl: string = DEFAULT_BLE_BACKEND_URL) {
  const [baseUrl, setBaseUrl] = useState(initialBaseUrl);
  const [backendReachable, setBackendReachable] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [health, setHealth] = useState<BleHealthResponse | null>(null);
  const [pods, setPods] = useState<Record<PodName, PodStatus>>({
    'KS-THIGH': makeEmptyPodStatus('KS-THIGH'),
    'KS-SHANK': makeEmptyPodStatus('KS-SHANK'),
  });
  const [acquisition, setAcquisition] = useState<AcquisitionStatus>({
    recording: false,
    active_session_id: null,
    capture_status: null,
    last_completed_session_id: null,
  });

  // Bounded live ring buffers for waveform rendering (never stops backend acquisition when paused)
  const [thighSamples, setThighSamples] = useState<TelemetrySample[]>([]);
  const [shankSamples, setShankSamples] = useState<TelemetrySample[]>([]);
  const [visualizationPaused, setVisualizationPaused] = useState(false);
  const pausedRef = useRef(false);
  pausedRef.current = visualizationPaused;

  const [events, setEvents] = useState<BleLogEvent[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);

  const appendLog = useCallback(
    (
      event: string,
      detail: string,
      severity: 'info' | 'warning' | 'error' = 'info',
      pod?: PodName
    ) => {
      const entry: BleLogEvent = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toLocaleTimeString(),
        pod,
        event,
        detail,
        severity,
      };
      setEvents((prev) => [entry, ...prev].slice(0, MAX_EVENT_LOG));
    },
    []
  );

  const refreshHealth = useCallback(async () => {
    try {
      const h = await bleFetch<BleHealthResponse>(baseUrl, '/api/health');
      setHealth(h);
      setPods(h.pods);
      setAcquisition(h.acquisition);
      setBackendReachable(true);
      setLastError(null);
      return h;
    } catch {
      setBackendReachable(false);
      setHealth(null);
      return null;
    }
  }, [baseUrl]);

  // Connect WebSocket /ws/sensors with controlled auto-reconnect
  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connectWs = () => {
      if (!active) return;
      refreshHealth();
      try {
        ws = new WebSocket(toWebSocketUrl(baseUrl));
      } catch {
        setWsConnected(false);
        return;
      }

      ws.onopen = () => {
        if (!active) return;
        setWsConnected(true);
        setBackendReachable(true);
      };

      ws.onmessage = (evt) => {
        if (!active) return;
        try {
          const msg = JSON.parse(String(evt.data)) as Record<string, unknown>;
          const evType = String(msg.event || '');

          if (evType === 'initial_state') {
            if (msg.pods) {
              setPods(msg.pods as Record<PodName, PodStatus>);
            }
            if (msg.acquisition) {
              setAcquisition(msg.acquisition as AcquisitionStatus);
            }
            return;
          }

          if (evType === 'state_changed') {
            const pod = msg.pod as PodName;
            const nextState = msg.state as PodStatus['state'];
            const message = msg.message ? String(msg.message) : nextState;
            setPods((prev) => ({
              ...prev,
              [pod]: { ...prev[pod], state: nextState },
            }));
            appendLog(
              'state_changed',
              `${pod}: ${nextState}${msg.message ? ` — ${message}` : ''}`,
              nextState === 'ERROR' || nextState === 'INVALID_DATA'
                ? 'error'
                : nextState === 'STALE' || nextState === 'NOT_FOUND'
                  ? 'warning'
                  : 'info',
              pod
            );
            return;
          }

          if (evType === 'device_discovered') {
            const pod = msg.pod as PodName;
            const dev = msg.device as PodStatus['discovered'];
            setPods((prev) => ({
              ...prev,
              [pod]: {
                ...prev[pod],
                discovered: dev,
                address: dev?.address ?? prev[pod].address,
                rssi: dev?.rssi ?? prev[pod].rssi,
              },
            }));
            appendLog(
              'device_discovered',
              `${pod} found at ${dev?.address ?? 'unknown'} (RSSI ${dev?.rssi ?? 'n/a'} dBm)`,
              'info',
              pod
            );
            return;
          }

          if (evType === 'device_connected') {
            const pod = msg.pod as PodName;
            appendLog('device_connected', `${pod} BLE link established.`, 'info', pod);
            return;
          }

          if (evType === 'notifications_enabled') {
            const pod = msg.pod as PodName;
            setPods((prev) => ({
              ...prev,
              [pod]: {
                ...prev[pod],
                service_verified: true,
                characteristic_verified: true,
                notifications_enabled: true,
              },
            }));
            appendLog(
              'notifications_enabled',
              `${pod} notifications enabled — waiting for first valid binary packet.`,
              'info',
              pod
            );
            return;
          }

          if (evType === 'valid_sample_received') {
            const pod = msg.pod as PodName;
            const batch = (msg.samples as TelemetrySample[]) || [];
            if (msg.status) {
              setPods((prev) => ({
                ...prev,
                [pod]: msg.status as PodStatus,
              }));
            }
            if (!pausedRef.current && batch.length > 0) {
              if (pod === 'KS-THIGH') {
                setThighSamples((prev) =>
                  [...prev, ...batch].slice(-MAX_CHART_BUFFER)
                );
              } else {
                setShankSamples((prev) =>
                  [...prev, ...batch].slice(-MAX_CHART_BUFFER)
                );
              }
            }
            return;
          }

          if (evType === 'sampling_rate_updated') {
            const pod = msg.pod as PodName;
            setPods((prev) => ({
              ...prev,
              [pod]: {
                ...prev[pod],
                rolling_rate_hz: (msg.rolling_rate_hz as number | null) ?? null,
                total_rate_hz: (msg.total_rate_hz as number | null) ?? null,
                total_valid_samples: Number(
                  msg.total_valid_samples ?? prev[pod].total_valid_samples
                ),
              },
            }));
            return;
          }

          if (evType === 'invalid_packet') {
            const pod = msg.pod as PodName;
            appendLog(
              'invalid_packet',
              `${pod} rejected notification: ${String(msg.reason || 'Validation failed')}`,
              'error',
              pod
            );
            return;
          }

          if (evType === 'sequence_gap') {
            const pod = msg.pod as PodName;
            appendLog(
              'sequence_gap',
              `${pod} missed ${String(msg.missing_samples)} sample(s) before seq ${String(msg.seq0)}.`,
              'warning',
              pod
            );
            return;
          }

          if (evType === 'firmware_flag') {
            const pod = msg.pod as PodName;
            const activeFlags = [
              msg.late ? 'LATE' : null,
              msg.imu_error ? 'IMU_ERROR' : null,
              msg.overflow ? 'OVERFLOW' : null,
            ]
              .filter(Boolean)
              .join(', ');
            appendLog(
              'firmware_flag',
              `${pod} firmware flags: ${activeFlags}`,
              msg.overflow ? 'error' : 'warning',
              pod
            );
            return;
          }

          if (evType === 'stale_connection') {
            const pod = msg.pod as PodName;
            appendLog(
              'stale_connection',
              `${pod} stale: no valid sample for ${String(msg.elapsed_ms)} ms.`,
              'warning',
              pod
            );
            return;
          }

          if (evType === 'disconnection') {
            const pod = msg.pod as PodName;
            appendLog(
              'disconnection',
              `${pod} disconnected (${String(msg.reason || 'unknown')}).`,
              'warning',
              pod
            );
            refreshHealth();
            return;
          }

          if (evType === 'reconnection') {
            const pod = msg.pod as PodName;
            appendLog(
              'reconnection',
              `${pod} reconnect ${String(msg.status)} (attempt ${String(msg.attempt ?? '')}).`,
              msg.status === 'exhausted' ? 'error' : 'info',
              pod
            );
            return;
          }

          if (evType === 'acquisition_started' || evType === 'acquisition_stopped') {
            refreshHealth();
            appendLog(
              evType,
              `Session ${String(msg.session_id || '')}: ${evType.replace('_', ' ')}`,
              'info'
            );
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (!active) return;
        setWsConnected(false);
        reconnectTimer = setTimeout(connectWs, 2500);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connectWs();

    return () => {
      active = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [baseUrl, refreshHealth, appendLog]);

  const scanDevices = useCallback(
    async (timeoutSec = 5.0) => {
      setLastError(null);
      try {
        const res = await bleFetch<{
          scanned_at: string;
          devices: Record<PodName, PodStatus['discovered']>;
        }>(baseUrl, '/api/devices/scan', {
          method: 'POST',
          body: JSON.stringify({ timeout_sec: timeoutSec }),
        });
        await refreshHealth();
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'BLE scan failed.';
        setLastError(msg);
        throw err;
      }
    },
    [baseUrl, refreshHealth]
  );

  const connectPod = useCallback(
    async (pod: PodName, address?: string) => {
      setLastError(null);
      try {
        const status = await bleFetch<PodStatus>(
          baseUrl,
          `/api/devices/${pod}/connect`,
          {
            method: 'POST',
            body: JSON.stringify(address ? { address } : {}),
          }
        );
        setPods((prev) => ({ ...prev, [pod]: status }));
        return status;
      } catch (err) {
        const msg = err instanceof Error ? err.message : `Failed to connect ${pod}.`;
        setLastError(msg);
        await refreshHealth();
        throw err;
      }
    },
    [baseUrl, refreshHealth]
  );

  const disconnectPod = useCallback(
    async (pod: PodName) => {
      setLastError(null);
      try {
        const status = await bleFetch<PodStatus>(
          baseUrl,
          `/api/devices/${pod}/disconnect`,
          { method: 'POST' }
        );
        setPods((prev) => ({ ...prev, [pod]: status }));
        return status;
      } catch (err) {
        const msg = err instanceof Error ? err.message : `Failed to disconnect ${pod}.`;
        setLastError(msg);
        throw err;
      }
    },
    [baseUrl]
  );

  const startRecording = useCallback(
    async (payload: AcquisitionStartPayload) => {
      setLastError(null);
      try {
        const captureStatus = await bleFetch<AcquisitionStatus['capture_status']>(
          baseUrl,
          '/api/acquisition/start',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          }
        );
        await refreshHealth();
        return captureStatus;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not start recording.';
        setLastError(msg);
        throw err;
      }
    },
    [baseUrl, refreshHealth]
  );

  const stopRecording = useCallback(async () => {
    setLastError(null);
    try {
      const res = await bleFetch<{
        capture_status: AcquisitionStatus['capture_status'];
        diagnostics: SessionDiagnosticsResponse;
      }>(baseUrl, '/api/acquisition/stop', { method: 'POST' });
      await refreshHealth();
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not stop recording.';
      setLastError(msg);
      throw err;
    }
  }, [baseUrl, refreshHealth]);

  const updateStaleTimeout = useCallback(
    async (staleTimeoutMs: number) => {
      setLastError(null);
      await bleFetch(baseUrl, '/api/config/stale-timeout', {
        method: 'POST',
        body: JSON.stringify({ stale_timeout_ms: staleTimeoutMs }),
      });
      await refreshHealth();
    },
    [baseUrl, refreshHealth]
  );

  const fetchSessionDiagnostics = useCallback(
    async (sessionId: string) => {
      return bleFetch<SessionDiagnosticsResponse>(
        baseUrl,
        `/api/session/${encodeURIComponent(sessionId)}/diagnostics`
      );
    },
    [baseUrl]
  );

  const clearChartBuffers = useCallback(() => {
    setThighSamples([]);
    setShankSamples([]);
  }, []);

  return {
    baseUrl,
    setBaseUrl,
    backendReachable,
    wsConnected,
    health,
    pods,
    acquisition,
    thighSamples,
    shankSamples,
    visualizationPaused,
    setVisualizationPaused,
    clearChartBuffers,
    events,
    lastError,
    setLastError,
    refreshHealth,
    scanDevices,
    connectPod,
    disconnectPod,
    startRecording,
    stopRecording,
    updateStaleTimeout,
    fetchSessionDiagnostics,
  };
}
