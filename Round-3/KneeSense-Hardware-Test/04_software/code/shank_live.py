"""Live terminal view of the KS-SHANK pod: six motion channels and four insole (FSR) sites.

The table refreshes once per second. Each row shows the newest sample plus the
minimum, maximum and mean of every sample received in that second.

Run with the project or kit virtual environment active:
    python 04_software/code/shank_live.py
    python 04_software/code/shank_live.py --address AA:BB:CC:DD:EE:FF

Stop with Ctrl+C. Nothing is saved; use hardware_check.py for recordings.
Close the dashboard, phone app or any other program connected to the shank first.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import time
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "01_hardware" / "firmware"))
import kneesense_ble_adapter as adapter  # noqa: E402

POD = "KS-SHANK"
# Nominal LSM6DS3 sensitivities for the v1.2 firmware's ±8 g and ±2000 °/s ranges.
ACCEL_COUNTS_PER_G = 1 / 0.000244
GYRO_COUNTS_PER_DPS = 1 / 0.070
MOTION_ROWS = [
    ("ax", "Accel X", ACCEL_COUNTS_PER_G, "g"),
    ("ay", "Accel Y", ACCEL_COUNTS_PER_G, "g"),
    ("az", "Accel Z", ACCEL_COUNTS_PER_G, "g"),
    ("gx", "Gyro X", GYRO_COUNTS_PER_DPS, "°/s"),
    ("gy", "Gyro Y", GYRO_COUNTS_PER_DPS, "°/s"),
    ("gz", "Gyro Z", GYRO_COUNTS_PER_DPS, "°/s"),
]
FSR_ROWS = [
    ("fsr_heel", "Heel", "A0"),
    ("fsr_mt1", "Ball, big toe side", "A1"),
    ("fsr_mt5", "Ball, little toe side", "A2"),
    ("fsr_toe", "Big toe", "A3"),
]
ADC_MAX = 4095
BAR_WIDTH = 24


class Window:
    """Samples received since the last screen refresh, plus running totals."""

    def __init__(self):
        self.samples: list[dict] = []
        self.bad_packets = 0
        self.lost_total = 0
        self.received_total = 0
        self.last_seq: int | None = None
        self.latest: dict | None = None

    def add_packet(self, payload: bytes):
        try:
            samples = adapter.decode(POD, payload)
        except ValueError:
            self.bad_packets += 1
            return
        for sample in samples:
            if self.last_seq is not None and sample["seq"] > self.last_seq + 1:
                self.lost_total += sample["seq"] - self.last_seq - 1
            self.last_seq = sample["seq"]
            self.samples.append(sample)
            self.received_total += 1
            self.latest = sample

    def take(self) -> list[dict]:
        taken, self.samples = self.samples, []
        return taken


def stats(samples, key):
    values = [s[key] for s in samples]
    return min(values), max(values), sum(values) / len(values)


def bar(value):
    filled = round(BAR_WIDTH * value / ADC_MAX)
    return "█" * filled + "·" * (BAR_WIDTH - filled)


def render(window: Window, samples: list[dict], address: str, started: float, interactive: bool) -> str:
    elapsed = int(time.monotonic() - started)
    flags = adapter.FLAG_COUNTS.get(POD, {})
    flag_text = ", ".join(f"{name} {count}" for name, count in flags.items() if count) or "none"
    lines = [
        f"KneeSense {POD} live  ·  {address}  ·  {datetime.now():%H:%M:%S}  ·  running {elapsed // 60:02d}:{elapsed % 60:02d}",
        f"Last second: {len(samples)} samples ({len(samples)} Hz, target 100)  ·  "
        f"lost total {window.lost_total}  ·  bad packets {window.bad_packets}  ·  firmware flags {flag_text}",
        "",
    ]
    if not samples:
        lines.append("No samples in the last second. Check that the pod is powered and still connected.")
        latest = window.latest
        if latest is None:
            return "\n".join(lines)
        samples = [latest]
        lines.append("Showing the last sample received.")
        lines.append("")

    now = samples[-1]
    lines.append(f"{'MOTION (raw counts)':<27}{'now':>8}{'min':>8}{'max':>8}{'mean':>9}   now in units")
    for key, label, scale, unit in MOTION_ROWS:
        low, high, mean = stats(samples, key)
        lines.append(f"  {key}  {label:<21}{now[key]:>8}{low:>8}{high:>8}{mean:>9.1f}   {now[key] / scale:+8.2f} {unit}")

    lines.append("")
    lines.append(f"{f'INSOLE FSR (0-{ADC_MAX})':<27}{'now':>8}{'min':>8}{'max':>8}{'mean':>9}   % of ADC range")
    for key, label, pin in FSR_ROWS:
        low, high, mean = stats(samples, key)
        pct = 100 * now[key] / ADC_MAX
        lines.append(f"  {pin}  {label:<21}{now[key]:>8}{low:>8}{high:>8}{mean:>9.1f}   {bar(now[key])} {pct:3.0f}%")

    lines.append("")
    lines.append(f"seq {now['seq']}  ·  device clock {now['t_dev_us'] / 1e6:.3f} s  ·  "
                 f"{window.received_total} samples since connect  ·  Ctrl+C to stop")
    if interactive:
        return "\033[H\033[2J" + "\n".join(lines)
    return "\n".join(lines) + "\n" + "-" * 80


async def find_shank(bleak, address):
    print(f"Scanning for {POD}{' at ' + address if address else ''}...", flush=True)
    found = await bleak.BleakScanner.discover(timeout=10, return_adv=True)
    if address:
        match = [dev for addr, (dev, _) in found.items() if addr.casefold() == address.casefold()]
    else:
        match = [dev for dev, adv in found.values() if adv.local_name == POD]
    if len(match) > 1:
        addresses = ", ".join(dev.address for dev in match)
        raise RuntimeError(f"Several devices advertise {POD}: {addresses}. Pick one with --address.")
    return match[0] if match else None


async def run(address, once):
    import bleak

    started = time.monotonic()
    interactive = sys.stdout.isatty() and not once
    while True:
        device = await find_shank(bleak, address)
        if device is None:
            if once:
                print(f"{POD} not found. Check power and close any other connected reader.", flush=True)
                return 1
            print(f"{POD} not found. Check its power, close other apps connected to it. Retrying in 3 s.", flush=True)
            await asyncio.sleep(3)
            continue
        window = Window()
        adapter.reset()
        disconnected = asyncio.Event()
        print(f"Connecting to {device.address}...", flush=True)
        try:
            async with bleak.BleakClient(device, disconnected_callback=lambda _c: disconnected.set()) as client:
                await client.start_notify(adapter.DATA_UUID, lambda _ch, data: window.add_packet(bytes(data)))
                deadline = time.monotonic() + 5
                while not disconnected.is_set():
                    try:
                        await asyncio.wait_for(disconnected.wait(), timeout=1)
                    except asyncio.TimeoutError:
                        pass
                    samples = window.take()
                    print(render(window, samples, device.address, started, interactive), flush=True)
                    if once and samples:
                        return 0
                    if once and time.monotonic() >= deadline:
                        print("No valid shank samples in 5 seconds. Check the firmware and connection.", flush=True)
                        return 1
        except bleak.exc.BleakError as exc:
            print(f"Bluetooth error: {exc}", flush=True)
            if once:
                return 1
        if once:
            print(f"{POD} disconnected before a valid sample window.", flush=True)
            return 1
        print(f"{POD} disconnected. Reconnecting in 2 s.", flush=True)
        await asyncio.sleep(2)


def main():
    parser = argparse.ArgumentParser(description=f"Live once-per-second terminal view of {POD} motion and insole values.")
    parser.add_argument("--address", help="Bluetooth address of the shank pod, if several are nearby.")
    parser.add_argument("--once", action="store_true", help="Exit after the first window of valid data. Allow 5 seconds after subscription.")
    args = parser.parse_args()
    try:
        import bleak  # noqa: F401
    except ModuleNotFoundError:
        print("Bleak is missing. Activate the test environment and install its requirements.txt.")
        return 1
    try:
        return asyncio.run(run(args.address, args.once))
    except KeyboardInterrupt:
        print("\nStopped.")
        return 0
    except Exception as exc:  # Bluetooth adapter off, permissions, etc.
        message = str(exc) or type(exc).__name__
        print(f"Shank live view: {message}")
        if "power" in message.lower() or "adapter" in message.lower():
            print("Turn Bluetooth on with: bluetoothctl power on")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
