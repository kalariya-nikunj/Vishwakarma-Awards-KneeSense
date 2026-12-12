export type PodName = 'KS-THIGH' | 'KS-SHANK';

export type BleConnectionState =
  | 'SCANNING'
  | 'NOT_FOUND'
  | 'DISCOVERED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'WAITING_FOR_DATA'
  | 'STREAMING'
  | 'STALE'
  | 'DISCONNECTED'
  | 'INVALID_DATA'
  | 'ERROR';

export interface DiscoveredDeviceInfo {
  name: string;
  address: string;
  rssi: number | null;
  service_uuids: string[];
  manufacturer_data_keys: number[];
  discovered_at: string;
}

export interface FirmwareFlagCounts {
  late_packets: number;
  imu_error_packets: number;
  overflow_packets: number;
}

export interface PodStatus {
  pod: PodName;
  device_id: number;
  state: BleConnectionState;
  discovered: DiscoveredDeviceInfo | null;
  address: string | null;
  rssi: number | null;
  ble_connected: boolean;
  service_uuid: string;
  characteristic_uuid: string;
  service_verified: boolean;
  characteristic_verified: boolean;
  notifications_enabled: boolean;
  stale_timeout_ms: number;
  last_notification_time: string | null;
  ms_since_last_valid_sample: number | null;
  total_valid_samples: number;
  total_valid_notifications: number;
  total_invalid_notifications: number;
  current_seq: number | null;
  last_t_dev_us: number | null;
  last_t_dev_unwrapped_us: number | null;
  missing_sample_count: number;
  sequence_gap_events: number;
  timestamp_gap_events: number;
  reboot_events: number;
  rolling_rate_hz: number | null;
  total_rate_hz: number | null;
  target_rate_hz: number;
  meets_target_rate: boolean;
  firmware_flags: FirmwareFlagCounts;
  overflow_review_required: boolean;
  last_error: string | null;
  reconnect_attempts: number;
}

export interface TelemetrySample {
  pod: PodName;
  device_id: number;
  seq: number;
  t_dev_us: number;
  t_dev_unwrapped_us: number;
  t_host_ns: number;
  ax: number;
  ay: number;
  az: number;
  gx: number;
  gy: number;
  gz: number;
  fsr_heel: number | null;
  fsr_mt1: number | null;
  fsr_mt5: number | null;
  fsr_toe: number | null;
  imu_error: boolean;
  late: boolean;
  overflow: boolean;
}

export interface CaptureStatus {
  session_id: string;
  session_dir: string;
  status: string;
  active: boolean;
  started_at: string;
  stopped_at: string | null;
  files_recorded: string[];
  total_samples: {
    'KS-THIGH': number;
    'KS-SHANK': number;
  };
  overflow_review_required: boolean;
}

export interface AcquisitionStatus {
  recording: boolean;
  active_session_id: string | null;
  capture_status: CaptureStatus | null;
  last_completed_session_id: string | null;
}

export interface BleHealthResponse {
  status: string;
  service: string;
  protocol_status: string;
  bleak_available: boolean;
  bleak_error: string | null;
  ble_service_uuid: string;
  ble_data_char_uuid: string;
  data_directory: string;
  target_sample_rate_hz: number;
  nominal_units: {
    accel_range_g: number;
    accel_mg_per_lsb: number;
    gyro_range_dps: number;
    gyro_mdps_per_lsb: number;
    fsr_unit: string;
  };
  pods: {
    'KS-THIGH': PodStatus;
    'KS-SHANK': PodStatus;
  };
  acquisition: AcquisitionStatus;
  timestamp: string;
}

export interface BleLogEvent {
  id: string;
  timestamp: string;
  pod?: PodName;
  event: string;
  detail: string;
  severity: 'info' | 'warning' | 'error';
}

export type SupportedTask =
  | 'walk10m'
  | 'chairstand30'
  | 'standing'
  | 'rig'
  | 'sync_bench';

export interface AcquisitionStartPayload {
  session_id?: string;
  participant: string;
  age_group?: string;
  age?: number | null;
  sex?: string;
  height_cm?: number | null;
  weight_kg?: number | null;
  leg?: string;
  task: SupportedTask;
  trial: number;
  firmware_version?: string;
  fsr_resistors_ohm?: number[];
  mounting?: string;
  reference?: string;
  notes?: string;
}

export interface SessionDiagnosticsResponse {
  session_id: string;
  protocol_status: string;
  generated_at: string;
  pods: Record<
    PodName,
    {
      pod_name: PodName;
      csv_created: boolean;
      csv_filename: string | null;
      rows_written: number;
      valid_notifications: number;
      invalid_notifications: number;
      first_seq: number | null;
      last_seq: number | null;
      sequence_gap_events: number;
      missing_sample_count: number;
      timestamp_gap_events: number;
      duration_sec: number;
      measured_rate_hz: number | null;
      meets_target_rate_100hz: boolean;
      firmware_flags: FirmwareFlagCounts;
      overflow_review_required: boolean;
      recent_errors: string[];
    }
  >;
  synchronization: {
    status: string;
    dual_pod_ready: boolean;
    overlap_duration_sec: number;
    thigh_rate_hz: number | null;
    shank_rate_hz: number | null;
    rate_difference_hz: number | null;
    host_start_offset_ms: number | null;
    thigh_clock_drift_vs_host_ppm: number | null;
    shank_clock_drift_vs_host_ppm: number | null;
    overflow_review_required: boolean;
    warnings: string[];
    note: string;
  };
  pending_physical_validations: string[];
}
