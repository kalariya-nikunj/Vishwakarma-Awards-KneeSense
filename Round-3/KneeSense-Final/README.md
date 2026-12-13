# KneeSense · Round 3

Record a walking test with a side-view camera, the two same-side wearable pods and four-site insole, or both. Each session has a walking report for the participant and a technical copy for the operator. Camera tracking, signal processing and reports run on the laptop.

## Start on Ubuntu

Use Ubuntu with Python 3.12. For wearable recordings, use a Bluetooth LE adapter. On a new laptop install the system tools once.

```bash
sudo apt install python3-venv bluez libgl1 libportaudio2
bluetoothctl power on
```

From the root of the team repository, launch the app.

```bash
cd Round-3/KneeSense-Final
./run.sh
```

Open **http://127.0.0.1:8765** and create the local operator name and password on first use. The first installation downloads the dependencies. The compiled interface ships in this folder. Subsequent captures, camera review and reports work offline. The USB-C cable may power the thigh on the desk. Use secured untethered pods for a worn walking trial. Close other Bluetooth readers before connecting.

## Record your first walk

1. In **Participants**, register the participant and record video permission when filming. In **Guided capture**, choose **Comfortable 10 m walk** and the side you are observing.
2. Choose **Camera only** to record from the laptop or add a side-view video. Choose **Wearables + camera** for the synchronized workflow. **Wearables only** follows the established Bluetooth protocol.
3. Position the camera perpendicular to the walkway. Keep one walker in view, including the hip and both shoes for several consecutive steps. For automatic walking timing, use a fixed camera on a straight overground pass. For speed, mark two lines 10 m apart and observe the torso crossing each one.
4. Start the recording from **Guided capture**. With a laptop camera and wearables, both pods subscribe, the camera starts, and a handshake releases the wearable protocol. Watch the live skeleton and visit **Signal monitor** at any time. The insole shares the shank clock.
5. Stop and save. **Camera analysis** overlays both sides on the recording. On the observed side, A is the hip, B the knee and C the ankle. Select a joint, segment or derivative and play through the time plot. If someone else enters the frame, review **Choose the walker’s interval** and confirm a continuous single-person segment. You can revisit older clips under their original session.
6. Open **Reports** for the walking summary and printable copies. A camera-only walk can produce a report independently of Bluetooth calibration. The operator copy can mark torso crossings in the selected video for 10 m speed. A video with too few consecutive steps receives a reason and a recording suggestion.

## Calibrate the wearable kit

1. In **Calibration**, start **Insole and pod response**. The operator gets 60 seconds of prompts. First rotate the thigh alone and then the shank alone. Press and release heel/A0, inner ball/MT1/A1, outer ball/MT5/A2 and big toe/A3 independently. Watch the prompts beside the live graphs. The results distinguish clean transport, motion isolation and each insole channel’s rise and recovery.
2. Start **Clock agreement**. Secure both pods to one rigid object. The 140-second recording includes three common taps at each end and two minutes of varied rotation in the middle. Review the maximum tap-fit residual and the independently measured mid-run gyro lag. Each target is at most 10 ms in magnitude. For the project validation record, repeat this bench check three times under distinct session IDs.
3. Choose the passing recordings and review the insole’s measured unloaded, held and release levels. The proposed contact-on and release-off thresholds are derived independently for each site. You can enter measured thresholds from the actual shoe. Use **Use this calibration** to save a timing profile pinned to the two recorded board addresses.
4. For knee-angle measurements, also run **Knee-angle reference** on the rig. Record 0°, 30°, 60°, 90° and 120° three times each as prompted. Enter the independent goniometer reading for every hold, verify its proposed time interval, and specify the actual signed sensor axes. Review both orientation methods on the same holds. The laptop selects six-axis VQF when it passes the 5° mean absolute error target and improves on the complementary filter, or when it is the only passing method. Activate the profile with its passing rig. Preserve the same pod orientation when mounting. Clear the active profile and recalibrate after changing the setup.
5. A participant trial uses the saved calibration. Each walking or flexion recording also needs quiet standing and shared cues on its own clocks. Measure the signed goniometer angle in the same standing pose to recover an anatomical angle. Choose relative-only when the standing reference is unavailable. A timing-only profile supports insole timing and course speed. A rig-validated profile also supports knee range. The absolute late-stance angle additionally requires the signed same-pose reference.

## Conduct a study visit

1. In **Participants**, assign a code, record the reported age and relevant history, and record study consent. Video and cloud storage have separate consent choices. Create a separate participant for the second volunteer.
2. In **Guided capture**, choose the participant, instrumented side, protocol, visit and trial. Use the same visit ID/date for passes 1, 2 and 3 at one visit. Select **Comfortable 10 m walk**, **30-second chair stand**, or **Knee flexion and extension**. The app reserves the two boards for one session at a time.
3. **Signal monitor** shows per-pod sample count, rate and loss, both IMUs, and four insole channels. Open **Packet inspector** to view the exact notification bytes alongside its decoded samples. Pause the inspector to read one packet while recording continues. The receiver stores full-rate CSVs and a packet journal.
4. For a combined walk, use three distinct visible foot contacts near the start and three near the end, as prompted. In **Camera analysis → Camera & wearable sync**, pause on the visible physical contact. Choose its matching shank impact, add the cue and repeat for both ends. The suggested frame from laptop time is approximate. Save the annotation version. Two pairs give a provisional fit. Three or more across the recording provide a residual check at the camera’s frame resolution. The app shows synchronized knee-bend curves when the camera fit, anatomical calibration, reference and straight walking interval support them. Independent recordings and externally recorded video use the same physical-cue procedure. **Review points & steps** also accepts independent hand-placed landmarks and foot events.
5. In **Quality review**, enter the straight steady-walking interval on the shank clock, review quiet standing on the aligned clock and enter the independent 10 m torso-crossing time from a stopwatch or video. The course needs run-in and run-out space. Chair stands have an independent observed 30-second count. Flexion trials retain a separate goniometer reference. Read the reasons for a repeat or withheld value.
6. In **Reports**, switch between **Participant copy** for the plain-language result and **Operator copy** for signals, timing, quality and camera agreement. Use **Print / save PDF**. The operator ZIP contains measurements, quality files, raw sensor CSVs, packets and versioned camera annotations and automatic per-frame tracks. The video stays in the local session. **Comparisons** supports two individual passes and within-person visits. A valid visit speed averages three comparable pass speeds, and change from baseline needs an earlier comparable visit.

## The three product measurements

| Measurement | Computation | Required evidence |
|---|---|---|
| Minimum knee flexion in late stance (°) | Minimum signed knee angle over 50–85% of stance on the instrumented side | Two synchronized, calibrated pods, valid insole events and a signed same-pose standing reference |
| Whole-stride knee range (°) | Maximum knee flexion minus minimum between consecutive initial contacts of the same foot | Two synchronized, calibrated pods and a complete usable stride |
| Comfortable walking speed (m/s) | 10 divided by independently observed seconds between torso crossings | A measured 10 m course and an independent stopwatch or video |

The software also reports stride, stance and swing time, stance percentage and cadence when usable. FSR signals are ADC counts. Reported age comes from the participant record. A younger and an older volunteer can demonstrate differences between their two recordings. Establishing an age predictor or individual OA probability requires a separately validated model and independent clinical labels. [Clinical assessment of osteoarthritis](https://www.nice.org.uk/guidance/ng226/chapter/Recommendations)

## Read the camera plots

The camera estimates projected knee, hip, shoulder and elbow angles on both sides. It also measures trunk, upper-arm, forearm, thigh, shank and foot orientation to the screen horizontal or vertical. Joint angular velocity (°/s) and angular acceleration (°/s²) use a centered 0.30 s fit to original frame timestamps. Very short runs, tracking gaps, occluded landmarks and weak visual evidence leave gaps in the plots.

Camera joint spread is the 95th minus the 5th percentile of supported visible angles in the chosen segment. The operator report also lists those angle bounds, 95th-percentile angular speed and acceleration magnitudes, and the number of usable frames for each estimate. Same-side stride time, left/right step times, cadence and step-time differences require the corresponding visible contact sequence. These are automatic 2D estimates. Walking speed still needs independently timed crossings. Calibrated wearable stride range and late-stance knee flexion retain the definitions above. [Camera measurement definitions and model](backend/models/NOTICE.md)

## Storage, Firebase and optional AI

The private workspace defaults to `~/.local/share/kneesense-round3/`. It contains a SQLite operator/participant/session database, an installation ID, the active equipment profile and one directory per recording. Set `KNEESENSE_HOME` before starting the app to use a different private directory. The web server binds only to loopback. The operator password is stored as a salted scrypt hash.

The configured Firestore project is **kneesense-vishwa-round3**, region **asia-south1**. On a second authorized laptop, supply Google Application Default Credentials for the project (for example `gcloud auth application-default login`). **Sync coded summary** is an explicit operator action for a completed recorded session with cloud consent. Retrying writes to the same document. Firebase stores coded measurements and quality flags. Medical history, raw sensor rows, radio addresses and videos stay local. The browser has no direct Firestore access. [Firestore schema](schemas/firestore-session.schema.json) · [Database setup](https://firebase.google.com/docs/firestore/manage-data/add-data)

### Enable the optional AI interpretation

The patient report runs offline. To enable OpenAI, run this in a terminal from the software folder. An open KneeSense session can keep running.

```bash
./run.sh --ask-ai-key
```

Enter the key at the hidden terminal prompt and refresh Reports. The launcher passes the key to the open workstation over a private local socket, or starts the workstation if needed. The key stays in memory until the app exits. A previously exported `OPENAI_API_KEY` also works with `./run.sh`. In **Reports → AI interpretation**, confirm the participant permits sending the values and select **Interpret measured movement**. The service receives coded numerical measurements, units, sources, sample counts and quality checks. Identifiers, age, history, video and the per-frame motion traces stay local. OpenAI selects observations and relationships from the evidence. The laptop checks their arithmetic, sources and clock requirements before showing the interpretation. A saved interpretation applies to that clip, interval and measurement revision. The default is `gpt-4.1-mini`; set `KNEESENSE_OPENAI_MODEL` to choose another Responses API model with strict structured output support. [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)

## Firmware and the existing bench recording

Both modules use the original XIAO nRF52840 Sense v1.2 firmware for S140 7.3.0. Calibration, clock fitting and marker analysis run on the laptop. A working v1.2 unit can go directly to Calibration. The two role-specific UF2 files and instructions are in [firmware](firmware/README.md).

To check the four insole pads in a terminal or test the two clocks on a rigid mount, use the [standalone hardware test ZIP](https://raw.githubusercontent.com/kalariya-nikunj/Vishwakarma-Awards-KneeSense/main/Round-3/KneeSense-Hardware-Test.zip). Its guide includes the shank pinout, the one-second Python monitor and both firmware images.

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
