"""One loopback service owns the radios, session state, camera and offline operator UI."""

import asyncio
import os
import tempfile
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field, SecretStr, StrictBool
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from . import ai_key, capture, integrations, markers, preflight, reports
from .pose_jobs import PoseJobs
from .store import Conflict, Store

ROOT = Path(__file__).resolve().parents[1]
COOKIE = "kneesense_operator"
LIVE = ("connecting", "recording")
WEAR = ("walk", "chair", "flexion")
LOOPBACK = {"127.0.0.1", "localhost", "::1", "testserver"}
PROTOCOL_NAMES = {
    "bench": (
        "Sensor response",
        "Rotate the two pods separately and press each of the four insole sites.",
    ),
    "sync": (
        "Clock agreement",
        "Fit the two board clocks using shared taps, then check them with common rotation.",
    ),
    "rig": (
        "Angle calibration",
        "Use five rig angles and three repeats with independent goniometer readings.",
    ),
    "walk": (
        "Comfortable 10 m walk",
        "Time both torso crossings and record steady, straight walking.",
    ),
    "chair": (
        "30-second chair stand",
        "Record the thirty-second task and the independent count of complete rises.",
    ),
    "flexion": (
        "Knee flexion and extension",
        "Observe the instrumented knee through the planned movement and record its reference.",
    ),
}
PUBLIC = {"/api/status", "/api/auth/setup", "/api/auth/login"}


class Credentials(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    password: SecretStr = Field(min_length=8, max_length=256)


class Participant(BaseModel):
    id: str | None = Field(default=None, pattern=r"^P[0-9]{2,8}$")
    age: int | None = Field(default=None, ge=0, le=120)
    sex: str = Field(default="", max_length=48)
    height_cm: float | None = Field(default=None, gt=0, le=300)
    weight_kg: float | None = Field(default=None, gt=0, le=700)
    symptoms: str = Field(default="", max_length=2000)
    history: str = Field(default="", max_length=2000)
    activity: str = Field(default="", max_length=500)
    consent: bool = False
    consent_video: bool = False
    consent_cloud: bool = False


class SessionIn(BaseModel):
    capture_mode: Literal["wearables", "camera", "combined"] = "wearables"
    participant_id: str | None = None
    leg: Literal["left", "right"] | None = None
    protocol: Literal["bench", "sync", "rig", "walk", "chair", "flexion"]
    visit_id: str = Field(default="V1", min_length=1, max_length=80)
    visit_date: date = Field(default_factory=date.today)
    trial: int = Field(default=1, ge=1, le=999)
    duration_s: int | None = Field(default=None, ge=1, le=3600)


class AIRequest(BaseModel):
    consent_ai: StrictBool = False


class CameraCourse(BaseModel):
    clip_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    crossings_s: list[float] = Field(min_length=2, max_length=2)


class Start(BaseModel):
    camera_handshake: bool = False
    addresses: dict[str, str | None] = Field(default_factory=dict)
    standing_goniometer_deg: float | None = Field(default=None, ge=-90, le=180)
    goniometer_same_zero_pose: bool = False
    relative_only: bool = False


class Profile(BaseModel):
    bench_id: str
    sync_id: str
    rig_id: str | None = None
    thresholds: dict | None = None


class Rig(BaseModel):
    calibration: dict
    zero_interval: list[float]
    windows: list[dict]


def create_app(home=None, hub=None):
    store = Store(
        home
        or os.environ.get("KNEESENSE_HOME")
        or Path.home() / ".local" / "share" / "kneesense-round3"
    )
    hub = hub or capture.CaptureHub()
    processing = set()
    session_lock = asyncio.Lock()
    cloud_configured = integrations.cloud_available()
    operator_ai_key = os.environ.get("OPENAI_API_KEY")

    def enable_ai(key):
        nonlocal operator_ai_key
        operator_ai_key = key

    def resolve(sid):
        s = store.session(sid)
        if not s:
            raise HTTPException(404, "Session not found.")
        return s, store.sessions_dir / sid

    def reconcile(s, recover=False):
        if s["state"] not in LIVE:
            return s
        folder = store.sessions_dir / s["id"]
        snap = hub.snapshot(s["id"])
        state = snap["state"]
        result = reports.read(folder / "hardware_results.json") or {}
        if state not in (
            "idle",
            "connecting",
            "recording",
            "complete",
            "failed",
            "stopped",
        ):
            return s
        if state == "idle" and not recover:
            return s
        if state == "idle":
            # This process no longer owns the connection. Keep every complete row after a restart.
            status = reports.read(folder / "capture_status.json") or {}
            state = {
                "complete": "complete",
                "invalid": "complete",
                "failed": "failed",
                "interrupted": "stopped",
            }.get(status.get("status"), "failed")
        quality = result.get("status") if state not in LIVE else None
        if state != s["state"] or quality != s["quality"]:
            store.update(s["id"], state, quality)
            return dict(s, state=state, quality=quality)
        return s

    def sessions(code=None):
        return [reconcile(s) for s in store.sessions(code)]

    def camera_saved(sid):
        s, folder = resolve(sid)
        if s.get("capture_mode") == "camera":
            clip = markers.report_clip(folder)
            result = markers.pose_scope(clip).get("report") if clip else None
            quality = {"ready": "pass", "partial": "review", "insufficient": "withheld"}.get((result or {}).get("status"), "pending")
            store.update(sid, "complete", quality)

    def pose_finished(clip, result):
        selected = markers.report_clip(store.sessions_dir / clip["session_id"])
        if selected and selected.name == clip["id"]:
            camera_saved(clip["session_id"])

    jobs = PoseJobs(pose_finished)

    @asynccontextmanager
    async def lifespan(app):
        # A second service must not release another process's BLE reservation after startup.
        import fcntl

        with (store.home / "operator.lock").open("a+") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise RuntimeError(
                    "KneeSense is already running for this workspace."
                ) from exc
            for old in store.sessions():
                reconcile(old, recover=True)
            local_keys = await ai_key.listen(store.home, enable_ai)
            try:
                yield
            finally:
                if local_keys:
                    local_keys.close()
                    await local_keys.wait_closed()
                    (store.home / ai_key.SOCKET_NAME).unlink(missing_ok=True)
                for s in sessions():
                    if s["state"] in LIVE:
                        await hub.stop(s["id"])
                await run_in_threadpool(jobs.close)

    app = FastAPI(
        title="KneeSense Round 3",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )
    app.state.store = store
    app.state.hub = hub

    @app.middleware("http")
    async def local_access(request, call_next):
        if request.url.hostname not in LOOPBACK:
            return JSONResponse(
                {"detail": "Open the app on this laptop using localhost."}, 400
            )
        path = request.url.path
        origin = request.headers.get("origin")
        if request.method not in ("GET", "HEAD", "OPTIONS") and origin:
            remote = urlsplit(origin)
            if (
                remote.scheme not in ("http", "https")
                or remote.hostname not in LOOPBACK
                or origin.rstrip("/") != str(request.base_url).rstrip("/")
            ):
                return JSONResponse({"detail": "Use the app on its local origin."}, 403)
        if (
            path.startswith("/api/")
            and path not in PUBLIC
            and not store.operator(request.cookies.get(COOKIE))
        ):
            return JSONResponse(
                {"detail": "Sign in to the local operator workspace."}, 401
            )
        res = await call_next(request)
        res.headers["X-Content-Type-Options"] = "nosniff"
        res.headers["Referrer-Policy"] = "same-origin"
        res.headers["X-Frame-Options"] = "SAMEORIGIN"
        if path.startswith("/api/"):
            res.headers["Cache-Control"] = "no-store"
        return res

    @app.exception_handler(ValueError)
    async def validation(request, exc):
        return JSONResponse(
            {"detail": str(exc)}, status_code=409 if isinstance(exc, Conflict) else 422
        )

    @app.get("/api/status")
    def status(request: Request):
        user = store.operator(request.cookies.get(COOKIE))
        active = (
            next((s["id"] for s in sessions() if s["state"] in LIVE), None)
            if user
            else None
        )
        protocols = [
            {
                "id": k,
                "label": v[0],
                "description": v[1],
                "duration_s": capture.DEFAULT_DURATIONS[k],
            }
            for k, v in PROTOCOL_NAMES.items()
        ]
        return {
            "setup_required": not store.is_setup(),
            "operator": user,
            "active_session_id": active,
            "firebase_enabled": cloud_configured,
            "ai_enabled": bool(operator_ai_key),
            "protocols": protocols,
        }

    def sign_in(input, response):
        name = input.name.strip()
        token = store.login(name, input.password.get_secret_value())
        if not token:
            raise HTTPException(401, "Operator name or password does not match.")
        response.set_cookie(
            COOKIE, token, max_age=43200, httponly=True, samesite="strict", path="/"
        )
        return {"name": name}

    @app.post("/api/auth/setup")
    def setup(input: Credentials, response: Response):
        if not input.name.strip():
            raise ValueError("Enter an operator name.")
        store.setup(input.name.strip(), input.password.get_secret_value())
        return sign_in(input, response)

    @app.post("/api/auth/login")
    def login(input: Credentials, response: Response):
        return sign_in(input, response)

    @app.post("/api/auth/logout")
    def logout(request: Request, response: Response):
        store.logout(request.cookies.get(COOKIE))
        response.delete_cookie(COOKIE, path="/")
        return {"message": "Signed out."}

    @app.get("/api/participants")
    def list_people():
        return store.participants()

    @app.post("/api/participants", status_code=201)
    def add_person(input: Participant):
        if not input.consent:
            raise ValueError(
                "Record the participant’s consent before creating their study record."
            )
        return store.add_participant(input.model_dump())

    @app.get("/api/sessions")
    def list_sessions():
        return sessions()

    @app.post("/api/sessions", status_code=201)
    def new_session(input: SessionIn):
        data = input.model_dump(mode="json")
        protocol = input.protocol
        if protocol in WEAR and (not input.participant_id or not input.leg):
            raise ValueError(
                "Choose a consenting participant and their instrumented side."
            )
        if input.capture_mode in ("camera", "combined"):
            if protocol != "walk":
                raise ValueError("Choose the comfortable walking protocol for a camera capture mode.")
            person = store.participant(input.participant_id)
            if not person or person.get("consent_video") is not True:
                raise ValueError("Choose a participant with recorded video consent for a camera session.")
        default = capture.DEFAULT_DURATIONS[protocol]
        data["duration_s"] = input.duration_s or default
        if (
            protocol in ("bench", "sync", "rig", "chair")
            and data["duration_s"] != default
        ):
            raise ValueError(f"The {protocol} protocol takes {default} seconds.")
        if input.capture_mode in ("camera", "combined") and data["duration_s"] > 175:
            raise ValueError("Allow up to 175 seconds for a session with the camera.")
        if input.capture_mode != "camera" and protocol in ("walk", "flexion") and data["duration_s"] < 25:
            raise ValueError("Allow at least 25 seconds for the two cue groups.")
        return store.add_session(data)

    @app.get("/api/sessions/{sid}")
    def single(sid: str):
        return reconcile(resolve(sid)[0])

    @app.get("/api/devices")
    async def devices():
        if any(s["state"] in LIVE for s in sessions()):
            raise Conflict("A recording already owns the Bluetooth adapter.")
        try:
            return await hub.scan()
        except Exception as exc:
            raise HTTPException(
                503,
                f"Bluetooth scan could not finish. Check Bluetooth power and close other readers. {exc}",
            ) from exc

    @app.get("/api/preflight")
    def equipment():
        return preflight.status(store)

    @app.post("/api/preflight/reset")
    def clear_equipment():
        (store.home / "active_preflight.json").unlink(missing_ok=True)
        return preflight.status(store)

    @app.post("/api/preflight")
    def save_equipment(input: Profile):
        preflight.save_profile(
            store, input.bench_id, input.sync_id, input.rig_id, input.thresholds
        )
        return preflight.status(store)

    @app.post("/api/sessions/{sid}/start")
    async def start(sid: str, input: Start):
        async with session_lock:
            sessions()
            s, folder = resolve(sid)
            if s["capture_mode"] == "camera":
                raise Conflict("Use Record camera or Add video in this camera-only session.")
            addresses = {k: v for k, v in input.addresses.items() if v}
            profile = None
            if s["protocol"] in WEAR:
                profile = preflight.status(store)["active"]
                if not profile:
                    raise Conflict(
                        "Complete equipment calibration and synchronization before a participant recording."
                    )
                verified = profile["addresses"]
                if any(
                    k not in verified or a.casefold() != verified[k].casefold()
                    for k, a in addresses.items()
                ):
                    raise Conflict(
                        "The selected pod pair differs from the calibrated pair."
                    )
                addresses = verified
                if s["protocol"] in ("walk", "flexion"):
                    if not input.relative_only and (
                        not input.goniometer_same_zero_pose
                        or input.standing_goniometer_deg is None
                    ):
                        raise ValueError(
                            "Enter the signed goniometer angle for the same quiet pose or select relative-only capture."
                        )
                    if input.relative_only and (
                        input.goniometer_same_zero_pose
                        or input.standing_goniometer_deg is not None
                    ):
                        raise ValueError("Choose one standing reference mode.")
            store.reserve(sid)
            try:
                folder.mkdir(parents=True, exist_ok=True)
                if profile:
                    reports.write(folder / "preflight.json", profile)
                    ref = {
                        "standing_goniometer_deg": input.standing_goniometer_deg,
                        "goniometer_same_zero_pose": input.goniometer_same_zero_pose,
                        "relative_only": input.relative_only,
                    }
                    reports.write(folder / "zero_reference.json", ref)
                    s = dict(s, reference=ref)
                s = dict(s, camera_handshake=input.camera_handshake and s.get("capture_mode") == "combined")
                await hub.start(folder, s, addresses)
            except Exception:
                store.update(
                    sid, "failed" if (folder / "session.json").is_file() else "draft"
                )
                raise
        return hub.snapshot(sid)

    @app.post("/api/sessions/{sid}/camera-ready")
    async def camera_ready(sid: str):
        s, _ = resolve(sid)
        if s["capture_mode"] != "combined":
            raise Conflict("A camera handshake belongs to a combined recording.")
        return hub.camera_ready(sid)

    @app.post("/api/sessions/{sid}/stop")
    async def stop(sid: str):
        s, _ = resolve(sid)
        if reconcile(s)["state"] not in LIVE:
            raise Conflict("This session is not recording.")
        await hub.stop(sid)
        reconcile(resolve(sid)[0])
        return hub.snapshot(sid)

    @app.get("/api/sessions/{sid}/live")
    def live(sid: str):
        s = reconcile(resolve(sid)[0])
        snapshot = hub.snapshot(sid)
        if snapshot["state"] == "idle" and s["state"] != "draft":
            snapshot["state"] = s["state"]
        return snapshot

    def inputs(s, folder):
        previous = reports.read(folder / "walking_analysis_inputs.json") or {}
        config = dict(capture.template(), **previous)
        config.update(visit_id=s["visit_id"], visit_date=s["visit_date"])
        profile = reports.read(folder / "preflight.json") or {}
        ref = reports.read(folder / "zero_reference.json") or {}
        if profile:
            config.update(
                fsr_thresholds=profile["fsr_thresholds"],
                calibration=profile["calibration"],
                calibration_file=None,
            )
        if ref:
            config.update(
                standing_goniometer_deg=ref.get("standing_goniometer_deg"),
                goniometer_same_zero_pose=ref.get("goniometer_same_zero_pose", False),
            )
        if not config.get("zero_interval_aligned_s"):
            config["zero_interval_aligned_s"] = [0.25, 1.75]
        return config

    @app.get("/api/sessions/{sid}/inputs")
    def get_inputs(sid: str):
        s, folder = resolve(sid)
        return inputs(s, folder)

    @app.get("/api/sessions/{sid}/rig-form")
    def rig_form(sid: str):
        _, folder = resolve(sid)
        form = (
            reports.read(folder / "rig_analysis_inputs.json")
            or reports.read(folder / "rig_form.json")
            or {"zero_interval": None, "windows": []}
        )
        return dict(form, validation=reports.read(folder / "rig_validation.json"))

    @app.post("/api/sessions/{sid}/rig")
    async def rig(sid: str, input: Rig):
        s, folder = resolve(sid)
        if s["protocol"] != "rig" or reconcile(s)["state"] != "complete":
            raise Conflict("Finish the angle rig capture before checking the holds.")
        if sid in processing:
            raise Conflict("This session is being processed.")
        processing.add(sid)
        try:
            result = await run_in_threadpool(
                capture.analyze_rig,
                folder,
                input.calibration,
                input.zero_interval,
                input.windows,
            )
            store.update(
                sid,
                "complete",
                (reports.read(folder / "hardware_results.json") or {}).get(
                    "status", "review"
                ),
            )
            return result
        finally:
            processing.discard(sid)

    @app.post("/api/sessions/{sid}/analyze")
    async def analyze(sid: str, body: dict):
        s, folder = resolve(sid)
        if (
            reconcile(s)["state"] not in ("complete", "failed", "stopped")
            or s["protocol"] not in WEAR
        ):
            raise Conflict("Finish the participant recording first.")
        if s["capture_mode"] == "camera":
            raise Conflict("Camera-only measurements are calculated from the saved video.")
        if sid in processing:
            raise Conflict("This session is being processed.")
        processing.add(sid)
        try:
            if s["protocol"] == "walk":
                config = inputs(s, folder)
                for key in ("walking_interval_s", "zero_interval_aligned_s", "course"):
                    if key in body:
                        config[key] = body[key]
                profile = reports.read(folder / "preflight.json")
                if not profile:
                    raise Conflict(
                        "This session lacks its equipment calibration record."
                    )
                # Neither hand-entered axes nor a submitted threshold can replace this session's physical preflight.
                result = await run_in_threadpool(capture.analyze, folder, config)
                store.update(sid, resolve(sid)[0]["state"], result["status"])
            elif s["protocol"] == "flexion":
                if body.get("reference_deg") is not None:
                    value = body["reference_deg"]
                    if not reports.num(value) or not -90 <= value <= 180:
                        raise ValueError(
                            "Enter a finite signed goniometer reference from −90° to 180°."
                        )
                    reports.write(
                        folder / "operator_reference.json", {"reference_deg": value}
                    )
                cfg = inputs(s, folder)
                if cfg.get("calibration") and body.get("zero_interval_aligned_s"):
                    await run_in_threadpool(
                        capture.analyze_flexion,
                        folder,
                        cfg["calibration"],
                        body["zero_interval_aligned_s"],
                        cfg.get("standing_goniometer_deg"),
                    )
                    store.update(
                        sid,
                        resolve(sid)[0]["state"],
                        (reports.read(folder / "hardware_results.json") or {}).get(
                            "status", "review"
                        ),
                    )
            else:
                count = body.get("manual_count")
                if type(count) != int or not 0 <= count <= 150:
                    raise ValueError(
                        "Enter the independently observed number of complete rises in 30 seconds."
                    )
                reports.write(
                    folder / "operator_reference.json", {"manual_count": count}
                )
            return load_report(sid)
        finally:
            processing.discard(sid)

    def load_report(sid):
        s, folder = resolve(sid)
        return reports.report(
            store,
            reconcile(s),
            markers.marker_summary(folder, jobs) if s.get("consent_video") else {},
        )

    @app.get("/api/sessions/{sid}/report")
    def get_report(sid: str):
        return load_report(sid)

    @app.post("/api/sessions/{sid}/camera-course")
    def camera_course(sid: str, input: CameraCourse):
        s, folder = resolve(sid)
        if not s.get("consent_video") or s["protocol"] != "walk" or not s.get("participant_id"):
            raise HTTPException(403, "This needs a walking session with video consent.")
        reports.save_camera_course(folder, s, markers.marker_summary(folder, jobs), input.clip_id, input.crossings_s)
        return load_report(sid)

    @app.get("/api/sessions/{sid}/files/{name}")
    def file(sid: str, name: str):
        _, folder = resolve(sid)
        if name not in reports.FILES or not (folder / name).is_file():
            raise HTTPException(404, "Session file unavailable.")
        res = FileResponse(folder / name)
        if name.endswith(".svg"):
            res.headers["Content-Security-Policy"] = (
                "sandbox; default-src 'none'; style-src 'unsafe-inline'"
            )
        return res

    @app.get("/api/sessions/{sid}/export")
    def export(sid: str):
        s, folder = resolve(sid)
        state = reconcile(s)["state"]
        selected = markers.report_clip(folder) if s.get("consent_video") else None
        if state in LIVE or (state == "draft" and not (selected and (selected / "pose_report.json").is_file())):
            raise Conflict("Finish the wearable recording or camera analysis before exporting the session.")
        with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as temp:
            path = Path(temp.name)
        try:
            import json

            with ZipFile(path, "w", ZIP_DEFLATED, compresslevel=3) as zipfile:
                zipfile.writestr(
                    "operator_report.json",
                    json.dumps(load_report(sid), indent=2, allow_nan=False),
                )
                for name in reports.FILES:
                    if (folder / name).is_file():
                        zipfile.write(folder / name, name)
                if s.get("consent_video"):
                    for p in sorted(
                        (folder / "camera_markers").glob("*/*.json")
                    ) + sorted(
                        (folder / "camera_markers").glob("*/annotations/*.json")
                    ):
                        zipfile.write(p, str(p.relative_to(folder)))
        except BaseException:
            path.unlink(missing_ok=True)
            raise
        return FileResponse(
            path,
            filename=f"{sid}.zip",
            background=BackgroundTask(path.unlink, missing_ok=True),
        )

    @app.get("/api/compare")
    def compare(first: str, second: str):
        return reports.compare(
            store, reconcile(resolve(first)[0]), reconcile(resolve(second)[0])
        )

    @app.get("/api/visits")
    def visits(participant_id: str):
        if not store.participant(participant_id):
            raise HTTPException(404, "Choose an existing participant.")
        sessions(participant_id)
        return reports.visits(store, participant_id)

    @app.post("/api/sessions/{sid}/cloud")
    def cloud(sid: str):
        result = load_report(sid)
        try:
            return integrations.sync_summary(store, result)
        except ValueError:
            raise
        except Exception as exc:
            raise HTTPException(
                503,
                "Firestore could not save the summary. Check this laptop’s Google credentials and connection, then retry.",
            ) from exc

    @app.post("/api/sessions/{sid}/ai")
    def ai(sid: str, input: AIRequest):
        _, folder = resolve(sid)
        try:
            return integrations.ai_reading_guide(load_report(sid), folder, consent_ai=input.consent_ai, api_key=operator_ai_key)
        except ValueError:
            raise
        except Exception as exc:
            raise HTTPException(
                503,
                "OpenAI could not finish the interpretation. Check the laptop’s connection, API key and API billing. The local movement report is available.",
            ) from exc

    app.include_router(markers.create_router(resolve, jobs, camera_saved))

    @app.get("/{path:path}", include_in_schema=False)
    def frontend(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "Unknown API route.")
        ui = (ROOT / "frontend" / "dist").resolve()
        wanted = (ui / path).resolve()
        if not wanted.is_relative_to(ui):
            raise HTTPException(404)
        if not path or not wanted.is_file() and "." not in Path(path).name:
            wanted = ui / "index.html"
        if not wanted.is_file():
            raise HTTPException(
                404, "The interface is unavailable. See the installation guide."
            )
        return FileResponse(wanted)

    return app
