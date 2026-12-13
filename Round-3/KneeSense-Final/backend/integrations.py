"""Explicit exports from the local workspace. No raw streams or videos leave the laptop."""

import json
import os
from pathlib import Path

import google.auth
import httpx
from google.auth.exceptions import DefaultCredentialsError
from google.cloud import firestore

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
            ],
        },
    )
    batch.commit(timeout=12)
    return {
        "message": "The coded measurement summary is saved in Firestore.",
        "path": ref.path,
        "project": PROJECT,
    }


def ai_reading_guide(result):
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        raise ValueError(
            "Set OPENAI_API_KEY on the laptop to enable the reading guide."
        )
    facts = result["patient_summary"]
    if not facts or not any(m["value"] is not None for m in result["measures"]):
        raise ValueError("Complete a measurement before requesting a reading guide.")
    # The API ranks local sentence IDs by relevance. The actual wording and all numbers stay local.
    topics = [
        {"key": m["key"], "available": m["value"] is not None}
        for m in result["measures"]
        if m["core"]
    ]
    response = httpx.post(
        "https://api.openai.com/v1/responses",
        timeout=25,
        headers={"Authorization": "Bearer " + key},
        json={
            "model": os.environ.get("KNEESENSE_OPENAI_MODEL", "gpt-4.1-mini"),
            "store": False,
            "max_output_tokens": 180,
            "instructions": "Choose an ordered list of the available measurement keys for a concise patient reading guide. Prioritize the easiest movement measure to understand. Use only supplied keys.",
            "input": json.dumps(topics),
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": "topic_order",
                    "strict": True,
                    "schema": {
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["keys"],
                        "properties": {
                            "keys": {"type": "array", "items": {"type": "string"}}
                        },
                    },
                }
            },
        },
    )
    response.raise_for_status()
    blocks = [
        c["text"]
        for item in response.json().get("output", [])
        for c in item.get("content", [])
        if c.get("type") == "output_text"
    ]
    if not blocks:
        raise ValueError("The reading guide service returned no selection.")
    choices = json.loads("".join(blocks)).get("keys", [])
    lookup = {
        m["key"]: f"{m['label']} was {m['value']:.2f} {m['unit']}. {m['meaning']}"
        for m in result["measures"]
        if m["core"] and m["value"] is not None
    }
    ordered = [
        lookup[x]
        for x in dict.fromkeys(x for x in choices if isinstance(x, str))
        if x in lookup
    ]
    if not ordered:
        raise ValueError("No available measurement matched the reading guide.")
    return {"message": " ".join(ordered), "sentences": ordered}
