"""
KneeSense Local BLE Hardware Acquisition Bridge (Windows / Linux / macOS)
Application ID: VK26-IITI-HT-0186

Connects concurrently to up to 4 Seeed XIAO nRF52840 Sense IMU nodes over BLE using Bleak,
validates incoming packets (device_t_ms, ax, ay, az, gx, gy, gz), saves crash-safe raw CSV
backups locally, and forwards batches to the local KneeSense server (/api/hardware/ingest).

Usage:
  python kneesense_ble_bridge.py --server http://localhost:3000
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
import os
import struct
import time
from dataclasses import dataclass
from datetime import datetime
from typing import Dict, List, Optional

try:
    from bleak import BleakClient, BleakScanner
except ImportError:
    BleakClient = None
    BleakScanner = None

import urllib.request


# DATA_UUID in Firmware_thigh_shank.ino
DEFAULT_IMU_CHAR_UUID = "8f2a0002-6d6f-4b6c-a12a-9b9f3c6e0001"

DEFAULT_NAME_TO_SLOT: Dict[str, str] = {
    "KS_L_THIGH": "IMU_1",
    "KS_L_SHANK": "IMU_2",
    "KS_R_THIGH": "IMU_3",
    "KS_R_SHANK": "IMU_4",
    # Legacy 2-node prototype names
    "KS_THIGH": "IMU_3",
    "KS_SHANK": "IMU_4",
}


@dataclass
class ImuPacket:
    host_time_s: float
    device_id: str
    slot_id: str
    device_t_ms: int
    seq: int
    ax: float
    ay: float
    az: float
    gx: float
    gy: float
    gz: float

    def to_api_dict(self) -> Dict[str, object]:
        return {
            "hostTimeS": round(self.host_time_s, 6),
            "deviceId": self.device_id,
            "slotId": self.slot_id,
            "deviceTimeMs": self.device_t_ms,
            "seq": self.seq,
            "ax": self.ax,
            "ay": self.ay,
            "az": self.az,
            "gx": self.gx,
            "gy": self.gy,
            "gz": self.gz,
            "accelUnit": "m/s2",
            "gyroUnit": "deg/s",
        }


def parse_ble_notification(
    payload: bytes, device_id: str, slot_id: str, seq: int, start_monotonic: float
) -> Optional[ImuPacket]:
    """
    Supports the published 16-byte <I6h firmware packet and these alternative formats:
      1) Binary packed struct: <I6f (uint32 device_t_ms + 6 float32: ax, ay, az, gx, gy, gz) = 28 bytes
      2) UTF-8 CSV line: "device_t_ms,ax,ay,az,gx,gy,gz"
    """
    host_t = time.monotonic() - start_monotonic
    try:
        text = payload.decode("utf-8").strip()
        parts = [p.strip() for p in text.split(",")]
        if len(parts) >= 7:
            t_ms = int(float(parts[0]))
            ax, ay, az, gx, gy, gz = (float(parts[i]) for i in range(1, 7))
            return ImuPacket(host_t, device_id, slot_id, t_ms, seq, ax, ay, az, gx, gy, gz)
    except (UnicodeDecodeError, ValueError, OverflowError):
        pass
    if len(payload) == 16:
        t_ms, *axes = struct.unpack("<I6h", payload)
        return ImuPacket(host_t, device_id, slot_id, t_ms, seq, *(axis / 100.0 for axis in axes))
    if len(payload) == 28:
        t_ms, *axes = struct.unpack("<I6f", payload)
        return ImuPacket(host_t, device_id, slot_id, t_ms, seq, *axes)
    return None


def post_batch(server_url: str, packets: List[ImuPacket]) -> None:
    if not packets:
        return
    body = json.dumps({"imuPackets": [p.to_api_dict() for p in packets]}).encode("utf-8")
    req = urllib.request.Request(
        f"{server_url.rstrip('/')}/api/hardware/ingest",
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=2.0) as resp:
        resp.read()


async def run_bridge(server_url: str, char_uuid: str, out_dir: str) -> None:
    if BleakScanner is None or BleakClient is None:
        raise RuntimeError("Bleak is not installed. Run: pip install -r requirements.txt")

    os.makedirs(out_dir, exist_ok=True)
    csv_path = os.path.join(
        out_dir, f"kneesense_ble_{datetime.now().strftime('%Y%m%d_%H%M%S')}.csv"
    )
    print(f"[KneeSense Bridge] Scanning for XIAO nRF52840 IMU nodes...")
    devices = await BleakScanner.discover(timeout=5.0)
    matched = [d for d in devices if (d.name or "").strip().upper() in DEFAULT_NAME_TO_SLOT]

    if not matched:
        print("[KneeSense Bridge] No KneeSense BLE devices found. Expected names:", list(DEFAULT_NAME_TO_SLOT.keys()))
        return

    print(f"[KneeSense Bridge] Found {len(matched)} node(s): {[d.name for d in matched]}")
    start_t = time.monotonic()
    queue: List[ImuPacket] = []
    seq_counters: Dict[str, int] = {}

    csv_file = open(csv_path, "w", newline="", encoding="utf-8")
    writer = csv.writer(csv_file)
    writer.writerow(
        ["host_time_s", "device", "device_t_ms", "ax_ms2", "ay_ms2", "az_ms2", "gx_dps", "gy_dps", "gz_dps", "accel_mag_ms2"]
    )

    clients: List[BleakClient] = []
    try:
        for dev in matched:
            dev_name = (dev.name or "UNKNOWN").strip().upper()
            slot_id = DEFAULT_NAME_TO_SLOT[dev_name]
            seq_counters[dev_name] = 0
            client = BleakClient(dev.address)
            await client.connect()
            clients.append(client)

            def make_handler(name: str, slot: str):
                def _on_notify(_sender: int, data: bytearray) -> None:
                    seq_counters[name] += 1
                    pkt = parse_ble_notification(bytes(data), name, slot, seq_counters[name], start_t)
                    if pkt is None:
                        return
                    queue.append(pkt)
                    mag = (pkt.ax**2 + pkt.ay**2 + pkt.az**2) ** 0.5
                    writer.writerow([
                        f"{pkt.host_time_s:.6f}", pkt.device_id, pkt.device_t_ms,
                        f"{pkt.ax:.4f}", f"{pkt.ay:.4f}", f"{pkt.az:.4f}",
                        f"{pkt.gx:.4f}", f"{pkt.gy:.4f}", f"{pkt.gz:.4f}", f"{mag:.4f}"
                    ])
                return _on_notify

            await client.start_notify(char_uuid, make_handler(dev_name, slot_id))
            print(f"[KneeSense Bridge] Subscribed to {dev_name} ({slot_id}) at {dev.address}")

        print(f"[KneeSense Bridge] Streaming to {server_url} | Backup CSV: {csv_path}")
        while True:
            await asyncio.sleep(0.1)
            if queue:
                batch = queue[:]
                queue.clear()
                csv_file.flush()
                try:
                    await asyncio.to_thread(post_batch, server_url, batch)
                except Exception as exc:
                    print(f"[KneeSense Bridge] HTTP forward warning (CSV backup intact): {exc}")
    finally:
        for c in clients:
            try:
                await c.disconnect()
            except Exception:
                pass
        csv_file.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="KneeSense Multi-IMU BLE Acquisition Bridge")
    parser.add_argument("--server", default="http://localhost:3000", help="Local KneeSense server URL")
    parser.add_argument("--char-uuid", default=DEFAULT_IMU_CHAR_UUID, help="BLE IMU notification characteristic UUID")
    parser.add_argument("--out-dir", default="data/raw_ble", help="Directory for crash-safe CSV backups")
    args = parser.parse_args()
    asyncio.run(run_bridge(args.server, args.char_uuid, args.out_dir))
