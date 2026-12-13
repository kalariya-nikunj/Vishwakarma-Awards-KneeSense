"""Raw-file fields, counters and single-scan BLE selection from the v1.2 logger."""

from dataclasses import dataclass
import math

MOTION_FIELDS = ("ax", "ay", "az", "gx", "gy", "gz")


FSR_FIELDS = ("fsr_heel", "fsr_mt1", "fsr_mt5", "fsr_toe")


SAMPLE_FIELDS = ("seq", "t_dev_us", *MOTION_FIELDS)


RAW_FIELDS = (*SAMPLE_FIELDS[:2], "t_host_ns", *MOTION_FIELDS, *FSR_FIELDS)


DEVICES = ("KS-THIGH", "KS-SHANK")


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


@dataclass
class PodCounters:
    samples: int = 0
    previous_count: int = 0
    missing: int = 0
    discontinuities: int = 0
    invalid: int = 0
    last_seq: int | None = None

    def add(self, seq):
        if self.last_seq is not None:
            step = seq - self.last_seq
            if step > 1:
                self.missing += step - 1
            elif step <= 0:
                self.discontinuities += 1
        self.last_seq = seq
        self.samples += 1


async def discover_pods(bleak, devices):
    discovered = await bleak.BleakScanner.discover(timeout=10, return_adv=True)
    found = {address.casefold(): (pod, adv.local_name) for address, (pod, adv) in discovered.items()}
    selected = {}
    for device, target in devices.items():
        if target is None:
            matches = [pod for pod, name in found.values() if name == device]
            if len(matches) > 1:
                raise RuntimeError(f"multiple pods advertise {device}; select one using DEVICE=ADDRESS")
            if not matches:
                raise RuntimeError(f"BLE discovery found no pod advertising {device}")
            selected[device] = matches[0]
        else:
            if target.casefold() not in found:
                raise RuntimeError(f"BLE discovery did not find the assigned address for {device}")
            pod, advertised_name = found[target.casefold()]
            if advertised_name is not None and advertised_name != device:
                raise RuntimeError(f"the assigned address for {device} advertises a different name")
            selected[device] = pod
    if len({pod.address.casefold() for pod in selected.values()}) != len(selected):
        raise RuntimeError("the two device selections resolve to the same BLE pod")
    return selected
