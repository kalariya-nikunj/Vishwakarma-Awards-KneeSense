"""Explicit exports from the local workspace. No raw streams or videos leave the laptop."""

import json
import os
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock

import google.auth
import httpx
from google.auth.exceptions import DefaultCredentialsError
from google.cloud import firestore

from . import interpretation
from .reports import read, write

# Duplicate clicks and concurrent requests for the same result share the saved interpretation.
_AI_LOCKS = [Lock() for _ in range(16)]

PROJECT = os.environ.get("KNEESENSE_FIREBASE_PROJECT", "kneesense-vishwa-round3")


def cloud_available():
    adc = (
        Path(os.environ.get("CLOUDSDK_CONFIG", Path.home() / ".config" / "gcloud"))
        / "application_default_credentials.json"
    )
    if not PROJECT or not (
        os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
        or adc.is_file()
        or os.environ.get("FIRESTORE_EMULATOR_HOST")
    ):
        return False
    try:
        google.auth.default()
        return True
    except DefaultCredentialsError:
        return False


def firestore_client():
    credentials, _ = google.auth.default(
        scopes=["https://www.googleapis.com/auth/datastore"]
    )
    if hasattr(credentials, "with_quota_project"):
        credentials = credentials.with_quota_project(PROJECT)
    return firestore.Client(project=PROJECT, credentials=credentials)


def sync_summary(store, result, client=None):
    session = result["session"]
    if not session.get("consent_cloud") or not session.get("participant_id"):
        raise ValueError("Cloud export needs the participant’s recorded cloud consent.")
    if session["state"] != "complete" or result["provenance"] != "RECORDED":
        raise ValueError("Cloud export requires a completed recorded session.")
    client = client or firestore_client()
    person = (
        client.collection("workstations")
        .document(store.installation)
        .collection("participants")
        .document(session["participant_id"])
    )
    ref = person.collection("sessions").document(session["id"])
    batch = client.batch()
    batch.set(
        person,
        {
            "schema_version": 1,
            "participant_id": session["participant_id"],
            "cloud_consent": True,
        },
    )
    batch.set(
        ref,
        {
            "schema_version": 1,
            "session_id": session["id"],
            "participant_id": session["participant_id"],
            "protocol": session["protocol"],
            "leg": session["leg"],
            "visit_id": session["visit_id"],
            "visit_date": session["visit_date"],
            "decision": result["decision"],
            "provenance": result["provenance"],
            "quality": [
                {"check": c["name"], "status": c["status"]} for c in result["checks"]
            ],
            "measurements": [
                {
                    k: m.get(k)
                    for k in ("key", "value", "unit", "source", "n_strides", "flags")
                }
                for m in result["measures"]
            ]
            + [
                {
                    "key": m["key"],
                    "value": m["value"],
                    "unit": m["unit"],
                    "source": m["source"],
                    "n_observations": m["n_observations"],
                    "n_strides": 0,
                    "flags": [
                        (
                            "automatic_2d_estimate"
                            if m["source"] == "camera_pose"
                            else "reviewed_2d_observation"
                        )
                    ],
                }
                for group in ("measures", "reviewed")
                for m in result.get("camera", {}).get(group, [])
            ],
        },
    )
    batch.commit(timeout=12)
    return {
        "message": "The coded measurement summary is saved in Firestore.",
        "path": ref.path,
        "project": PROJECT,
    }


def ai_reading_guide(result, folder, *, consent_ai, api_key=None):
    if consent_ai is not True:
        raise ValueError(
            "Confirm permission to send this session’s coded measurements to OpenAI."
        )
    with _AI_LOCKS[hash(Path(folder)) % len(_AI_LOCKS)]:
        return _interpret_measured_session(result, folder, api_key)


def _interpret_measured_session(result, folder, api_key):
    if result["provenance"] != "RECORDED" or not result["session"].get(
        "participant_id"
    ):
        raise ValueError("AI interpretation requires a recorded participant session.")
    facts = interpretation.evidence(result)
    if not facts["measurements"]:
        raise ValueError(
            "Complete at least one usable measurement before requesting AI interpretation."
        )
    target = Path(folder) / "ai_interpretation.json"
    cached = interpretation.saved_interpretation(result, read(target))
    if cached:
        return cached
    key = api_key or os.environ.get("OPENAI_API_KEY")
    if not key:
        raise ValueError(
            "Run ./run.sh --ask-ai-key on the laptop and refresh Reports to enable AI interpretation."
        )
    model = os.environ.get("KNEESENSE_OPENAI_MODEL", "gpt-4.1-mini")
    response = httpx.post(
        "https://api.openai.com/v1/responses",
        timeout=40,
        headers={"Authorization": "Bearer " + key},
        json={
            "model": model,
            "store": False,
            "max_output_tokens": 1000,
            "instructions": (
                "Analyze the measured movement in one session. Return one to six evidence-linked observations "
                "using the provided operations and exact measurement keys. Include each available primary source "
                "(camera_pose or reviewed_camera and, when present, shank_insole or paired_imus_insole). Prefer the most informative "
                "relationships given the values, sample counts and quality. For paired_difference use a supplied "
                "mae_deg measurement. Across modalities only these paired values compare the same time points. "
                "For describe and paired_difference set second=null and relation=single. For other operations "
                "give the direction of the first value relative to the second, rounding both to two decimals. "
                "The observed knee arc is a clip-level 2D spread. Avoid claims about disease, age, normality, "
                "causation, population norms or diagnosis. "
            ),
            "input": json.dumps(
                {**facts, "operation_definitions": interpretation.OPERATIONS},
                allow_nan=False,
            ),
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": "movement_observations",
                    "strict": True,
                    "schema": interpretation.selection_schema(facts["measurements"]),
                }
            },
        },
    )
    response.raise_for_status()
    body = response.json()
    if body.get("status") != "completed":
        raise ValueError(
            "OpenAI did not finish an interpretation. The measured report is available."
        )
    parts = [
        part for item in body.get("output", []) for part in item.get("content", [])
    ]
    if any(part.get("type") == "refusal" for part in parts):
        raise ValueError(
            "OpenAI declined the interpretation. The measured report is available."
        )
    text = "".join(
        part.get("text", "") for part in parts if part.get("type") == "output_text"
    )
    try:
        selection = json.loads(text)
    except (ValueError, TypeError):
        raise ValueError(
            "OpenAI returned an unreadable interpretation. The measured report is available."
        )
    sentences = interpretation.render(result, facts, selection)
    saved = {
        "fingerprint": interpretation.fingerprint(result, facts),
        "selection": selection,
        "model": model,
        "generated_at": datetime.now(UTC).isoformat(),
        "consent_ai": True,
    }
    write(target, saved)
    return {
        "sentences": sentences,
        "model": model,
        "generated_at": saved["generated_at"],
        "provider": "OpenAI",
    }
