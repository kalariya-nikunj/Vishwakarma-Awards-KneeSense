"""A saved equipment profile ties measured press baselines and clock agreement to two real pod identities."""

import math
from uuid import uuid4

from .reports import num, read, write
from .store import now

ROLES = ("KS-THIGH", "KS-SHANK")
SITES = ("heel", "mt1", "mt5", "toe")


def status(store):
    active = read(store.home / "active_preflight.json")
    return {
        "ready": bool(active),
        "active": active,
        "steps": [
            {"id": "bench", "label": "Pod response and insole calibration"},
            {"id": "sync", "label": "Two-pod clock agreement"},
            {"id": "rig", "label": "Signed knee-angle calibration"},
        ],
    }


def evidence(store, sid, protocol):
    session = store.session(sid) if isinstance(sid, str) else None
    if not session or session["protocol"] != protocol or session["state"] != "complete":
        raise ValueError(f"Select a finished {protocol} recording.")
    folder = store.sessions_dir / sid
    result = read(folder / "hardware_results.json") or {}
    if result.get("provenance") != "RECORDED" or result.get("status") != "pass":
        raise ValueError(
            f"The {protocol} recording needs a recorded PASS before it can calibrate this kit."
        )
    roles = (read(folder / "devices.json") or {}).get("roles", {})
    addresses = {role: (roles.get(role) or {}).get("address") for role in ROLES}
    if (
        not all(isinstance(a, str) and a.strip() for a in addresses.values())
        or len({a.casefold() for a in addresses.values()}) != 2
    ):
        raise ValueError(
            "Repeat this test in the final application to record both board identities."
        )
    return result, addresses, folder


def same_pair(first, second):
    return all(first[r].casefold() == second[r].casefold() for r in ROLES)


def save_profile(store, bench_id, sync_id, rig_id=None, overrides=None):
    bench, addresses, _ = evidence(store, bench_id, "bench")
    _, sync_addresses, sync_folder = evidence(store, sync_id, "sync")
    if not same_pair(addresses, sync_addresses):
        raise ValueError(
            "The bench and synchronization runs must use the same two physical pods."
        )
    baselines, thresholds = {}, {}
    for site in SITES:
        hit = next(
            (
                c
                for c in bench.get("checks", [])
                if c["name"] == f"{site} press and release" and c["status"] == "pass"
            ),
            {},
        )
        base, held, noise = (
            hit.get("baseline_counts"),
            hit.get("held_counts"),
            hit.get("noise_span_counts"),
        )
        if not all(map(num, (base, held, noise))) or not 0 <= base < held < 4095:
            raise ValueError(f"Repeat the individual press for {site}.")
        span = held - base
        # Hysteresis estimates from this actual board and resistor; retain inputs for video validation.
        entry = {
            "off": math.ceil(base + max(2 * noise, 0.10 * span)),
            "on": math.ceil(base + max(4 * noise, 0.20 * span)),
        }
        if overrides:
            entry = overrides.get(site, {})
        low, high = entry.get("off"), entry.get("on")
        if not (num(low) and num(high) and base <= low < high <= held):
            raise ValueError(
                f"{site}: thresholds must lie between the measured unloaded and held levels, with off below on."
            )
        baselines[site] = {
            "baseline_counts": base,
            "held_counts": held,
            "noise_span_counts": noise,
        }
        thresholds[site] = {"off": low, "on": high}
    angles = None
    if rig_id:
        _, rig_addresses, rig_folder = evidence(store, rig_id, "rig")
        if not same_pair(addresses, rig_addresses):
            raise ValueError("The angle rig must use the same two physical pods.")
        rig = read(rig_folder / "rig_validation.json") or {}
        if rig.get("status") != "pass" or rig.get("source") != "RECORDED":
            raise ValueError(
                "The angle rig needs a complete, passing independent goniometer comparison."
            )
        angles = read(rig_folder / "rig_calibration.json") or read(
            rig_folder / "calibration.json"
        )
        if not angles or not all(role in angles for role in ("thigh", "shank")):
            raise ValueError("The measured rig calibration file is unavailable.")
    sync = (read(sync_folder / "quality.json") or {}).get("sync", {})
    profile = {
        "id": uuid4().hex[:16],
        "created_at": now(),
        "bench_id": bench_id,
        "sync_id": sync_id,
        "rig_id": rig_id,
        "addresses": addresses,
        "baselines": baselines,
        "fsr_thresholds": thresholds,
        "calibration": angles,
        "scope": "angles_and_timing" if angles else "timing",
        "max_residual_ms": sync.get("max_residual_ms"),
        "middle_lag_ms": sync.get("bench", {}).get("shank_lag_ms"),
    }
    write(store.home / "active_preflight.json", profile)
    return profile
