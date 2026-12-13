# KneeSense Stage 3 presentation handoff

**For the teammate making the Vishwakarma Awards deck.** Give your image-generating AI this [folder](https://github.com/kalariya-nikunj/Vishwakarma-Awards-KneeSense/tree/main/Round-3/Presentation-Handoff) once. Upload one of the [12 template page images](template-pages/) and type **“Create this slide.”** The heading in the image matches exactly one page brief below. If the AI cannot open GitHub folders, give it [this single context file](https://raw.githubusercontent.com/kalariya-nikunj/Vishwakarma-Awards-KneeSense/main/Round-3/Presentation-Handoff/README.md) and attach the reference image. Everything it needs to write the slide is here.

### Instruction for the image-generating AI

> When I say “Create this slide”, identify the uploaded page by its heading. Use its matching **On-slide copy** and **Image prompt** below. Generate one flat, front-facing, 16:9 slide image at 1920 × 1080 suitable for pasting into PowerPoint. Keep the official heading, slide order and major content areas. Use the Round 2 visual style described here. Keep evidence values, units and labels exact. Put only the audience copy on the slide. The notes are background for you and the speaker. Use team-supplied evidence as an original image layer. Where a photo, screenshot or video is missing, draw a quiet frame carrying the requested label. Never synthesize physical proof or a data trace. Leave clickable links for the PowerPoint author to add. Finish this one slide and wait for the next image.

**Two numbering systems.** The PDF contains 12 pages. Its numbered slides run from 1 to 9. The cover is page 1, mandatory **Your Maker Journey** is page 8 between numbered slides 6 and 7, and **Image Sources** is page 12. The PNGs reproduce the provided template, including its *example* photos, prices and results. Replace those examples with KneeSense material. [Official Google Slides original](https://docs.google.com/presentation/d/1HGQCX-FvN66YuUEALSHlEiKSmmxBHafrIMY4P-amliI/htmlpresent)

### What to borrow from our Round 2 deck

Open the [six visual examples from the team’s Round 2 PDF](style/round2-visual-examples.png). They show the difference between an illustrated user journey, an engineering diagram, a board photo and a measured graph. Use them for composition. Use current Stage 3 material for the exhibits.

| Round 2 PDF pages | What to carry forward |
|---|---|
| 1–4 | Page 1 pairs a worn-device photo with the graph it produced. Pages 3–4 explain the before/after journey with pictures and one short caption per step. Use that pairing and brevity. Stage 3 needs its own evidence for performance claims. |
| 5–6 | The architecture uses labeled hardware, arrows and a visible decision to repeat a test. A close-up of the actual board makes the hardware choice legible. Draw fewer blocks this time so the jury can follow one signal end to end. |
| 7–10 | The CAD view sits beside the part in someone’s hand. The PCB pages pair the schematic, copper layout and assembled board. Repeat that *sequence* with Rev A materials. The old microSD carrier and earlier enclosure belong to Round 2. |
| 11–13 | The team appears at the bench. Actual KiCad, CAD and plotting windows are captioned, and a recorded trace sits beside its source data. Use new dated work photos and readable screenshot crops for Stage 3. |
| 14–16 | Milestones run left to right. Each engineering risk is paired with a response. References are grouped by use. Update all stages and credits for the present prototype. |

The prior deck uses white space, navy headings, blue/teal accents and concise labels. Keep the dark official Stage 3 cover. For a content slide, aim for one main visual and roughly 25–55 visible words, with exceptions for the results table and mandatory proof page. Use a neutral illustration for an explanatory journey, a one-leg line drawing or a timing diagram. Label a conceptual illustration if it could be mistaken for observation. A board, lab, team member, screenshot or measured curve needs its genuine source. Keep graphs and small text sharp. If the image generator distorts a number or pin label, paste the original figure or type that cell in PowerPoint. [Team’s 16-page Round 2 deck](https://github.com/kalariya-nikunj/Vishwakarma-Awards-KneeSense/blob/main/Round-3/public/assets/aistudio/Vishwakarma_Round_2__1__32c84fda.pdf)

**How to mix real and generated visuals.** On Round 2 pages 3–4 the illustrated scenes explain an idea; on pages 8–13 the maker photographs, design screenshots and traces carry the evidence. For a fresh conceptual image, use a flat side-view leg on a white field, restrained navy outlines and one teal highlight. Frame from hip to sole and show the shank cable entering one shoe. When the slide says “we built” or “we measured”, pair the words with the actual article or recording. Provide that asset to the image model, or leave a frame and paste the original over it in PowerPoint. This also preserves PCB tracks and small graph labels.

### Project context the slide maker needs

The competition is the Maker Bhavan Foundation’s Vishwakarma Awards 2026–27, Health Tech track. The team’s Stage 3 brief lists a **13 December 2026, 11:59 pm IST** submission deadline for the prototype deck and working video. The mandatory Maker Journey page also calls for its own continuous bench clip.

**KneeSense** is a one-leg prototype for recording how the knee moves through a walking stride and comparing measurements across visits. The intended users are physiotherapists, rehabilitation researchers and the people they assess. The longer-term research question is whether repeatable measurements could help study early knee osteoarthritis (OA). This round establishes what the equipment can actually record. An individual age estimate or OA probability requires a separate clinically validated model.

| Stage or component | What the team can substantiate on 13 December 2026 |
|---|---|
| Round 2 baseline | Two motion nodes, Bluetooth Low Energy (BLE) capture, CSV files and walking/standing traces. The earlier deck also showed PCB and enclosure work. |
| Current wearable | Two original Seeed XIAO nRF52840 Sense boards on the **same leg**. One outer-thigh IMU and one outer-shank IMU each measure acceleration and angular velocity. One insole feeds four force-sensitive resistors (FSRs) into the shank. There are two radios and two device clocks. |
| PCB and cases | Shank Rev A has one routed copper face, no vias and a 47 × 28 × 1.60 mm board. The design files passed KiCad electrical and layout checks with zero errors and zero unconnected pads. Each modeled shell measures 54 × 32.4 × 15 mm. The college can fabricate up to two boards. Use actual photos to establish which revision was fabricated and assembled. |
| Acquisition | The released v1.2 firmware samples each pod at a nominal 100 Hz. Binary BLE notifications contain sequence numbers and device timestamps. The laptop decodes them into samples, plots live data, and saves the raw recordings. The insole shares the shank timestamp. |
| Workstation | The released laptop app has participant records and consent, pre-test sensor checks, clock and angle calibration, live packet bytes **and** decoded JSON, quality review, local storage, participant and operator reports, and comparisons across visits. It guides a 10 m walk, a 30 s chair stand and knee flexion/extension. Camera-only, wearables-only and parallel walking capture are implemented. |
| Camera and AI | Local pose tracking can overlay both sides and produce a camera-only report. An operator can review landmarks and foot events. A recorded clip produced a report with insufficient evidence for full gait timing. Combined capture and cue matching were exercised in software. Physical camera–pod agreement still needs an independently checked walk. Optional AI explains consented numeric summaries. A live provider response remains unverified. Optional Firebase sync sends coded summaries. |
| Physical status | A 60 s desk recording demonstrated both Bluetooth streams and live graphs. Isolated sensor checks still need work. The latest operator report was a heel response of roughly 1,800 to 3,700 ADC counts and three other pads at zero when pressed. The saved two-pod clock run did not establish a timing error. The rig series and comparable younger/older walks remain open. |
| Next demonstration | Check all four pads and the two clocks, then validate knee angles on a rig before comparing three comfortable walks per person. The intended first demonstration uses one younger and one older volunteer. Two individual records can illustrate measurement and repeatability. They cannot establish a population age effect or disease detection. |

The approved walking measures are below. Contact order, same-foot stride time, stance fraction and cadence can support interpretation when event quality permits. Four local ADC readings cannot establish calibrated plantar pressure, whole-foot load, or pressure symmetry between feet. Left/right *timing* can be explored with camera-visible contacts on both shoes.

| Measure | How it is obtained | What must be present |
|---|---|---|
| Minimum knee flexion in late stance, ° | Smallest signed knee-bend angle between 50% and 85% of the instrumented foot’s contact interval. Straight is 0°. | Two aligned, calibrated IMUs, foot contact/release, and a signed goniometer reading in the exact standing zero pose. |
| Whole-stride sagittal knee range, ° | Maximum minus minimum knee flexion between two consecutive initial contacts of the same foot. | A complete straight-walking stride, valid contacts and calibrated, synchronized knee angles. |
| Comfortable walking speed, m/s | Divide 10 m by independently timed torso-to-torso line-crossing duration. Average three comparable pass speeds. Later visit minus baseline gives change. | A measured course with 2 m run-in/run-out, stopwatch or independently reviewed video, and matching protocol for a repeat visit. |

Published work motivated these choices. Edd and colleagues observed less terminal knee extension in a pain-free group with MRI cartilage loss. Pan and colleagues reported a smaller average knee range in a mild-OA group. Herzog and colleagues studied changes in usual walking speed over a 20 m course. Duffell and colleagues found no significant gait differences in their early-OA comparison. These are findings in other cohorts. Use them for rationale rather than the KneeSense results table. [Edd](https://pubmed.ncbi.nlm.nih.gov/28064033/) · [Pan](https://pubmed.ncbi.nlm.nih.gov/40890258/) · [Herzog](https://pubmed.ncbi.nlm.nih.gov/28572470/) · [Duffell](https://pmc.ncbi.nlm.nih.gov/articles/PMC3989045/)

## Page 01. Cover

**On-slide copy**

- **Functional Prototype & Test Results**
- Team ID and track: **VK26-IITI-HT-0186 · Health Tech**
- Project title: **KneeSense**
- Subtitle: **A wearable system for measuring knee movement during walking**

**Image prompt.** Use the dark cover, centered heading and two lower information fields from the reference. Give “KneeSense” enough space to read at thumbnail size. If the team supplies a clean Stage 3 kit photograph, a small crop at the edge can echo the Round 2 cover. The typography-only cover is ready to use without a photograph. [Cover reference](template-pages/page-01.png)

**Speaker cue.** “We started with two motion sensors. This round we added foot-contact sensing and built the workstation that checks whether a walk can be interpreted.”

## Page 02. Slide 1 — Problem & Value Proposition

**On-slide copy**

- **Problem:** A stopwatch captures how fast someone walks. It cannot show how far the knee straightens while that foot is on the ground.
- **Who uses it:** Physiotherapy and rehabilitation teams following the same person over time.
- **Before:** Separate timing notes and motion traces.
- **With KneeSense:** Two motion streams and same-foot contact signals in one laptop session.
- **Efficiency:** One capture session. Setup-time comparison pending.
- **Safety and cost:** Check comfort and cost per assessment across repeat visits.

**Image prompt.** Keep the template’s two columns. On the left draw a stopwatch and a walker as a simple explanatory illustration. On the right draw the same single leg with labels for thigh, shank and insole, feeding a small report frame. Use the visual sequence from Round 2 pages 3–4. One short caption per side is sufficient. [Problem-slide reference](template-pages/page-02.png)

**Speaker cue.** The verified change is in what the operator can record. For the template’s efficiency, safety and economic fields, explain how setup time, reported discomfort and cost per assessment will be checked. No before/after percentage is available. [WHO background on movement and osteoarthritis](https://www.who.int/news-room/fact-sheets/detail/osteoarthritis)

## Page 03. Slide 2 — Working Hardware Architecture

**On-slide copy**

| Mechanical system | Electronics and power | Firmware and control |
|---|---|---|
| Same-side thigh and shank straps, one insole | Two XIAO Sense boards, each with a six-axis IMU | v1.2 samples each pod at 100 Hz |
| Custom single-sided shank carrier, 47 × 28 mm | Four insole signals, six-wire harness, 3.3 V dividers | Two BLE streams feed live packets, JSON and plots |
| Strap-on enclosure design | USB-C bench power | Operator checks calibration before a walking trial |

**Image prompt.** Keep the three template headings. Let the images carry the hardware explanation. Put a single instrumented leg under “Mechanical”; place the **actual Rev A copper plot** or team board photo under “Electronics”; put a small laptop frame under “Firmware”. Link the insole to the shank with a **solid cable**, then draw one BLE arrow per pod to the laptop. If room permits, a side-view camera sends video directly to the same laptop. Follow the KiCad-to-hardware pairing on Round 2 pages 8–10. Caption the PCB image **“Rev A copper layout”**. [Slide reference](template-pages/page-03.png) · [Copper-side plot](evidence/shank-pcb-copper-side.png) · [Enclosure CAD](evidence/enclosures-cad.png) · [Component-side fit drawing](evidence/shank-carrier-fit.svg)

**Illustrator’s wiring key.** Heel A0/D0, inner ball behind the big toe A1/D1, outer ball behind the little toe A2/D2, big-toe pad A3/D3. Each site has its own resistor **in the insole**. The common 3V3 feed and common ground return make six wires in total. Four signal wires and 3V3 use the five-position J1 header. The sixth goes to XIAO GND. The carrier resistor footprints are unpopulated in this build. The assembly is passive and has no actuator. Physical pod mass and battery endurance await measurement. Show only the selected foot from the placement guide. [Four-site placement guide](../KneeSense-Hardware-Test/01_hardware/fsr-placement.png) · [As-built pinout and firmware](../KneeSense-Hardware-Test/README.md)

**Signal flow for the illustrator.** This drawing gives the connections for the slide. The decision applies to paired wearable knee measures. The camera-only report and externally timed walk have their own evidence requirements.

```mermaid
flowchart LR
    I[Four insole pads] -->|Six wires| S[Shank pod]
    S -->|BLE| L[Laptop]
    T[Thigh pod] -->|BLE| L
    C[Optional side-view camera] -->|Video| L
    L --> Q{Clocks and calibration pass?}
    Q -->|Yes| R[Knee movement report]
    Q -->|Repeat| H[Show failed check and keep raw data]
```

## Page 04. Slide 3 — Test Bench Setup & Methodology

**On-slide copy**

- **Physical bench:** Two powered pods, wired insole and one laptop. Record for 60 s.
- **Inputs:** Rotate each pod separately. Press and release each pad in turn.
- **Outputs:** Samples per second, sequence gaps, firmware flags and four ADC traces.
- **Clock check:** Secure both pods to one rigid mount. Record shared taps at the start and end of a 140 s run.

**Image prompt.** Keep the two method blocks on the left and give the right half to **[TEAM PHOTO: two pods, insole and laptop on the test bench]**. Add a short caption identifying the actual lab once confirmed. A narrow lower strip can show “Press pad”, “Read shank”, “Inspect trace”. Use a real screenshot for the last step or the measured gyro excerpt with the caption “Pod motion on the bench”. [Slide reference](template-pages/page-04.png) · [Recorded bench plot](evidence/bench-01-gyro.png)

**Speaker cue.** The planned angle reference uses 0°, 30°, 60°, 90° and 120°, three goniometer holds each. For walking, use a fixed perpendicular side view, preferably 60 fps, with A at the hip, B at the knee and C at the ankle. The bend estimate is 0° when straight. Where a model estimates these landmarks automatically, an independently placed marker or manual frame review gives a comparison. For a combined walk, match visible start and end contacts to shank impacts on both ends of the clip. The two pod clocks and the camera clock are separate checks. At 60 fps one frame spans about 16.7 ms. [Calibration and camera protocol](../KneeSense-Final/README.md)

## Page 05. Slide 4 — Quantified Test Results

**On-slide copy.** Reproduce the cells exactly. T = thigh, S = shank.

| Performance parameter | Target metric | Measured test result | Variance (%) | Validation status |
|---|---|---|---|---|
| Sampling rate, T / S | 100 Hz ±1% | 100.00 / 100.00 Hz | <0.001% each* | Met in 60 s |
| Estimated sample loss, T / S | <1% per pod | 0.00% / 0.00% | — | Met in 60 s |
| Two-pod alignment error | ≤10 ms | No reliable opening tap triplet | — | Unverified |
| Static knee-angle error | Mean absolute error ≤5° | Rig series pending | — | Pending |

**Takeaway:** Two radios delivered **12,024 samples** in the bench recording. Knee-angle accuracy still needs a reference test.

**Image prompt.** Use the official five-column results table at full width with four rows. Use green only on the two qualified 60 s results. Put “Unverified” in amber and “Pending” in gray. Keep the takeaway and one small footnote. Fit exact text directly in PowerPoint if a symbol or decimal renders incorrectly. The real plot is available for the methods or demo slide. [Results-slide reference](template-pages/page-05.png)

**Footnote:** *Absolute departure from 100 Hz using unrounded rates. Dashes indicate a threshold or an unavailable measurement. The 10-minute transport qualification remains open.*

**Evidence for the presenter.** The physical recording `BENCH_01` contains 6,024 thigh and 6,000 shank rows. Native clock rates are 99.999221 and 99.999608 Hz. Rate = (sample count − 1) / device-clock span in seconds. Both pods had zero estimated missing samples, zero invalid records and zero firmware-flagged packets. Transport passed. The guided response report was inconclusive, including a missing final toe-release interval. In the separate `SYNC_01` recording, 14,040 thigh and 14,008 shank samples arrived, but the opening thigh tap group was indistinct. The fitting code returned no residual. `BENCH_03` and `SYNC_02` had zero samples and supply no successful repeats. Use the project’s `data/BENCH_01/bench_summary.json`, `hardware_results.json`, per-pod CSVs and `data/SYNC_01/quality.json` to check new results. A synthetic zero-lag fixture is a software check. Keep it out of this table.

## Page 06. Slide 5 — Working Prototype Demonstration

**On-slide copy**

- **Watch the KneeSense bench demonstration** [TEAM VIDEO LINK]
- **0:00–0:35** Show the two pods, insole and laptop. Start capture.
- **0:35–1:20** Rotate a pod, press the heel and show its live channel.
- **1:20–2:25** Open the packet inspector, then the quality result. Show the camera workflow if footage is ready.
- **Test environment:** Controlled bench demonstration.

**Image prompt.** Use a real frame from the final video in the large left player area, ideally with the operator’s hand on the pad and the live trace on the same screen. Where the video is missing, leave **[TEAM VIDEO STILL: hand pressing heel beside live A0]**. Keep the running order at right. Add a simple play symbol. The PowerPoint author should place a clickable hyperlink over the poster after insertion. [Demo-slide reference](template-pages/page-06.png) · [Actual workstation calibration screen](evidence/calibration-screen.png)

**Producer’s note.** Those times are a proposed edit. Replace them with the exported video’s actual timestamps. The Stage 3 email recorded by the team caps the main video at **2 min 30 s**. Aim for 2:25. The generic template and competition site illustrate three minutes. For a combined wearable/camera segment, label a separate example clip as a separate recording, or show a verified common-cue fit from the same trial. For a camera-only segment, use an authorized side-view clip and original app overlay. An honest “repeat recording” screen can demonstrate the quality check. [Organizer’s stage overview](https://www.vishwakarma-awards.org/) · [Camera and wearable workflow](../KneeSense-Final/README.md)

## Page 07. Slide 6 — Integrated Safety & Fail-Safes

**On-slide copy**

| Physical guarding | Electrical protection | Firmware and software |
|---|---|---|
| Rounded strap-on case design and cable strain relief | 3.3 V insole inputs. Disconnect power before changing leads. | Flags identify late sampling, IMU read faults and buffer overflow. |
| Check strap fit and cable clearance before a worn trial. | Use secured protected packs for worn trials. Charge off-body. | Poor clock alignment withholds paired-pod knee angles. |

**Image prompt.** Preserve the three columns. Give each one a specific visual: a leader pointing to the shank cable exit on the CAD, the 3V3/signal/GND divider, and a short decision branch “Clock check passes?” with “Compute angle” and “Repeat test”. Label the case **“CAD design”**. A real screenshot of a withheld result is ideal in the third column. [Safety-slide reference](template-pages/page-07.png) · [Actual release firmware](../KneeSense-Hardware-Test/firmware/KneeSense_Pod/KneeSense_Pod.ino)

**Speaker cue.** USB-C is a bench power source. Inspect the assembled unit for exposed contacts, a pinched battery or a snagging cable. Stop a volunteer trial for pain, dizziness or discomfort. The template’s motor emergency stop, thermal trip and watchdog figures are examples for a different machine. Electrical certification and worn-use safety outcomes have no signed result in this handoff.

## Page 08. Mandatory — Your Maker Journey

**On-slide copy**

- **Fabrication:** [TEAM PHOTO: Stage 3 carrier or case being fabricated] · [TEAM PHOTO: team member soldering the six-wire insole harness]
- **Live test bench:** [UNEDITED 30–60 S VIDEO LINK] · [ACTUAL INSTITUTE AND LAB]
- **Build log:** 11 Dec — measurement definitions and BLE handoff. 12 Dec — Rev A carrier and case design checks. 13 Dec — paired firmware and a recorded two-pod bench run.
- **Team:** VK26-IITI-HT-0186 · [REGISTERED INSTITUTE]
- **Authenticity:** [TEAM LAB PHOTO WITH ID/DATE CARD] · [TEAM VERIFIES SIGN-OFF]

**Image prompt.** Follow the special Maker Journey layout exactly. Left: two generous photo frames and one-line captions. Centre: unedited bench-video thumbnail. Right: three dated entries and one engineering change. Bottom: keep the original sign-off strip. Use the documentary framing from Round 2 page 11. Reserve empty frames until the team adds **post-Stage 2** originals. [Mandatory-page reference](template-pages/page-08.png)

**What to film.** One uninterrupted 30–60 s take can show the physical kit, power-up, a hand pressing the heel, the corresponding ADC change and the recording on the laptop. Capture the team and date card. Show a quality warning only if it actually occurs. Keep the edited main demo and the continuous proof clip as separately identifiable links. The team must verify the template’s statement about who physically assembled, wired and tested the prototype, where and when, before signing it. Place unredacted IDs or identifiable volunteer material only in the authorized submission channel. IIT Indore is the theme mentor and does not establish the team’s registered institute.

## Page 09. Slide 7 — Technical Obstacles & Iterations

**On-slide copy**

| Obstacle encountered | Change applied | What the repeat showed |
|---|---|---|
| The first guided run missed the final toe-release interval. | Close the last cue before Bluetooth teardown. | Two later bench records had complete cue coverage. |
| Three pads stayed at zero during a hand test. | Show all four pins once a second and preserve window minima and maxima. | Heel responded. A1–A3 still require individual signal swaps. |

**Image prompt.** Use the template’s two challenge panels. For the first, draw a short timing strip showing the last cue closing before “Disconnect”. For the second, show the measured heel response beside three **“Check lead”** labels. The user reported roughly 1,800 to 3,700 ADC counts on A0. Label those figures “operator observation” if included. Use **[TEAM SCREENSHOT: four-channel shank terminal]** where the actual table belongs. Green describes a verified fix, amber the unresolved pads. [Iterations-slide reference](template-pages/page-09.png) · [Shank terminal and troubleshooting guide](../KneeSense-Hardware-Test/README.md)

**Speaker cue.** Complete cue coverage means the recording contains the prompted intervals. The shank’s isolated rotation and the individual pad checks remained under review in those later bench records. To trace a flat channel, power down, exchange only its signal lead with the known heel signal, restore power and press each pad separately. Record whether the fault follows the pad or remains on the input pin. Its cause is still open.

## Page 10. Slide 8 — Roadmap to Grand Finale

**On-slide copy**

| Weeks 1–2 | Weeks 3–4 | Weeks 5–6 |
|---|---|---|
| Verify four independent pad responses. Repeat rigid-mount clock tests. | Validate knee angles against the goniometer. Compare timed 10 m walks with side-view video. | Measure runtime, pod mass and repeatability. Rehearse a live session and export both reports. |

**Finale target:** Show the physical kit, one reference-checked walking session and a readable report with its quality checks.

**Image prompt.** Build a left-to-right three-step roadmap using the template’s week labels. Put a small, concrete exhibit under each phase: labeled connector, angle jig and walkway, then the two report thumbnails. Label the entire row “Planned”. Use the originals when available and simple line drawings for future equipment. [Roadmap reference](template-pages/page-10.png)

**Acceptance targets for speaker notes.** Run three rigid-mount trials with worst tap residual ≤10 ms and independent rotation lag magnitude ≤10 ms. Complete the 15 rig holds with mean absolute error ≤5°. For the first two volunteers, retain the three pass speeds per person, valid stride counts and reference differences. Track within-person spread. Later checks include ≥4 h battery runtime, <50 g per pod, and four responsive pads after 200 steps. These values are test targets. A later research phase would require clinically labelled cohorts and independent validation to assess OA-related claims.

## Page 11. Slide 9 — Scalability & Post-Competition

**On-slide copy**

- **Maintenance:** Replaceable insole harness and separate pod enclosures.
- **Materials:** Single-sided shank carrier. Measure material use and battery replacement interval in the next build.
- **Cost reference:** Two Sense modules at listed retail prices total **₹3,190 before GST**. Full cost per kit at 100 units awaits supplier quotes.
- **Post-award:** Explore a rehabilitation pilot. Confirm an IP and licensing route with the team.

**Image prompt.** Keep sustainability on the left and commercialization on the right. On the left, draw a small exploded line diagram of the removable insole, carrier and case. On the right, make a two-line cost table “Two modules, retail” and “Complete kit, 100-unit quote”. Show **Pending** in the second row. Use one small line for IP and pilot planning. [Scalability reference](template-pages/page-11.png)

**Cost basis and follow-up.** Evelta lists the original XIAO Sense (MPN 102010469) at ₹1,595 each excluding GST. The two-board subtotal is 2 × ₹1,595 as checked on 13 Dec 2026. To cost 100 complete working kits, request quotes for 200 boards, 400 FSRs, 100 shank carriers and harnesses, two enclosures per kit, mounts, power, assembly, test and allowance for rework. Divide the quoted build cost by the number of deliverable kits and state the GST basis. The retail subtotal excludes those costs. Patent filing, a commercial partner, price savings and an incubator commitment need team confirmation. [Supplier price and bulk-quote option](https://evelta.com/seeed-studio-xiao-nrf52840-sense-xiao-ble-sense/)

## Page 12. Image Sources

**On-slide copy.** Keep only the entries that correspond to visuals actually used. Substitute the actual date and contributor for bracketed media credits.

| Visual | Credit to display |
|---|---|
| Stage 3 assembly, lab and demo stills | KneeSense team · [photographer] · [date] |
| Shank layout and enclosure views | KneeSense Rev A design files · 12 Dec 2026 · enclosure adapted from Saddle 1.2 |
| Physical bench plot | KneeSense team · BENCH_01 · 13 Dec 2026 |
| Workstation and marker overlay | KneeSense Round 3 application · team screen capture · camera model credited in notes |
| Commissioned concept diagram, if used | Team illustration · AI-assisted if applicable |

**Image prompt.** Keep the official credits page. Use a small thumbnail from each final exhibit on the left and a short, identifiable credit on the right. Replace the template workshop and machine-photo credits once those example pictures are removed. Keep source links clickable in PowerPoint. Credit the official template separately for its layout. [Credits-page reference](template-pages/page-12.png) · [Pose model, license and measurement references](../KneeSense-Final/backend/models/NOTICE.md)

### Asset and evidence checklist for the teammate

| Ready to use | What it establishes |
|---|---|
| [Shank Rev A copper-side plot](evidence/shank-pcb-copper-side.png) and [component-side fit drawing](evidence/shank-carrier-fit.svg) | The plot uses the team’s KiCad bottom-copper Gerber, actual drill file and edge cuts. The fit drawing gives the opposite view for orientation. Both are design evidence. |
| [Thigh and shank enclosure views](evidence/enclosures-cad.png) | Team CAD review showing the strap rails, shank cable exit and carrier. A physical build needs its own photo. |
| [Two-pod bench graph](evidence/bench-01-gyro.png) | Actual gyroscope Y counts from the two BENCH_01 CSVs. Each panel starts at that pod’s first sample. The x-axes do not certify cross-pod clock agreement. |
| [Calibration screen](evidence/calibration-screen.png) | A screenshot of the released operator app in an empty local workspace. It shows the workflow and the uncalibrated state. |
| [Released application](../KneeSense-Final/) and [hardware kit](../KneeSense-Hardware-Test/) | The pre-test flow, packet decoder, sensor mapping, both firmware images, local reports and optional camera pipeline. |

**Collect from the team:** a full kit photo; component and copper-side shots of the **actual** board; the insole top and its six-wire junction; a dated workshop photo; a live terminal or packet screenshot; an authorized camera overlay with A/B/C if used; the two real video URLs; the registered institute; and the verified team sign-off. The main video and unedited clip must play for the jury. Test both links from a signed-out browser after adding the PowerPoint hyperlinks. Keep screenshots free of participant details, device addresses and credentials.

**Final visual check:** Read each slide at presentation size. Can a judge identify which part the team built, which measurement came from a physical test, and which test comes next? Verify every pin, unit, decimal, status and video time against this file or a newer signed team result. Replace temporary asset frames on the submission copy. Keep an honest evidence gap visible when the required measurement is still open.
