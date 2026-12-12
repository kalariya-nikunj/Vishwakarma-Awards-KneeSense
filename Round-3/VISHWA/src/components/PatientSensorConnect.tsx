import { useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowLeft,
  CheckCircle2,
  Loader2,
  Radio,
  RefreshCw,
  WifiOff,
} from 'lucide-react';
import type { BleConnectionState, PodName, PodStatus } from '../types/ble';
import { useBleBackend } from '../lib/bleClient';

interface PatientSensorConnectProps {
  protocolTitle: string;
  onBack: () => void;
  onSensorsReady: () => void;
}

interface PatientVisualState {
  label: string;
  helper: string;
  tone: 'neutral' | 'blue' | 'teal' | 'amber';
  isStreaming: boolean;
  isBusy: boolean;
  needsRetry: boolean;
}

function mapPatientState(
  pod: PodStatus,
  backendReachable: boolean
): PatientVisualState {
  if (!backendReachable) {
    return {
      label: 'Connection lost',
      helper: 'Waiting for the local KneeSense sensor service on this computer.',
      tone: 'amber',
      isStreaming: false,
      isBusy: false,
      needsRetry: true,
    };
  }

  const state: BleConnectionState = pod.state;
  switch (state) {
    case 'SCANNING':
      return {
        label: 'Looking for sensor',
        helper: 'Searching nearby for your wearable sensor.',
        tone: 'blue',
        isStreaming: false,
        isBusy: true,
        needsRetry: false,
      };
    case 'DISCOVERED':
      return {
        label: 'Sensor found',
        helper: 'Ready to connect.',
        tone: 'blue',
        isStreaming: false,
        isBusy: false,
        needsRetry: false,
      };
    case 'CONNECTING':
      return {
        label: 'Connecting',
        helper:
          pod.pod === 'KS-THIGH'
            ? 'Connecting to upper-leg sensor...'
            : 'Connecting to lower-leg sensor...',
        tone: 'blue',
        isStreaming: false,
        isBusy: true,
        needsRetry: false,
      };
    case 'CONNECTED':
    case 'WAITING_FOR_DATA':
      return {
        label: 'Sensor connected',
        helper: 'Connected — waiting for sensor data.',
        tone: 'blue',
        isStreaming: false,
        isBusy: true,
        needsRetry: false,
      };
    case 'STREAMING':
      return {
        label: 'Receiving movement data',
        helper: pod.overflow_review_required
          ? 'Sensor signal interrupted. Please reconnect before walking.'
          : 'Sensor is ready for your walking test.',
        tone: pod.overflow_review_required ? 'amber' : 'teal',
        isStreaming: !pod.overflow_review_required,
        isBusy: false,
        needsRetry: pod.overflow_review_required,
      };
    case 'NOT_FOUND':
      return {
        label: 'Connection lost',
        helper: 'Sensor was not found nearby. Make sure it is powered on and try again.',
        tone: 'amber',
        isStreaming: false,
        isBusy: false,
        needsRetry: true,
      };
    case 'STALE':
      return {
        label: 'Connection lost',
        helper: 'Movement data paused. Please check the sensor and reconnect.',
        tone: 'amber',
        isStreaming: false,
        isBusy: false,
        needsRetry: true,
      };
    case 'INVALID_DATA':
    case 'ERROR':
      return {
        label: 'Connection lost',
        helper: 'Could not verify sensor signal. Please retry connecting.',
        tone: 'amber',
        isStreaming: false,
        isBusy: false,
        needsRetry: true,
      };
    case 'DISCONNECTED':
    default:
      return {
        label: 'Connection lost',
        helper: 'Not connected yet.',
        tone: 'neutral',
        isStreaming: false,
        isBusy: false,
        needsRetry: true,
      };
  }
}

function PatientSensorCard({
  heading,
  deviceName,
  positionText,
  podStatus,
  backendReachable,
  busyPod,
  onConnect,
}: {
  heading: string;
  deviceName: PodName;
  positionText: string;
  podStatus: PodStatus;
  backendReachable: boolean;
  busyPod: PodName | null;
  onConnect: () => void;
}) {
  const visual = mapPatientState(podStatus, backendReachable);
  const isThisBusy = busyPod === deviceName || visual.isBusy;

  return (
    <div
      className={`rounded-2xl border-2 p-6 text-left transition-colors ${
        visual.isStreaming
          ? 'border-[#0F766E] bg-[#F0FDFA]/60'
          : visual.tone === 'blue'
            ? 'border-[#1D4ED8] bg-[#F5F9FF]'
            : 'border-[#E2E8F0] bg-white'
      }`}
    >
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <p className="text-xs font-semibold tracking-wider text-[#64748B]">
            {heading}
          </p>
          <h2 className="font-display text-xl font-bold text-[#0B1E38] mt-1">
            Device: {deviceName}
          </h2>
          <p className="text-sm text-[#475569] mt-0.5">Position: {positionText}</p>
        </div>

        <div className="shrink-0 flex items-center justify-center w-11 h-11 rounded-full bg-white border border-[#E2E8F0]">
          {visual.isStreaming ? (
            <motion.div
              animate={{ scale: [1, 1.12, 1] }}
              transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
            >
              <CheckCircle2 className="w-6 h-6 text-[#0F766E]" />
            </motion.div>
          ) : isThisBusy ? (
            <Loader2 className="w-5 h-5 text-[#1D4ED8] animate-spin" />
          ) : !backendReachable ? (
            <WifiOff className="w-5 h-5 text-[#B45309]" />
          ) : (
            <Radio className="w-5 h-5 text-[#64748B]" />
          )}
        </div>
      </div>

      {/* Clear 6-State Patient Visual Status */}
      <div className="rounded-xl bg-white border border-[#E2E8F0] px-4 py-3.5 mb-4">
        <div className="flex items-center justify-between gap-2">
          <span
            className={`text-sm font-semibold ${
              visual.isStreaming
                ? 'text-[#0F766E]'
                : visual.tone === 'blue'
                  ? 'text-[#1D4ED8]'
                  : visual.tone === 'amber'
                    ? 'text-[#B45309]'
                    : 'text-[#475569]'
            }`}
          >
            {visual.label}
          </span>

          {visual.isStreaming && (
            <span className="inline-flex items-center gap-1" aria-hidden="true">
              {[0, 1, 2].map((bar) => (
                <motion.span
                  key={bar}
                  className="w-1 rounded-full bg-[#0F766E]"
                  animate={{ height: ['8px', '18px', '8px'] }}
                  transition={{
                    duration: 1.1,
                    repeat: Infinity,
                    delay: bar * 0.2,
                    ease: 'easeInOut',
                  }}
                />
              ))}
            </span>
          )}
        </div>
        <p className="text-xs text-[#64748B] mt-1">{visual.helper}</p>
      </div>

      {!visual.isStreaming && (
        <button
          type="button"
          disabled={!backendReachable || busyPod !== null}
          onClick={onConnect}
          className="w-full inline-flex items-center justify-center gap-2 bg-[#0B1E38] hover:bg-[#16325C] disabled:bg-[#CBD5E1] disabled:text-[#64748B] text-white font-display font-semibold text-sm py-3.5 px-6 rounded-xl transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${isThisBusy ? 'animate-spin' : ''}`} />
          {isThisBusy
            ? 'Connecting...'
            : podStatus.state === 'DISCOVERED'
              ? 'Connect Sensor'
              : 'Retry Connection'}
        </button>
      )}
    </div>
  );
}

export default function PatientSensorConnect({
  protocolTitle,
  onBack,
  onSensorsReady,
}: PatientSensorConnectProps) {
  const ble = useBleBackend();
  const [busyPod, setBusyPod] = useState<PodName | null>(null);

  const thigh = ble.pods['KS-THIGH'];
  const shank = ble.pods['KS-SHANK'];

  const thighHealthy =
    ble.backendReachable &&
    thigh.state === 'STREAMING' &&
    !thigh.overflow_review_required;
  const shankHealthy =
    ble.backendReachable &&
    shank.state === 'STREAMING' &&
    !shank.overflow_review_required;
  const bothSensorsReady = thighHealthy && shankHealthy;
  const atLeastOneSensorReady = thighHealthy || shankHealthy;

  const handleConnectPod = async (pod: PodName) => {
    setBusyPod(pod);
    try {
      await ble.connectPod(pod);
    } catch {
      // Handled cleanly in pod state
    } finally {
      setBusyPod(null);
    }
  };

  return (
    <motion.section
      key="sensor_connect"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
      className="w-full max-w-3xl mx-auto py-4"
    >
      <div className="mb-8 flex flex-col items-center text-center">
        <button
          type="button"
          onClick={onBack}
          className="self-start inline-flex items-center gap-2 text-sm font-medium text-[#475569] hover:text-[#0B1E38] mb-4 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>

        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#0B1E38] mb-2">
          Connect Your Sensors
        </h1>
        <p className="text-base text-[#475569] max-w-lg">
          Let&apos;s make sure your wearable sensors are receiving movement data before starting your{' '}
          <span className="font-medium text-[#0B1E38]">{protocolTitle}</span>.
        </p>
      </div>

      {/* Independent Patient-Friendly Sensor Cards (Never Assumes Two Streams From One) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
        <PatientSensorCard
          heading="UPPER-LEG SENSOR"
          deviceName="KS-THIGH"
          positionText="Above your knee."
          podStatus={thigh}
          backendReachable={ble.backendReachable}
          busyPod={busyPod}
          onConnect={() => handleConnectPod('KS-THIGH')}
        />
        <PatientSensorCard
          heading="LOWER-LEG SENSOR"
          deviceName="KS-SHANK"
          positionText="Below your knee."
          podStatus={shank}
          backendReachable={ble.backendReachable}
          busyPod={busyPod}
          onConnect={() => handleConnectPod('KS-SHANK')}
        />
      </div>

      {!ble.backendReachable && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 mb-8 text-sm text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <span>
            Your wearable sensor service is not connected on this computer yet. Please start the local KneeSense sensor service and press Retry.
          </span>
          <button
            type="button"
            onClick={() => ble.refreshHealth()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#0B1E38] text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      <div className="flex flex-col items-center gap-3">
        <button
          type="button"
          disabled={!atLeastOneSensorReady}
          onClick={onSensorsReady}
          className="inline-flex items-center justify-center bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-[#CBD5E1] disabled:text-[#64748B] disabled:cursor-not-allowed text-white font-display font-semibold text-base tracking-wide px-12 py-4 rounded-xl transition-all duration-150 min-h-[56px] whitespace-nowrap cursor-pointer"
        >
          CONTINUE TO WALKING TEST
        </button>

        {!atLeastOneSensorReady ? (
          <p className="text-xs text-[#64748B] text-center max-w-md">
            Connect at least one sensor and wait until it is actively receiving movement data.
          </p>
        ) : !bothSensorsReady ? (
          <p className="text-xs text-amber-700 text-center max-w-md">
            One sensor is streaming. You can continue, but measurements that require both thigh and shank sensors may be unavailable in the report.
          </p>
        ) : null}
      </div>
    </motion.section>
  );
}
