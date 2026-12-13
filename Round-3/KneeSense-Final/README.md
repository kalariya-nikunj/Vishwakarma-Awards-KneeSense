# KneeSense · Round 3

An offline operator workspace for the same-side thigh pod, shank pod, four-site insole and a side-view camera. One local application handles equipment calibration, participant capture, marker review, quality decisions and printable reports. The team’s original VISHWA application remains in the neighboring directory.

## Start on Ubuntu

Use Ubuntu with Python 3.12 and a Bluetooth LE adapter. On a new laptop install the system tools once.

```bash
sudo apt install python3-venv bluez
bluetoothctl power on
```

From the root of the team repository, launch the app.

```bash
cd Round-3/KneeSense-Final
./run.sh
```

Open **http://127.0.0.1:8765** and create the local operator name and password on first use. The first installation downloads the dependencies. The compiled interface ships in this folder. Subsequent captures, camera review and reports work offline. The USB-C cable may power the thigh on the desk. Use secured untethered pods for a worn walking trial. Close other Bluetooth readers before connecting.

## Prepare the kit

1. In **Calibration**, start **Insole and pod response**. The operator gets 60 seconds of prompts. First rotate the thigh alone and then the shank alone. Press and release heel/A0, inner ball/MT1/A1, outer ball/MT5/A2 and big toe/A3 independently. Watch the prompts beside the live graphs. The results distinguish clean transport, motion isolation and each insole channel’s rise and recovery.
2. Start **Clock agreement**. Secure both pods to one rigid object. The 140-second recording includes three common taps at each end and two minutes of varied rotation in the middle. Review the maximum tap-fit residual and the independently measured mid-run gyro lag. Each target is at most 10 ms in magnitude. For the project validation record, repeat this bench check three times under distinct session IDs.
3. Choose the passing recordings and review the insole’s measured unloaded, held and release levels. The proposed contact-on and release-off thresholds are derived independently for each site. You can enter measured thresholds from the actual shoe. Use **Use this calibration** to save a timing profile pinned to the two recorded board addresses.
4. For knee-angle measurements, also run **Knee-angle reference** on the rig. Record 0°, 30°, 60°, 90° and 120° three times each as prompted. Enter the independent goniometer reading for every hold, verify its proposed time interval, and specify the actual signed sensor axes. Review both orientation methods on the same holds. The laptop selects six-axis VQF when it passes the 5° mean absolute error target and improves on the complementary filter, or when it is the only passing method. Activate the profile with its passing rig. Preserve the same pod orientation when mounting. Clear the active profile and recalibrate after changing the setup.
5. A participant trial uses the saved calibration. Each walking or flexion recording also needs quiet standing and shared cues on its own clocks. Measure the signed goniometer angle in the same standing pose to recover an anatomical angle. Choose relative-only when the standing reference is unavailable. A timing-only profile supports insole timing and course speed. A rig-validated profile also supports knee range. The absolute late-stance angle additionally requires the signed same-pose reference.

## Conduct a study visit

1. In **Participants**, assign a code, record the reported age and relevant history, and record study consent. Video and cloud storage have separate consent choices. Create a separate participant for the second volunteer.
2. In **Guided capture**, choose the participant, instrumented side, protocol, visit and trial. Use the same visit ID/date for passes 1, 2 and 3 at one visit. Select **Comfortable 10 m walk**, **30-second chair stand**, or **Knee flexion and extension**. The app reserves the two boards for one session at a time.
3. **Signal monitor** shows per-pod sample count, rate and loss, both IMUs, and four insole channels. Open **Packet inspector** to view the exact notification bytes alongside its decoded samples. Pause the inspector to read one packet while recording continues. The receiver stores full-rate CSVs and a packet journal.
4. For video consented sessions, open **Camera markers** under the same session. Record from a fixed side-view camera or import a local video. Mark the visible hip, knee and ankle and the heel/toe points needed for foot events. Step through frames, review automatic optical-flow suggestions and correct occluded or drifted points. Enter two shared camera/shank cues to estimate a time map and at least one independent intermediate cue to check the fit. Save the reviewed annotation version. The page exposes actual frames, event times and the standardized marker export.
5. In **Quality review**, enter the straight steady-walking interval on the shank clock, review quiet standing on the aligned clock and enter the independent 10 m torso-crossing time from a stopwatch or video. The course needs run-in and run-out space. Chair stands have an independent observed 30-second count. Flexion trials retain a separate goniometer reference. Read the reasons for a repeat or withheld value.
6. In **Reports**, switch between **Participant copy** for the plain-language result and **Operator copy** for signals, timing, quality and camera agreement. Use **Print / save PDF**. The operator ZIP contains measurements, quality files, raw sensor CSVs, packets and versioned camera annotations. The video stays in the local session. **Comparisons** supports two individual passes and within-person visits. A valid visit speed averages three comparable pass speeds, and change from baseline needs an earlier comparable visit.

## The three product measurements

| Measurement | Computation | Required evidence |
|---|---|---|
| Minimum knee flexion in late stance (°) | Minimum signed knee angle over 50–85% of stance on the instrumented side | Two synchronized, calibrated pods, valid insole events and a signed same-pose standing reference |
| Whole-stride knee range (°) | Maximum knee flexion minus minimum between consecutive initial contacts of the same foot | Two synchronized, calibrated pods and a complete usable stride |
| Comfortable walking speed (m/s) | 10 divided by independently observed seconds between torso crossings | A measured 10 m course and an independent stopwatch or video |

The software also reports stride, stance and swing time, stance percentage and cadence when usable. FSR signals are ADC counts. Reported age comes from the participant record. A younger and an older volunteer can demonstrate differences between their two recordings. Establishing an age predictor or individual OA probability requires a separately validated model and independent clinical labels. [Clinical assessment of osteoarthritis](https://www.nice.org.uk/guidance/ng226/chapter/Recommendations)

## Storage, Firebase and optional AI

The private workspace defaults to `~/.local/share/kneesense-round3/`. It contains a SQLite operator/participant/session database, an installation ID, the active equipment profile and one directory per recording. Set `KNEESENSE_HOME` before starting the app to use a different private directory. The web server binds only to loopback. The operator password is stored as a salted scrypt hash.

The configured Firestore project is **kneesense-vishwa-round3**, region **asia-south1**. On a second authorized laptop, supply Google Application Default Credentials for the project (for example `gcloud auth application-default login`). **Sync coded summary** is an explicit operator action for a completed recorded session with cloud consent. Retrying writes to the same document. Firebase stores coded measurements and quality flags. Medical history, raw sensor rows, radio addresses and videos stay local. The browser has no direct Firestore access. [Firestore schema](schemas/firestore-session.schema.json) · [Database setup](https://firebase.google.com/docs/firestore/manage-data/add-data)

The patient report works without AI. If an authorized operator sets `OPENAI_API_KEY` **in the launcher environment** and restarts the app, **Generate reading guide** becomes available for measured patient sessions. The model orders available measurement topics. The backend constructs the final sentences from the recorded values. It sends metric names and availability, omitting identifiers, values, history and video. The default model is `gpt-4.1-mini`. Set `KNEESENSE_OPENAI_MODEL` to select another model supporting strict structured output on the Responses API. [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create)

## Firmware and the existing bench recording

Both modules use the original XIAO nRF52840 Sense v1.2 firmware for S140 7.3.0. Calibration, clock fitting and marker analysis run on the laptop. A working v1.2 unit can go directly to Calibration. The two role-specific UF2 files and instructions are in [firmware](firmware/README.md).

This command imports an existing T29 physical bench or synchronization session on another laptop.

```bash
.venv/bin/python -m backend.import_bench /path/to/BENCH_01
```

The importer checks both source CSV counts and preserves the original quality decision. Older archives without the two hardware addresses remain available for review. Use a new recording in this app to attach a calibration to a specific kit.

## Development and checks

```bash
.venv/bin/python -m pip install pytest
.venv/bin/python -m pytest -q tests
cd frontend
npm ci
npm run build
```

Node is needed only when rebuilding the React interface. A source rebuild should use Node 22.12+ or a supported newer version. The Python test suite runs against temporary sessions. The live application always opens the physical Bleak receiver. [Architecture and evidence flow](ARCHITECTURE.md)
