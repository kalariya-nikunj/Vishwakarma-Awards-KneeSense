# KneeSense shank and insole test kit

Use [shank_live.py](04_software/code/shank_live.py) to see which of the four insole pads responds when you press it. A shank pod and its wired insole are enough for this test. The optional bench and clock tests use a second pod on the thigh. Keep the extracted folder together so Python can load the matching Bluetooth decoder.

## 1. Start the terminal test on Ubuntu

Download and extract `KneeSense-Hardware-Test.zip`. Open a terminal in the extracted `KneeSense-Hardware-Test` folder, alongside this README. Use Python 3.10 or newer and a Bluetooth Low Energy adapter. The following commands set up the test once.

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python 01_hardware/firmware/check_adapter.py
bluetoothctl power on
```

The offline check prints `adapter self-test passed`. If Ubuntu is missing `venv` or `bluetoothctl`, install them with `sudo apt install python3-venv bluez` and retry. Power the shank. Close the dashboard or any phone app currently connected to it. The script scans for `KS-SHANK` and subscribes automatically.

If it reports “No powered Bluetooth adapters found”, check `rfkill list bluetooth`. For a software block, run `sudo rfkill unblock bluetooth`, then `bluetoothctl power on`. A hardware block requires enabling the laptop’s wireless switch or leaving airplane mode.

```bash
.venv/bin/python 04_software/code/shank_live.py
```

The table updates **once per second**. Each line shows the latest value and that second’s minimum, maximum and mean. Use **Ctrl+C** to stop. For a single stream check, append `--once`. If several shank pods are nearby, append `--address` and the advertised address of yours. A board already streaming with v1.2 can go straight to this test.

## 2. Identify the wires and press all four pads

Power down the shank and disconnect USB and battery before moving wires. Each pad has an FSR and one fixed pull-down resistor in the shoe. The circuit at each site is `3V3 → FSR → signal junction → resistor → common GND`. The signal wire leaves from the junction. Leave the optional carrier resistor positions R1–R4 empty and unbridged for this build. The [insole placement drawing](01_hardware/fsr-placement.png) shows the four sites.

| Insole wire | Rev A carrier connection | Terminal row | JSON field |
|---|---|---|---|
| Common supply for the four FSRs | J1 pin 1 → XIAO **3V3** | — | — |
| Heel | J1 pin 2 → **D0/A0** | Heel | `fsr_heel` |
| Ball behind the big toe | J1 pin 3 → **D1/A1** | Ball, big toe side | `fsr_mt1` |
| Ball behind the little toe | J1 pin 4 → **D2/A2** | Ball, little toe side | `fsr_mt5` |
| Big-toe pad | J1 pin 5 → **D3/A3** | Big toe | `fsr_toe` |
| Common return from the four resistors | Sixth wire → XIAO **GND** | — | — |

Locate pin 1 using the PCB’s **1=3V3** mark. The mating and wire-entry views are mirrored. Use the **3V3** supply. USB 5 V is unsuitable for the analog inputs.

1. Lay the insole flat. With power restored, let it sit untouched for three seconds. Record the four resting values.
2. Press only the heel for two to three seconds, then release it for three seconds. Repeat on the inner ball, outer ball and big toe in that order. Repeat each press once.
3. Record the baseline, peak and released count for each pad, plus any movement on the other three rows. A working response rises reproducibly on the intended row and returns toward its own baseline. The printed percentage describes the fraction of the 0–4095 ADC range. It has no pressure or bodyweight calibration.
4. Read the sample count, missing samples, bad packets and firmware flags at the top of the screen. A healthy Bluetooth stream can carry a stuck analog value.

**If a channel stays at zero:** The last operator reported the heel rising from about 1,800 to 3,700 counts. A1, A2 and A3 stayed at zero in that test. Use the heel as a comparison. With power off, swap only the heel and toe **signal** wires, leaving 3V3 and GND in place. Restore power and press the two pads separately. If the known heel now moves A3 and the toe stays flat on A0, inspect the toe’s feed, resistor junction and signal lead. If the heel works on A0 but stays flat on A3, inspect the A3 carrier/input path. Repeat with A1 and A2 and restore the original positions with power off. If readings are ambiguous, use an unpowered continuity check and measure the signal junction relative to GND under power while pressing. Record the readings before changing parts.

The live table is a preview. To save every decoded shank sample, close it and run the command below. Press and release each pad during the 30 seconds. Use a fresh filename each run.

```bash
.venv/bin/python 04_software/code/shank_json.py --duration 30 --output fsr-test.jsonl
```

## 3. Flash a pod when it needs firmware

These are application UF2s for the **original Seeed Studio XIAO nRF52840 Sense** with **S140 7.3.0**. Both keep USB-C available for bench power and publish data over Bluetooth.

| Board in your hand | File to copy to its bootloader drive | Advertised name |
|---|---|---|
| Shank, with the insole wires | [KneeSense_Shank_v1_2.uf2](firmware/KneeSense_Shank_v1_2.uf2) | `KS-SHANK` |
| Thigh, if running the two-pod tests | [KneeSense_Thigh_v1_2.uf2](firmware/KneeSense_Thigh_v1_2.uf2) | `KS-THIGH` |

1. From the extracted kit, check the images with `(cd firmware && sha256sum -c SHA256SUMS)`. Expect two `OK` lines.
2. Connect **one labeled pod at a time** by a USB-C data cable. Double-tap its reset button and open the new removable drive. Read `INFO_UF2.TXT`. Confirm the board and SoftDevice match the target above. For a different model or SoftDevice, obtain a matching image first.
3. Copy the **one matching .uf2** from the table to that drive. The board restarts and the drive normally disappears. Repeat for the other board only if needed.
4. Reconnect the insole with power off, restore power and start the terminal test again. Confirm the advertised name. The [Arduino source](firmware/KneeSense_Pod/KneeSense_Pod.ino) and [firmware checksums](firmware/SHA256SUMS) are included for anyone maintaining the build.

## 4. Optional two-pod response and clock tests

The four FSRs and the shank IMU share one sample timestamp. Checking the **thigh clock against the shank clock** requires both radios. Power the thigh by USB-C, power the shank, and close any other BLE reader. Run each command after the previous one finishes.

```bash
.venv/bin/python 04_software/code/hardware_check.py scan
.venv/bin/python 04_software/code/hardware_check.py bench --session-id BENCH_01 --open
.venv/bin/python 04_software/code/hardware_check.py sync --session-id SYNC_01 --open
```

- **Scan** should find one `KS-THIGH` and one `KS-SHANK`.
- **Bench** lasts 60 seconds. Follow the prompts, first moving each pod separately, then pressing the four pads one at a time. The report shows separate plots and response checks.
- **Sync** lasts 140 seconds. Secure both pods to the **same rigid object** and support the USB cable. Hold still, tap the common mount three times when prompted, rotate it with varied speeds and pauses during the middle interval, and follow the final three tap cues. Review all six paired taps, the worst fitted timing error (target ≤10 ms) and the independent middle-rotation lag (target absolute value ≤10 ms).
- Open `data/<session-id>/report.html` for the graphs and decision. `hardware_results.json` and `bench_summary.json` contain results and stream diagnostics. A sync session also writes `quality.json`. Use a new session ID for each repeat.

For a handoff, send the four resting/pressed/released counts, the affected pin after any signal swap, and any reported loss or flags. For a two-pod run, include the relevant bench or sync report and quality results. An AI assistant can start with [AI_HANDOFF.md](AI_HANDOFF.md).
