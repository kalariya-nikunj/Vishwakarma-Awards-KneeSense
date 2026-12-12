#!/usr/bin/env python3
"""Test the KneeSense pods over Bluetooth LE.

Scans for the pods, connects, subscribes to the data characteristic, and checks
that well-formed packet-layout-v1 notifications stream at a sane rate. Prints a
HEALTHY / PROBLEM verdict per pod. Self-contained: it re-implements the packet
header/record layout, so it needs no other project files.

Usage:
    python3 ble_test.py                       # both pods, listen 5 s each
    python3 ble_test.py --device KS-SHANK     # one pod
    python3 ble_test.py --seconds 8 --scan 12
    python3 ble_test.py --selftest            # offline decode check, no radio

Exit code 0 = every requested pod HEALTHY, 1 = a problem, 2 = setup/not found.

Needs bleak:  pip install bleak   (for --selftest, bleak is not required)
"""
from __future__ import annotations

import argparse
import struct
import sys

# --- packet layout v1 (must match firmware/kneesense_pod) --------------------
SERVICE_UUID = "831692ae-13d6-4d1d-b4a0-5f63f3dc99c1"
DATA_UUID = "9c0c8873-4ac1-447e-930a-798d99c4b733"
HEADER = struct.Struct("<BBBBI")
RECORDS = {"KS-THIGH": struct.Struct("<I6h"), "KS-SHANK": struct.Struct("<I6h4H")}
DEVICE_IDS = {"KS-THIGH": 1, "KS-SHANK": 2}
PACKET_VERSION = 1
FLAG_HAS_FSR, FLAG_LATE, FLAG_IMU_ERROR, FLAG_OVERFLOW = 0x01, 0x02, 0x04, 0x08
FLAG_NAMES = {FLAG_LATE: "LATE", FLAG_IMU_ERROR: "IMU_ERROR", FLAG_OVERFLOW: "OVERFLOW"}
ACCEL_G_PER_LSB = 0.000244


def parse_packet(name: str, payload: bytes) -> dict:
    """Validate one notification and return {seq0, count, flags, samples}.

    samples: list of (seq, t_dev_us, (ax,ay,az,gx,gy,gz)). Raises ValueError on a
    malformed packet so the caller can count bad packets.
    """
    rec = RECORDS[name]
    if len(payload) < HEADER.size:
        raise ValueError("shorter than header")
    version, dev_id, count, flags, seq0 = HEADER.unpack_from(payload, 0)
    if version != PACKET_VERSION:
        raise ValueError(f"version {version}")
    if dev_id != DEVICE_IDS[name]:
        raise ValueError(f"device_id {dev_id} != {DEVICE_IDS[name]}")
    if not 1 <= count <= 8:
        raise ValueError(f"count {count}")
    if len(payload) != HEADER.size + count * rec.size:
        raise ValueError(f"length {len(payload)} for count {count}")
    has_fsr = name == "KS-SHANK"
    if bool(flags & FLAG_HAS_FSR) != has_fsr or flags & 0xF0:
        raise ValueError(f"flags 0x{flags:02x}")
    samples = []
    for i in range(count):
        f = rec.unpack_from(payload, HEADER.size + i * rec.size)
        samples.append((seq0 + i, f[0], f[1:7]))
    return {"seq0": seq0, "count": count, "flags": flags, "samples": samples}


class PodStats:
    def __init__(self, name: str):
        self.name = name
        self.packets = self.bad = 0
        self.samples: list[tuple[int, int, tuple]] = []
        self.flags = 0

    def feed(self, payload: bytes) -> None:
        try:
            pkt = parse_packet(self.name, payload)
        except ValueError:
            self.bad += 1
            return
        self.packets += 1
        self.flags |= pkt["flags"]
        self.samples.extend(pkt["samples"])

    def report(self, seconds: float) -> bool:
        print(f"\n{self.name}:")
        if not self.samples:
            print(f"  [FAIL] no valid packets ({self.bad} malformed)")
            print(f"  {self.name}: PROBLEM")
            return False
        seqs = [s[0] for s in self.samples]
        ts = [s[1] for s in self.samples]
        gaps = sum(b - a - 1 for a, b in zip(seqs, seqs[1:]) if b > a + 1)
        span_s = (ts[-1] - ts[0]) / 1e6 if ts[-1] > ts[0] else 0.0
        rate = (len(ts) - 1) / span_s if span_s > 0 else 0.0
        ax, ay, az = self.samples[-1][2][:3]
        gmag = (ax * ax + ay * ay + az * az) ** 0.5 * ACCEL_G_PER_LSB
        flags_seen = [n for b, n in FLAG_NAMES.items() if self.flags & b] or ["none"]
        checks = [
            ("valid packets received", self.packets > 0),
            ("no malformed packets", self.bad == 0),
            ("no dropped samples (seq gaps)", gaps == 0),
            ("sample rate 60-140 Hz", 60 < rate < 140),
            ("accel ~1 g at rest", 0.5 < gmag < 1.5),
        ]
        for label, ok in checks:
            print(f"  [{'PASS' if ok else 'FAIL'}] {label}")
        print(f"  packets={self.packets} bad={self.bad} samples={len(self.samples)} "
              f"rate~{rate:.0f} Hz seq_gaps={gaps} accel={gmag:.2f} g flags={','.join(flags_seen)}")
        healthy = all(ok for _, ok in checks)
        print(f"  {self.name}: {'HEALTHY' if healthy else 'PROBLEM'}")
        return healthy


async def run_ble(names: list[str], scan_s: float, listen_s: float) -> int:
    import asyncio
    from bleak import BleakClient, BleakScanner

    print(f"ble_test: scanning {scan_s:.0f}s for {', '.join(names)} ...")
    found = await BleakScanner.discover(timeout=scan_s, return_adv=True)
    by_name = {}
    for dev, adv in found.values():
        if adv.local_name in names:
            by_name[adv.local_name] = dev
    missing = [n for n in names if n not in by_name]
    if missing:
        print(f"ble_test: not found while scanning: {', '.join(missing)}", file=sys.stderr)
    if not by_name:
        print("ble_test: no pods found (powered? advertising? adapter on?)", file=sys.stderr)
        return 2

    ok = True
    for name in names:
        dev = by_name.get(name)
        if dev is None:
            ok = False
            continue
        stats = PodStats(name)
        print(f"ble_test: connecting {name} ({dev.address}) ...")
        try:
            async with BleakClient(dev) as client:
                mtu = getattr(client, "mtu_size", None)
                if mtu:
                    print(f"  MTU {mtu}")
                await client.start_notify(DATA_UUID, lambda _c, data: stats.feed(bytes(data)))
                await asyncio.sleep(listen_s)
                await client.stop_notify(DATA_UUID)
        except Exception as exc:  # noqa: BLE001
            print(f"  [FAIL] BLE error: {exc}", file=sys.stderr)
            ok = False
            continue
        ok &= stats.report(listen_s)
    print(f"\nble_test: {'ALL HEALTHY' if ok else 'PROBLEM(S) FOUND'}")
    return 0 if ok else 1


def selftest() -> int:
    """Offline check of parse_packet against a hand-built packet (no radio)."""
    # Build a 3-sample KS-SHANK packet the way the firmware would.
    rec = RECORDS["KS-SHANK"]
    seq0, t0 = 1000, 500000
    body = b""
    for i in range(3):
        body += rec.pack(t0 + i * 10000, 10, -10, 1000, 1, -1, 0, 100, 200, 300, 400)
    payload = HEADER.pack(PACKET_VERSION, 2, 3, FLAG_HAS_FSR | FLAG_LATE, seq0) + body
    pkt = parse_packet("KS-SHANK", payload)
    assert pkt["count"] == 3 and pkt["seq0"] == seq0
    assert [s[0] for s in pkt["samples"]] == [1000, 1001, 1002]
    assert pkt["flags"] & FLAG_LATE
    # rejects a thigh payload on the shank, bad version, bad length
    for bad, why in [
        (HEADER.pack(2, 2, 1, FLAG_HAS_FSR, 0) + rec.pack(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0), "version"),
        (payload[:-1], "length"),
        (HEADER.pack(1, 1, 3, FLAG_HAS_FSR, seq0) + body, "device_id/flags"),
    ]:
        try:
            parse_packet("KS-SHANK", bad)
        except ValueError:
            pass
        else:
            raise AssertionError(f"expected rejection: {why}")
    # stats path
    st = PodStats("KS-SHANK")
    st.feed(payload)
    assert st.packets == 1 and st.bad == 0 and len(st.samples) == 3
    print("ble_test self-test passed")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Test KneeSense pods over BLE.")
    ap.add_argument("--device", action="append", choices=list(DEVICE_IDS),
                    help="pod name (repeatable); default both")
    ap.add_argument("--scan", type=float, default=10.0, help="scan seconds")
    ap.add_argument("--seconds", type=float, default=5.0, help="listen seconds per pod")
    ap.add_argument("--selftest", action="store_true", help="offline decode check")
    args = ap.parse_args()
    if args.selftest:
        return selftest()
    names = args.device or ["KS-THIGH", "KS-SHANK"]
    try:
        import asyncio
        return asyncio.run(run_ble(names, args.scan, args.seconds))
    except ModuleNotFoundError:
        print("ble_test: bleak not installed -> pip install bleak", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
