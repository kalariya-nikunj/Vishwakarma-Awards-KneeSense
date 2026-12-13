"""Import a completed physical T29 bench session into the local workspace, without altering the source."""

import argparse
import os
import re
import shutil
import tempfile
from datetime import date
from pathlib import Path

from . import reports
from .store import Conflict, Store


def import_bench(store, source):
    source = Path(source).resolve()
    meta = reports.read(source / "session.json") or {}
    hardware = reports.read(source / "hardware_results.json") or {}
    summary = reports.read(source / "bench_summary.json") or {}
    sid = meta.get("session_id", "")
    mode = hardware.get("mode")
    if (
        not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}", sid)
        or sid.upper().startswith("SIMULATED")
        or mode not in ("bench", "sync")
        or hardware.get("session_id") != sid
        or summary.get("session_id") != sid
        or hardware.get("provenance") != "RECORDED"
        or meta.get("task") != "sync_bench"
    ):
        raise ValueError(
            "Use a matching physical bench or clock recording from the hardware checker."
        )
    if store.session(sid):
        raise Conflict(f"{sid} is already in the local workspace.")
    for role in ("KS-THIGH", "KS-SHANK"):
        counts = summary.get("pods", {}).get(role, {})
        with (source / f"{role}_raw.csv").open("rb") as f:
            if sum(1 for _ in f) - 1 != counts.get("sample_count") or not counts.get(
                "sample_count"
            ):
                raise ValueError(
                    f"{role} rows differ from the supplied capture diagnostics."
                )
    target = store.sessions_dir / sid
    if target.exists():
        raise Conflict(f"The directory for {sid} already exists.")
    temp = Path(tempfile.mkdtemp(dir=store.sessions_dir, prefix=".import-"))
    moved = False
    try:
        for name in reports.FILES:
            if (source / name).is_file():
                shutil.copy2(source / name, temp / name)
        temp.rename(target)
        moved = True
        status = reports.read(target / "capture_status.json") or {}
        state = {"failed": "failed", "interrupted": "stopped"}.get(
            status.get("status"), "complete"
        )
        return store.add_session(
            {
                "participant_id": None,
                "leg": None,
                "protocol": mode,
                "visit_id": "Equipment",
                "visit_date": date.fromtimestamp(
                    (source / "session.json").stat().st_mtime
                ).isoformat(),
                "trial": meta.get("trial", 1),
                "duration_s": summary.get("requested_duration_s", 60),
            },
            explicit_id=sid,
            state=state,
            quality=hardware.get("status"),
        )
    except BaseException:
        shutil.rmtree(target if moved else temp, ignore_errors=True)
        raise


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path)
    a = p.parse_args()
    store = Store(
        os.environ.get("KNEESENSE_HOME")
        or Path.home() / ".local" / "share" / "kneesense-round3"
    )
    try:
        print("Imported", import_bench(store, a.directory)["id"])
    except (OSError, ValueError) as exc:
        p.exit(1, str(exc) + "\n")
