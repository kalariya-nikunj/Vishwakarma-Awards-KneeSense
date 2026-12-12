"""
KneeSense Local BLE Backend — FastAPI HTTP + WebSocket service.
Run locally on the Windows laptop with Bluetooth hardware attached.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import os
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Set

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .ble_manager import BLEAK_AVAILABLE, BLEAK_IMPORT_ERROR, KneeSenseBleManager
from .protocol import (
    BLE_DATA_CHAR_UUID,
    BLE_SERVICE_UUID,
    NOMINAL_ACCEL_MG_PER_LSB,
    NOMINAL_ACCEL_RANGE_G,
    NOMINAL_GYRO_MDPS_PER_LSB,
    NOMINAL_GYRO_RANGE_DPS,
    TARGET_SAMPLE_RATE_HZ,
)
from .session_logger import (
    SUPPORTED_TASKS,
    SessionMetadata,
    load_session_diagnostics,
    load_session_summary,
)

# Default raw capture storage directory: <repo_root>/data/
REPO_ROOT = Path(__file__).resolve().parents[2]
BASE_DATA_DIR = Path(os.environ.get("KNEESENSE_DATA_DIR", str(REPO_ROOT / "data"))).resolve()
DEFAULT_STALE_TIMEOUT_MS = int(os.environ.get("KNEESENSE_STALE_TIMEOUT_MS", "500"))


class WebSocketHub:
    def __init__(self) -> None:
        self._clients: Set[WebSocket] = set()
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        async with self._lock:
            self._clients.add(ws)

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            self._clients.discard(ws)

    async def broadcast(self, payload: Dict[str, Any]) -> None:
        async with self._lock:
            clients = list(self._clients)
        if not clients:
            return
        dead: List[WebSocket] = []
        for ws in clients:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        if dead:
            async with self._lock:
                for ws in dead:
                    self._clients.discard(ws)


ws_hub = WebSocketHub()
ble_manager = KneeSenseBleManager(
    base_data_dir=BASE_DATA_DIR,
    emit_event=ws_hub.broadcast,
    stale_timeout_ms=DEFAULT_STALE_TIMEOUT_MS,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    BASE_DATA_DIR.mkdir(parents=True, exist_ok=True)
    ble_manager.start_watchdog()
    yield
    await ble_manager.shutdown()


app = FastAPI(
    title="KneeSense Local BLE Acquisition Backend",
    version="0.1.0-draft",
    lifespan=lifespan,
)

default_origins = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]
extra_origins = [
    o.strip()
    for o in os.environ.get("KNEESENSE_ALLOWED_ORIGINS", "").split(",")
    if o.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=default_origins + extra_origins,
    allow_origin_regex=r"^https://ais-(dev|pre)-[a-zA-Z0-9-]+\.[a-z0-9-]+\.run\.app$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
)


# ============================================================================
# REQUEST MODELS
# ============================================================================


class ScanRequest(BaseModel):
    timeout_sec: float = Field(default=5.0, ge=1.0, le=20.0)


class ConnectRequest(BaseModel):
    address: Optional[str] = None


class StaleTimeoutRequest(BaseModel):
    stale_timeout_ms: int = Field(ge=150, le=10000)


class AcquisitionStartRequest(BaseModel):
    session_id: Optional[str] = None
    participant: str = Field(min_length=1, max_length=32)
    age_group: str = ""
    age: Optional[int] = Field(default=None, ge=1, le=120)
    sex: str = ""
    height_cm: Optional[float] = Field(default=None, ge=50, le=250)
    weight_kg: Optional[float] = Field(default=None, ge=15, le=300)
    leg: str = "right"
    task: Literal["walk10m", "chairstand30", "standing", "rig", "sync_bench"] = "walk10m"
    trial: int = Field(default=1, ge=1, le=999)
    firmware_version: str = "draft-v1"
    fsr_resistors_ohm: List[int] = Field(default_factory=lambda: [10000, 10000, 10000, 10000])
    mounting: str = "outer_thigh_and_outer_shank"
    reference: str = "uncalibrated_raw_counts"
    notes: str = ""


# ============================================================================
# HEALTH & CONFIGURATION ENDPOINTS
# ============================================================================


@app.get("/api/health")
async def get_health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "service": "kneesense-local-ble-backend",
        "protocol_status": "DRAFT_PENDING_PHYSICAL_VALIDATION",
        "bleak_available": BLEAK_AVAILABLE,
        "bleak_error": BLEAK_IMPORT_ERROR,
        "ble_service_uuid": BLE_SERVICE_UUID,
        "ble_data_char_uuid": BLE_DATA_CHAR_UUID,
        "data_directory": str(BASE_DATA_DIR),
        "target_sample_rate_hz": TARGET_SAMPLE_RATE_HZ,
        "nominal_units": {
            "accel_range_g": NOMINAL_ACCEL_RANGE_G,
            "accel_mg_per_lsb": NOMINAL_ACCEL_MG_PER_LSB,
            "gyro_range_dps": NOMINAL_GYRO_RANGE_DPS,
            "gyro_mdps_per_lsb": NOMINAL_GYRO_MDPS_PER_LSB,
            "fsr_unit": "ADC counts (0-4095)",
        },
        "pods": {
            "KS-THIGH": ble_manager.pods["KS-THIGH"].status_dict(),
            "KS-SHANK": ble_manager.pods["KS-SHANK"].status_dict(),
        },
        "acquisition": ble_manager.acquisition_status(),
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.post("/api/config/stale-timeout")
async def set_stale_timeout(body: StaleTimeoutRequest) -> Dict[str, Any]:
    for pod in ble_manager.pods.values():
        pod.stale_timeout_ms = body.stale_timeout_ms
    return {"stale_timeout_ms": body.stale_timeout_ms}


# ============================================================================
# DEVICE DISCOVERY & INDEPENDENT POD LIFECYCLE ENDPOINTS
# ============================================================================


@app.post("/api/devices/scan")
async def scan_devices(body: Optional[ScanRequest] = None) -> Dict[str, Any]:
    timeout_sec = body.timeout_sec if body else 5.0
    try:
        return await ble_manager.scan_devices(timeout_sec=timeout_sec)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"BLE scan failed: {exc}") from exc


@app.post("/api/devices/KS-THIGH/connect")
async def connect_thigh(body: Optional[ConnectRequest] = None) -> Dict[str, Any]:
    try:
        return await ble_manager.pods["KS-THIGH"].connect(
            address=body.address if body else None
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"KS-THIGH connect failed: {exc}") from exc


@app.post("/api/devices/KS-THIGH/disconnect")
async def disconnect_thigh() -> Dict[str, Any]:
    return await ble_manager.pods["KS-THIGH"].disconnect()


@app.get("/api/devices/KS-THIGH/status")
async def status_thigh() -> Dict[str, Any]:
    return ble_manager.pods["KS-THIGH"].status_dict()


@app.post("/api/devices/KS-SHANK/connect")
async def connect_shank(body: Optional[ConnectRequest] = None) -> Dict[str, Any]:
    try:
        return await ble_manager.pods["KS-SHANK"].connect(
            address=body.address if body else None
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"KS-SHANK connect failed: {exc}") from exc


@app.post("/api/devices/KS-SHANK/disconnect")
async def disconnect_shank() -> Dict[str, Any]:
    return await ble_manager.pods["KS-SHANK"].disconnect()


@app.get("/api/devices/KS-SHANK/status")
async def status_shank() -> Dict[str, Any]:
    return ble_manager.pods["KS-SHANK"].status_dict()


# ============================================================================
# ACQUISITION & SESSION STORAGE ENDPOINTS
# ============================================================================


@app.post("/api/acquisition/start")
async def start_acquisition(body: AcquisitionStartRequest) -> Dict[str, Any]:
    if body.task not in SUPPORTED_TASKS:
        raise HTTPException(status_code=400, detail=f"Unsupported task: {body.task}")

    date_prefix = datetime.now().strftime("%Y%m%d")
    generated_id = f"{date_prefix}_{body.participant}_{body.task}{body.trial}"
    session_id = (body.session_id or generated_id).strip()

    metadata = SessionMetadata(
        session_id=session_id,
        participant=body.participant.strip(),
        age_group=body.age_group.strip(),
        age=body.age,
        sex=body.sex.strip(),
        height_cm=body.height_cm,
        weight_kg=body.weight_kg,
        leg=body.leg.strip() or "right",
        task=body.task,
        trial=body.trial,
        firmware_version=body.firmware_version.strip() or "draft-v1",
        sample_rate_hz=TARGET_SAMPLE_RATE_HZ,
        accel_range_g=NOMINAL_ACCEL_RANGE_G,
        gyro_range_dps=NOMINAL_GYRO_RANGE_DPS,
        fsr_resistors_ohm=body.fsr_resistors_ohm,
        mounting=body.mounting.strip(),
        reference=body.reference.strip(),
        notes=body.notes.strip(),
    )

    try:
        return await ble_manager.start_recording(metadata)
    except FileExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.post("/api/acquisition/stop")
async def stop_acquisition() -> Dict[str, Any]:
    try:
        return await ble_manager.stop_recording()
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.get("/api/acquisition/status")
async def get_acquisition_status() -> Dict[str, Any]:
    return ble_manager.acquisition_status()


@app.get("/api/sessions")
async def list_sessions() -> Dict[str, Any]:
    sessions: List[Dict[str, Any]] = []
    if BASE_DATA_DIR.exists():
        for entry in sorted(BASE_DATA_DIR.iterdir(), reverse=True):
            if entry.is_dir() and (entry / "session.json").exists():
                try:
                    sessions.append(load_session_summary(BASE_DATA_DIR, entry.name))
                except Exception:
                    continue
    return {"sessions": sessions}


@app.get("/api/session/{session_id}/summary")
async def get_session_summary(session_id: str) -> Dict[str, Any]:
    try:
        return load_session_summary(BASE_DATA_DIR, session_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/session/{session_id}/diagnostics")
async def get_session_diagnostics(session_id: str) -> Dict[str, Any]:
    try:
        return load_session_diagnostics(BASE_DATA_DIR, session_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ============================================================================
# REAL-TIME WEBSOCKET TELEMETRY (/ws/sensors)
# ============================================================================


@app.websocket("/ws/sensors")
async def ws_sensors(ws: WebSocket) -> None:
    await ws_hub.connect(ws)
    try:
        # Send immediate full state snapshot on connect for clean UI reconciliation
        await ws.send_json(
            {
                "event": "initial_state",
                "pods": {
                    "KS-THIGH": ble_manager.pods["KS-THIGH"].status_dict(),
                    "KS-SHANK": ble_manager.pods["KS-SHANK"].status_dict(),
                },
                "acquisition": ble_manager.acquisition_status(),
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
        )
        while True:
            # Keep socket alive and allow client ping / status refresh requests
            msg = await ws.receive_text()
            if msg == "ping":
                await ws.send_json({"event": "pong", "timestamp": datetime.now(timezone.utc).isoformat()})
            elif msg == "refresh":
                await ws.send_json(
                    {
                        "event": "initial_state",
                        "pods": {
                            "KS-THIGH": ble_manager.pods["KS-THIGH"].status_dict(),
                            "KS-SHANK": ble_manager.pods["KS-SHANK"].status_dict(),
                        },
                        "acquisition": ble_manager.acquisition_status(),
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    }
                )
    except WebSocketDisconnect:
        await ws_hub.disconnect(ws)
    except Exception:
        await ws_hub.disconnect(ws)
