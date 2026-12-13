# Context for the receiving engineer or AI assistant

The immediate task is to verify a one-foot KneeSense prototype on the bench. The shank pod reads a six-axis IMU and four wired force-sensitive resistors (FSRs). The second pod reads a thigh IMU. “Seng” or “sync module” in the team’s messages often means the **shank** board. The separate `sync` command measures clock alignment between the two physical pods.

Start with the [test instructions and six-wire table](README.md). For a friend with only the shank and insole, run [the one-second terminal monitor](04_software/code/shank_live.py) first. Keep the full directory tree when extracting. No dashboard, account, API key or camera is required. Internet access is needed to install missing Python dependencies.

## Evidence and the next physical check

The operator previously observed live BLE packets and graphs. In the latest hand test, the heel on D0/A0 rose from roughly 1,800 to 3,700 ADC counts. The inner ball (A1), outer ball (A2) and toe (A3) reportedly stayed at zero when pressed. These are operator observations from the original assembly. The cause of the three flat signals is open. The package includes a *simulated* firmware packet fixture for software testing. It contains no measured hardware test result.

Ask the operator to press one labeled pad at a time while observing **all four** rows. For a flat pad, use the powered-down signal swap in the README. Distinguish a fault that follows a pad or harness lead from one that stays on a carrier pin. Record actual evidence in this table.

| Pad | Original pin | Rest / press / release (ADC) | Other row moved? | Swapped pin and result |
|---|---|---|---|---|
| Heel | A0 | | | |
| Ball behind big toe (MT1) | A1 | | | |
| Ball behind little toe (MT5) | A2 | | | |
| Big-toe pad | A3 | | | |

Also record the firmware role/version, per-channel resistor values if known, sample rate, losses, bad packets and firmware flags. For a clock test, add the number of shared taps, worst residual and middle-rotation lag. If the hardware is unavailable, report the offline checks separately and leave the physical fields open.

## Firmware, transport and outputs

| Item | Definition |
|---|---|
| Board and image | Original Seeed XIAO nRF52840 Sense, S140 7.3.0, application firmware v1.2. Prebuilt role-specific UF2s and hashes are in `firmware/`. |
| Firmware source | `firmware/KneeSense_Pod/KneeSense_Pod.ino`. Uses Seeed nRF52 Boards 1.1.13, non-mbed. The role compile flag is `-DKNEESENSE_POD_ID=2` for shank and `=1` for thigh. |
| Service / notify UUIDs | `831692ae-13d6-4d1d-b4a0-5f63f3dc99c1` / `9c0c8873-4ac1-447e-930a-798d99c4b733`. Subscribe to receive data. |
| BLE wire format | Binary v1, little-endian, target 100 samples/s per board. Eight-byte header: version, device ID, batch length, flags (one byte each), then first sequence number (uint32). Up to eight samples per notification. |
| Per-sample payload | Device microseconds (uint32) and six signed int16 motion counts in ax, ay, az, gx, gy, gz order. Shank appends four uint16 ADC counts in heel, MT1, MT5, big-toe order. Record size is 16 bytes for thigh and 24 for shank. Minimum ATT MTU is 27 for thigh and 35 for shank. |
| Quality | The low header bit marks FSR presence. The next three bits report a late tick, IMU read error and send-buffer overflow. Inspect sequence gaps, device timing and flags alongside the four ADC traces. |
| Laptop decoding | [Python decoder](01_hardware/firmware/kneesense_ble_adapter.py), [decoded sample schema](04_software/interface/decoded-sample.schema.json), [simulated packet bytes and exact expected samples](reference/SIMULATED-ble-fixture.json). The laptop creates JSON. The monitor’s one-second refresh keeps all samples in that window. |
| Tools | [Live shank screen](04_software/code/shank_live.py), [full-rate shank JSONL capture](04_software/code/shank_json.py), [two-pod bench/sync recorder](04_software/code/hardware_check.py). |
| Timing | The insole is wired into the shank and has no separate clock. Use per-pod sample timestamps for alignment and the rigid-mount sync procedure to measure error. Host receipt times include Bluetooth scheduling delays. |

## How this fits the project

The full Round 3 application combines wearables and optional camera markers. Its three retained walking measures are late-stance minimum sagittal knee flexion, whole-stride sagittal knee range of motion and independently timed comfortable 10 m walking speed. Those measures require a suitable walking protocol, valid sensor responses and the relevant calibration or external reference. This bench test characterizes electronics and timing. ADC counts alone cannot establish pressure, age or osteoarthritis risk. [Full Round 3 software and calibration workflow](https://github.com/kalariya-nikunj/Vishwakarma-Awards-KneeSense/tree/main/Round-3/KneeSense-Final)

**Prompt to use with this ZIP**

> Read README.md and AI_HANDOFF.md. Help me set up the shank on Ubuntu, identify the correct UF2 for my board, and check the heel, MT1, MT5 and toe one at a time. Interpret my actual readings and signal swaps, fill the results table, and say which wiring or input path to check next. If I have both boards, also guide the separate clock test and interpret its measured residual and lag. Label simulated results explicitly.
