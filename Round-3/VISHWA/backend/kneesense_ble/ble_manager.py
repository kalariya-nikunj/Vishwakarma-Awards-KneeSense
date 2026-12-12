"""
Real Bleak Bluetooth Low Energy manager for independent KS-THIGH and KS-SHANK pods.

Strictly enforces:
- Independent per-pod discovery, connection, service/characteristic verification,
  notification subscription, and 11-state lifecycle.
- Never fabricates connections or live readings.
- Never marks CONNECTED as STREAMING until valid decoded packets advance timestamps.
- Configurable stale-data watchdog (default 500 ms warning threshold).
- Controlled automatic reconnection with exponential backoff.
- Duplicate-connection locking and single active recording guard.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
import time
from typing import Any, Awaitable, Callable, Dict, List, Optional

from .protocol import (
    BLE_DATA_CHAR_UUID,
    BLE_SERVICE_UUID,
    DecodedSample,
    POD_TO_DEVICE_ID,
    PacketDecodeResult,
    PodName,
    PodPacketDecoder,
    TARGET_SAMPLE_RATE_HZ,
)
from .session_logger import SessionMetadata, SessionRecorder

try:
    from bleak import BleakClient, BleakScanner
    BLEAK_AVAILABLE = True
    BLEAK_IMPORT_ERROR: Optional[str] = None
except Exception as exc:  # pragma: no cover - environment without bleak
    BleakClient = None  # type: ignore[assignment]
    BleakScanner = None  # type: ignore[assignment]
    BLEAK_AVAILABLE = False
    BLEAK_IMPORT_ERROR = str(exc)


class ConnectionState(str, Enum):
    SCANNING = "SCANNING"
    NOT_FOUND = "NOT_FOUND"
    DISCOVERED = "DISCOVERED"
    CONNECTING = "CONNECTING"
    CONNECTED = "CONNECTED"
    WAITING_FOR_DATA = "WAITING_FOR_DATA"
    STREAMING = "STREAMING"
    STALE = "STALE"
    DISCONNECTED = "DISCONNECTED"
    INVALID_DATA = "INVALID_DATA"
    ERROR = "ERROR"


EventCallback = Callable[[Dict[str, Any]], Awaitable[None]]


@dataclass
class DiscoveredDeviceInfo:
    name: str
    address: str
    rssi: Optional[int] = None
    service_uuids: List[str] = field(default_factory=list)
    manufacturer_data_keys: List[int] = field(default_factory=list)
    discovered_at: str = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "address": self.address,
            "rssi": self.rssi,
            "service_uuids": self.service_uuids,
            "manufacturer_data_keys": self.manufacturer_data_keys,
            "discovered_at": self.discovered_at,
        }


class PodController:
    """
    Independent BLE connection & streaming controller for a single KneeSense pod.
    """

    def __init__(
        self,
        pod_name: PodName,
        emit_event: EventCallback,
        stale_timeout_ms: int = 500,
    ) -> None:
        self.pod_name: PodName = pod_name
        self.expected_device_id: int = POD_TO_DEVICE_ID[pod_name]
        self._emit = emit_event
        self.stale_timeout_ms: int = stale_timeout_ms

        self.state: ConnectionState = ConnectionState.DISCONNECTED
        self.discovered: Optional[DiscoveredDeviceInfo] = None
        self.service_verified: bool = False
        self.characteristic_verified: bool = False
        self.notifications_enabled: bool = False
        self.last_error: Optional[str] = None
        self.last_notification_time_iso: Optional[str] = None
        self._last_valid_monotonic: Optional[float] = None

        self.decoder = PodPacketDecoder(pod_name)
        self._client: Any = None
        self._lock = asyncio.Lock()
        self._manual_disconnect: bool = False
        self._reconnect_task: Optional[asyncio.Task[None]] = None
        self._reconnect_attempts: int = 0
        self._max_reconnect_attempts: int = 3

        # Throttled telemetry batching buffer for WebSocket clients
        self._pending_ws_samples: List[Dict[str, Any]] = []
        self._last_ws_flush_monotonic: float = 0.0
        self._last_rate_emit_monotonic: float = 0.0
        self._active_recorder_getter: Optional[Callable[[], Optional[SessionRecorder]]] = (
            None
        )

    def bind_recorder_getter(
        self, getter: Callable[[], Optional[SessionRecorder]]
    ) -> None:
        self._active_recorder_getter = getter

    async def _set_state(
        self, new_state: ConnectionState, message: Optional[str] = None
    ) -> None:
        prev = self.state
        self.state = new_state
        if prev != new_state or message:
            await self._emit(
                {
                    "event": "state_changed",
                    "pod": self.pod_name,
                    "state": new_state.value,
                    "previous_state": prev.value,
                    "message": message,
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                }
            )

    def status_dict(self) -> Dict[str, Any]:
        rolling_rate = self.decoder.get_rolling_rate_hz()
        total_rate = self.decoder.get_total_rate_hz()
        age_ms: Optional[int] = None
        if self._last_valid_monotonic is not None:
            age_ms = int((time.monotonic() - self._last_valid_monotonic) * 1000)

        return {
            "pod": self.pod_name,
            "device_id": self.expected_device_id,
            "state": self.state.value,
            "discovered": self.discovered.to_dict() if self.discovered else None,
            "address": self.discovered.address if self.discovered else None,
            "rssi": self.discovered.rssi if self.discovered else None,
            "ble_connected": bool(
                self._client is not None and getattr(self._client, "is_connected", False)
            ),
            "service_uuid": BLE_SERVICE_UUID,
            "characteristic_uuid": BLE_DATA_CHAR_UUID,
            "service_verified": self.service_verified,
            "characteristic_verified": self.characteristic_verified,
            "notifications_enabled": self.notifications_enabled,
            "stale_timeout_ms": self.stale_timeout_ms,
            "last_notification_time": self.last_notification_time_iso,
            "ms_since_last_valid_sample": age_ms,
            "total_valid_samples": self.decoder.total_valid_samples,
            "total_valid_notifications": self.decoder.total_valid_notifications,
            "total_invalid_notifications": self.decoder.total_invalid_notifications,
            "current_seq": self.decoder.last_seq,
            "last_t_dev_us": self.decoder.last_raw_t_dev_us,
            "last_t_dev_unwrapped_us": self.decoder.last_unwrapped_t_dev_us,
            "missing_sample_count": self.decoder.missing_sample_count,
            "sequence_gap_events": self.decoder.sequence_gap_events,
            "timestamp_gap_events": self.decoder.timestamp_gap_events,
            "reboot_events": self.decoder.reboot_events,
            "rolling_rate_hz": rolling_rate,
            "total_rate_hz": total_rate,
            "target_rate_hz": TARGET_SAMPLE_RATE_HZ,
            "meets_target_rate": (
                bool(95.0 <= rolling_rate <= 105.0)
                if rolling_rate is not None
                else False
            ),
            "firmware_flags": {
                "late_packets": self.decoder.flag_late_packets,
                "imu_error_packets": self.decoder.flag_imu_error_packets,
                "overflow_packets": self.decoder.flag_overflow_packets,
            },
            "overflow_review_required": self.decoder.flag_overflow_packets > 0,
            "last_error": self.last_error or self.decoder.last_error_reason,
            "reconnect_attempts": self._reconnect_attempts,
        }

    def reset_decoder_for_new_capture(self) -> None:
        self.decoder.reset()
        self._last_valid_monotonic = None
        self.last_notification_time_iso = None
        self._pending_ws_samples.clear()

    async def set_discovered(self, info: Optional[DiscoveredDeviceInfo]) -> None:
        if info is not None:
            self.discovered = info
            if self.state in (
                ConnectionState.SCANNING,
                ConnectionState.NOT_FOUND,
                ConnectionState.DISCONNECTED,
                ConnectionState.ERROR,
            ):
                await self._set_state(
                    ConnectionState.DISCOVERED,
                    f"Discovered {info.name} at {info.address}.",
                )
            await self._emit(
                {
                    "event": "device_discovered",
                    "pod": self.pod_name,
                    "device": info.to_dict(),
                }
            )
        else:
            if self.state == ConnectionState.SCANNING:
                await self._set_state(
                    ConnectionState.NOT_FOUND,
                    f"{self.pod_name} was not found during BLE scan.",
                )

    async def connect(self, address: Optional[str] = None) -> Dict[str, Any]:
        if not BLEAK_AVAILABLE:
            self.last_error = (
                f"Bleak BLE library is not installed on this runtime: {BLEAK_IMPORT_ERROR}"
            )
            await self._set_state(ConnectionState.ERROR, self.last_error)
            raise RuntimeError(self.last_error)

        async with self._lock:
            if self._client is not None and getattr(self._client, "is_connected", False):
                return self.status_dict()

            self._manual_disconnect = False
            self._cancel_reconnect_task()

            target_address = address or (
                self.discovered.address if self.discovered else None
            )
            if not target_address:
                # Run a focused scan to locate the pod by advertised name before connecting
                await self._set_state(
                    ConnectionState.SCANNING,
                    f"Scanning for {self.pod_name}...",
                )
                found = await self._scan_single_pod(timeout_sec=5.0)
                if found is None:
                    self.last_error = f"{self.pod_name} not found during BLE scan."
                    await self._set_state(ConnectionState.NOT_FOUND, self.last_error)
                    raise LookupError(self.last_error)
                self.discovered = found
                target_address = found.address
                await self._set_state(
                    ConnectionState.DISCOVERED,
                    f"Found {self.pod_name} ({target_address}).",
                )

            await self._connect_to_address_locked(target_address)
            return self.status_dict()

    async def _scan_single_pod(
        self, timeout_sec: float = 5.0
    ) -> Optional[DiscoveredDeviceInfo]:
        devices_and_adv = await BleakScanner.discover(
            timeout=timeout_sec, return_adv=True
        )
        for device, adv in devices_and_adv.values():
            name = (device.name or adv.local_name or "").strip()
            if name == self.pod_name:
                return DiscoveredDeviceInfo(
                    name=name,
                    address=device.address,
                    rssi=getattr(adv, "rssi", None),
                    service_uuids=list(getattr(adv, "service_uuids", []) or []),
                    manufacturer_data_keys=list(
                        (getattr(adv, "manufacturer_data", {}) or {}).keys()
                    ),
                )
        return None

    async def _connect_to_address_locked(self, target_address: str) -> None:
        self.last_error = None
        self.service_verified = False
        self.characteristic_verified = False
        self.notifications_enabled = False
        self.reset_decoder_for_new_capture()

        await self._set_state(
            ConnectionState.CONNECTING,
            f"Connecting to {self.pod_name} ({target_address})...",
        )

        loop = asyncio.get_running_loop()

        def _on_disconnected(_client: Any) -> None:
            loop.call_soon_threadsafe(
                lambda: asyncio.create_task(self._handle_unexpected_disconnect())
            )

        client = BleakClient(
            target_address,
            disconnected_callback=_on_disconnected,
            timeout=12.0,
        )

        try:
            await client.connect()
            if not client.is_connected:
                raise RuntimeError("BLE link did not confirm connected state.")

            self._client = client
            self._reconnect_attempts = 0
            await self._set_state(
                ConnectionState.CONNECTED,
                f"BLE connection established with {self.pod_name}.",
            )
            await self._emit(
                {
                    "event": "device_connected",
                    "pod": self.pod_name,
                    "address": target_address,
                }
            )

            # Step 3: Verify fixed KneeSense BLE service and notification characteristic
            services = client.services
            target_service = services.get_service(BLE_SERVICE_UUID)
            if target_service is None:
                raise RuntimeError(
                    f"Required KneeSense service {BLE_SERVICE_UUID} not found on {self.pod_name}."
                )
            self.service_verified = True

            target_char = target_service.get_characteristic(BLE_DATA_CHAR_UUID)
            if target_char is None:
                raise RuntimeError(
                    f"Required data characteristic {BLE_DATA_CHAR_UUID} not found on {self.pod_name}."
                )
            props = [p.lower() for p in (target_char.properties or [])]
            if "notify" not in props:
                raise RuntimeError(
                    f"Characteristic {BLE_DATA_CHAR_UUID} does not support BLE notifications (properties: {props})."
                )
            self.characteristic_verified = True

            # Step 4: Enable notifications (starts firmware streaming)
            def _notification_cb(_sender: Any, data: bytearray) -> None:
                t_host_ns = time.time_ns()
                raw_bytes = bytes(data)
                loop.call_soon_threadsafe(
                    lambda: asyncio.create_task(
                        self.handle_raw_notification(raw_bytes, t_host_ns)
                    )
                )

            await client.start_notify(BLE_DATA_CHAR_UUID, _notification_cb)
            self.notifications_enabled = True

            # IMPORTANT: Connected with notifications enabled is WAITING_FOR_DATA, NOT STREAMING!
            await self._set_state(
                ConnectionState.WAITING_FOR_DATA,
                "Connected — waiting for sensor data.",
            )
            await self._emit(
                {
                    "event": "notifications_enabled",
                    "pod": self.pod_name,
                    "service_uuid": BLE_SERVICE_UUID,
                    "characteristic_uuid": BLE_DATA_CHAR_UUID,
                }
            )

        except Exception as exc:
            self.last_error = str(exc)
            try:
                if client.is_connected:
                    await client.disconnect()
            except Exception:
                pass
            self._client = None
            self.notifications_enabled = False
            await self._set_state(ConnectionState.ERROR, self.last_error)
            raise

    async def handle_raw_notification(
        self, payload: bytes, t_host_ns: int
    ) -> PacketDecodeResult:
        """
        Process one binary BLE notification through the strict decoder, write to active
        CSV recorder if recording, update connection state, and emit throttled WS events.
        """
        result = self.decoder.decode_notification(payload, t_host_ns)

        recorder = (
            self._active_recorder_getter() if self._active_recorder_getter else None
        )
        if recorder is not None:
            recorder.record_packet(self.pod_name, result)

        if not result.valid:
            self.last_error = result.error_reason
            if self.decoder.total_valid_samples == 0:
                await self._set_state(
                    ConnectionState.INVALID_DATA,
                    result.error_reason or "Received notification failed validation.",
                )
            await self._emit(
                {
                    "event": "invalid_packet",
                    "pod": self.pod_name,
                    "reason": result.error_reason,
                    "reboot_detected": result.reboot_detected,
                    "total_invalid_notifications": self.decoder.total_invalid_notifications,
                }
            )
            return result

        # Valid notification with >= 1 decoded samples
        self._last_valid_monotonic = time.monotonic()
        self.last_notification_time_iso = datetime.now(timezone.utc).isoformat()
        self.last_error = None

        # Mark STREAMING only after valid decoded samples arrive and timestamps advance
        if self.decoder.total_valid_samples >= 2 and self.state != ConnectionState.STREAMING:
            await self._set_state(
                ConnectionState.STREAMING,
                f"Receiving valid movement data from {self.pod_name}.",
            )
        elif (
            self.decoder.total_valid_samples == 1
            and self.state == ConnectionState.INVALID_DATA
        ):
            await self._set_state(
                ConnectionState.WAITING_FOR_DATA,
                "First valid sample received; confirming advancing timestamps.",
            )

        if result.sequence_gap > 0:
            await self._emit(
                {
                    "event": "sequence_gap",
                    "pod": self.pod_name,
                    "missing_samples": result.sequence_gap,
                    "total_missing_samples": self.decoder.missing_sample_count,
                    "seq0": result.seq0,
                }
            )

        if result.flag_late or result.flag_imu_error or result.flag_overflow:
            await self._emit(
                {
                    "event": "firmware_flag",
                    "pod": self.pod_name,
                    "late": result.flag_late,
                    "imu_error": result.flag_imu_error,
                    "overflow": result.flag_overflow,
                    "counts": {
                        "late_packets": self.decoder.flag_late_packets,
                        "imu_error_packets": self.decoder.flag_imu_error_packets,
                        "overflow_packets": self.decoder.flag_overflow_packets,
                    },
                }
            )

        # Batch sample telemetry to ~25 Hz (every 40 ms) to keep frontend responsive
        for sample in result.samples:
            self._pending_ws_samples.append(sample.to_telemetry_dict())
        if len(self._pending_ws_samples) > 120:
            self._pending_ws_samples = self._pending_ws_samples[-120:]

        now_m = time.monotonic()
        if (now_m - self._last_ws_flush_monotonic) >= 0.04 and self._pending_ws_samples:
            batch = self._pending_ws_samples
            self._pending_ws_samples = []
            self._last_ws_flush_monotonic = now_m
            await self._emit(
                {
                    "event": "valid_sample_received",
                    "pod": self.pod_name,
                    "samples": batch,
                    "status": self.status_dict(),
                }
            )

        if (now_m - self._last_rate_emit_monotonic) >= 0.5:
            self._last_rate_emit_monotonic = now_m
            await self._emit(
                {
                    "event": "sampling_rate_updated",
                    "pod": self.pod_name,
                    "rolling_rate_hz": self.decoder.get_rolling_rate_hz(),
                    "total_rate_hz": self.decoder.get_total_rate_hz(),
                    "target_rate_hz": TARGET_SAMPLE_RATE_HZ,
                    "total_valid_samples": self.decoder.total_valid_samples,
                }
            )

        return result

    async def check_stale(self) -> None:
        if self.state != ConnectionState.STREAMING:
            return
        if self._last_valid_monotonic is None:
            return
        elapsed_ms = (time.monotonic() - self._last_valid_monotonic) * 1000.0
        if elapsed_ms >= self.stale_timeout_ms:
            await self._set_state(
                ConnectionState.STALE,
                f"No valid data received from {self.pod_name} for {int(elapsed_ms)} ms.",
            )
            await self._emit(
                {
                    "event": "stale_connection",
                    "pod": self.pod_name,
                    "elapsed_ms": int(elapsed_ms),
                    "stale_timeout_ms": self.stale_timeout_ms,
                }
            )

    def _cancel_reconnect_task(self) -> None:
        if self._reconnect_task is not None and not self._reconnect_task.done():
            self._reconnect_task.cancel()
        self._reconnect_task = None

    async def _handle_unexpected_disconnect(self) -> None:
        if self._manual_disconnect:
            return
        self._client = None
        self.notifications_enabled = False
        await self._set_state(
            ConnectionState.DISCONNECTED,
            f"BLE connection lost for {self.pod_name}.",
        )
        await self._emit(
            {
                "event": "disconnection",
                "pod": self.pod_name,
                "reason": "unexpected_disconnect",
            }
        )

        # Controlled automatic reconnect with exponential backoff if we know the address
        if self.discovered is not None and self._reconnect_task is None:
            self._reconnect_task = asyncio.create_task(self._reconnect_with_backoff())

    async def _reconnect_with_backoff(self) -> None:
        try:
            for attempt in range(1, self._max_reconnect_attempts + 1):
                if self._manual_disconnect or self.discovered is None:
                    return
                delay_sec = 2 ** (attempt - 1)  # 1s, 2s, 4s
                self._reconnect_attempts = attempt
                await self._emit(
                    {
                        "event": "reconnection",
                        "pod": self.pod_name,
                        "status": "attempting",
                        "attempt": attempt,
                        "max_attempts": self._max_reconnect_attempts,
                        "backoff_sec": delay_sec,
                    }
                )
                await asyncio.sleep(delay_sec)
                try:
                    async with self._lock:
                        if self._manual_disconnect or self.discovered is None:
                            return
                        await self._connect_to_address_locked(self.discovered.address)
                    await self._emit(
                        {
                            "event": "reconnection",
                            "pod": self.pod_name,
                            "status": "succeeded",
                            "attempt": attempt,
                        }
                    )
                    return
                except Exception as exc:
                    self.last_error = f"Reconnect attempt {attempt} failed: {exc}"
            await self._emit(
                {
                    "event": "reconnection",
                    "pod": self.pod_name,
                    "status": "exhausted",
                    "attempts": self._max_reconnect_attempts,
                }
            )
        finally:
            self._reconnect_task = None

    async def disconnect(self) -> Dict[str, Any]:
        self._manual_disconnect = True
        self._cancel_reconnect_task()
        async with self._lock:
            client = self._client
            self._client = None
            if client is not None:
                try:
                    if self.notifications_enabled and getattr(client, "is_connected", False):
                        await client.stop_notify(BLE_DATA_CHAR_UUID)
                except Exception:
                    pass
                try:
                    if getattr(client, "is_connected", False):
                        await client.disconnect()
                except Exception:
                    pass
            self.notifications_enabled = False
            self.service_verified = False
            self.characteristic_verified = False
            await self._set_state(
                ConnectionState.DISCONNECTED,
                f"Disconnected from {self.pod_name}.",
            )
            await self._emit(
                {
                    "event": "disconnection",
                    "pod": self.pod_name,
                    "reason": "operator_disconnect",
                }
            )
            return self.status_dict()


class KneeSenseBleManager:
    """
    Coordinates BLE scanning, independent KS-THIGH and KS-SHANK pods,
    stale-data monitoring, and non-conflicting session CSV recording.
    """

    def __init__(
        self,
        base_data_dir: Path,
        emit_event: EventCallback,
        stale_timeout_ms: int = 500,
    ) -> None:
        self.base_data_dir = base_data_dir.resolve()
        self._emit = emit_event
        self._scan_lock = asyncio.Lock()
        self._recording_lock = asyncio.Lock()
        self.active_recorder: Optional[SessionRecorder] = None
        self.last_completed_session_id: Optional[str] = None
        self._watchdog_task: Optional[asyncio.Task[None]] = None

        self.pods: Dict[PodName, PodController] = {
            "KS-THIGH": PodController(
                "KS-THIGH", emit_event, stale_timeout_ms=stale_timeout_ms
            ),
            "KS-SHANK": PodController(
                "KS-SHANK", emit_event, stale_timeout_ms=stale_timeout_ms
            ),
        }
        for pod in self.pods.values():
            pod.bind_recorder_getter(lambda: self.active_recorder)

    def start_watchdog(self) -> None:
        if self._watchdog_task is None or self._watchdog_task.done():
            self._watchdog_task = asyncio.create_task(self._watchdog_loop())

    async def shutdown(self) -> None:
        if self._watchdog_task is not None:
            self._watchdog_task.cancel()
            try:
                await self._watchdog_task
            except asyncio.CancelledError:
                pass
        if self.active_recorder is not None:
            self.active_recorder.stop(interrupted=True)
            self.active_recorder = None
        for pod in self.pods.values():
            try:
                await pod.disconnect()
            except Exception:
                pass

    async def _watchdog_loop(self) -> None:
        while True:
            await asyncio.sleep(0.2)
            for pod in self.pods.values():
                await pod.check_stale()
            if self.active_recorder is not None:
                self.active_recorder.write_status_files()

    async def scan_devices(self, timeout_sec: float = 5.0) -> Dict[str, Any]:
        if not BLEAK_AVAILABLE:
            raise RuntimeError(
                f"Bleak BLE library is not installed on this runtime: {BLEAK_IMPORT_ERROR}"
            )
        async with self._scan_lock:
            for pod in self.pods.values():
                if pod.state in (
                    ConnectionState.DISCONNECTED,
                    ConnectionState.NOT_FOUND,
                    ConnectionState.DISCOVERED,
                    ConnectionState.ERROR,
                ):
                    await pod._set_state(
                        ConnectionState.SCANNING,
                        f"Scanning for {pod.pod_name}...",
                    )

            found_map: Dict[PodName, DiscoveredDeviceInfo] = {}
            other_devices: List[Dict[str, Any]] = []

            devices_and_adv = await BleakScanner.discover(
                timeout=timeout_sec, return_adv=True
            )
            for device, adv in devices_and_adv.values():
                name = (device.name or adv.local_name or "").strip()
                info = DiscoveredDeviceInfo(
                    name=name or "(unnamed)",
                    address=device.address,
                    rssi=getattr(adv, "rssi", None),
                    service_uuids=list(getattr(adv, "service_uuids", []) or []),
                    manufacturer_data_keys=list(
                        (getattr(adv, "manufacturer_data", {}) or {}).keys()
                    ),
                )
                if name == "KS-THIGH":
                    found_map["KS-THIGH"] = info
                elif name == "KS-SHANK":
                    found_map["KS-SHANK"] = info
                elif BLE_SERVICE_UUID.lower() in [
                    u.lower() for u in info.service_uuids
                ]:
                    other_devices.append(info.to_dict())

            await self.pods["KS-THIGH"].set_discovered(found_map.get("KS-THIGH"))
            await self.pods["KS-SHANK"].set_discovered(found_map.get("KS-SHANK"))

            return {
                "scanned_at": datetime.now(timezone.utc).isoformat(),
                "timeout_sec": timeout_sec,
                "devices": {
                    "KS-THIGH": (
                        found_map["KS-THIGH"].to_dict()
                        if "KS-THIGH" in found_map
                        else None
                    ),
                    "KS-SHANK": (
                        found_map["KS-SHANK"].to_dict()
                        if "KS-SHANK" in found_map
                        else None
                    ),
                },
                "matching_service_other_devices": other_devices,
            }

    async def start_recording(self, metadata: SessionMetadata) -> Dict[str, Any]:
        async with self._recording_lock:
            if self.active_recorder is not None:
                raise RuntimeError(
                    f"Recording already active for session '{self.active_recorder.metadata.session_id}'. Stop it before starting a new capture."
                )

            # Confirm at least one pod is actively streaming before starting a real capture
            streaming_pods = [
                name
                for name, pod in self.pods.items()
                if pod.state == ConnectionState.STREAMING
            ]
            if not streaming_pods:
                raise RuntimeError(
                    "No sensor pod is currently STREAMING valid data. Connect and confirm live data on KS-THIGH (and optionally KS-SHANK) before starting a recording."
                )

            recorder = SessionRecorder(self.base_data_dir, metadata)
            self.active_recorder = recorder
            status = recorder.build_capture_status()
            await self._emit(
                {
                    "event": "acquisition_started",
                    "session_id": metadata.session_id,
                    "streaming_pods": streaming_pods,
                    "capture_status": status,
                }
            )
            return status

    async def stop_recording(self) -> Dict[str, Any]:
        async with self._recording_lock:
            if self.active_recorder is None:
                raise RuntimeError("No active recording to stop.")
            recorder = self.active_recorder
            self.active_recorder = None
            result = recorder.stop(interrupted=False)
            self.last_completed_session_id = recorder.metadata.session_id
            await self._emit(
                {
                    "event": "acquisition_stopped",
                    "session_id": recorder.metadata.session_id,
                    **result,
                }
            )
            return result

    def acquisition_status(self) -> Dict[str, Any]:
        if self.active_recorder is not None:
            return {
                "recording": True,
                "active_session_id": self.active_recorder.metadata.session_id,
                "capture_status": self.active_recorder.build_capture_status(),
                "last_completed_session_id": self.last_completed_session_id,
            }
        return {
            "recording": False,
            "active_session_id": None,
            "capture_status": None,
            "last_completed_session_id": self.last_completed_session_id,
        }
