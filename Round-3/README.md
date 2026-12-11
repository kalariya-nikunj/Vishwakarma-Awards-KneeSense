# KneeSense — Portable Knee-Movement Assessment & Gait Research Platform

**Application ID:** `VK26-IITI-HT-0186`  
**Scope:** Research and biomechanical movement assessment platform (not a clinically approved diagnostic device).

KneeSense transforms wearable multi-IMU (Seeed XIAO nRF52840 Sense) and configurable plantar FSR sensor data into synchronized 6-axis relative knee kinematics, dual-mode gait analysis, plantar load metrics, six-stage signal quality gates, and within-subject longitudinal research insights — running completely offline on a Windows laptop.

---

## Folder Structure

```text
├── server.ts                            # Local Express + WebSocket + Vite offline server (port 3000)
├── start_kneesense.bat                  # One-click Windows offline startup script
├── data/                                # Auto-created local SQLite DB (kneesense.db) & raw BLE backups
├── python_bridge/
│   ├── kneesense_ble_bridge.py          # Local Bleak multi-IMU BLE acquisition bridge
│   └── requirements.txt
├── src/
│   ├── types/kneesense.ts               # Strict TypeScript domain models & scientific glossary
│   ├── engine/
│   │   ├── quaternion.ts                # Quaternion math, swing-twist flexion, 6-axis Mahony/Madgwick
│   │   ├── filters.ts                   # Zero-phase Butterworth bandpass & adaptive FSR sliding filter
│   │   ├── sync.ts                      # Multi-node clock offset/drift sync & uniform resampling
│   │   ├── kinematics.ts                # Stationary calibration, pair guard & bilateral knee ROM
│   │   ├── gait.ts                      # Full 5-event FSR vs Reduced 2-event gait & cadence engine
│   │   ├── pressure.ts                  # Per-channel FSR regression calibration & trapezoidal impulse
│   │   ├── qualityGates.ts              # 6-stage quality gates (COMPLETE / REPEAT_REQUIRED / WITHHELD)
│   │   ├── insights.ts                  # Transparent within-subject & bilateral research insights
│   │   ├── csvParser.ts                 # KneeSense 2-node & 4-node CSV parser + synthetic generator
│   │   ├── validation.ts                # MAE, RMSE, Bland-Altman 95% LoA & gait/FSR benchmark suite
│   │   └── pipeline.ts                  # End-to-end deterministic session pipeline
│   ├── server/db.ts                     # Local SQLite persistence (raw CSV preserved separately)
│   ├── components/ScientificUi.tsx      # Tooltips, quality labels, sagittal limb model & foot FSR map
│   └── pages/                           # All 7 dashboard views (Overview, Live, Knee, Gait, Pressure, History, Setup)
├── tests/engine.test.ts                 # Automated Vitest scientific & persistence test suite
└── docs/
    ├── ALGORITHMS_AND_FORMULAS.md       # Equations & signal-processing specifications
    └── AUDIT_AND_VALIDATION_REPORT.md   # Audit & honest verified-vs-unvalidated matrix
```

---

## Windows Offline Installation & Startup

### Prerequisites
- **Node.js 20 LTS or 22 LTS** (includes `npm`)
- **Python 3.10+** (only needed when streaming live BLE hardware via `python_bridge`)

### Quick Start (Windows)
1. Double-click **`start_kneesense.bat`**, or run in PowerShell / Command Prompt:
   ```powershell
   npm install
   npm run dev
   ```
2. Open `http://localhost:3000` in your browser. All data is stored locally in `data/kneesense.db` with zero cloud dependencies.

### Run Automated Scientific Tests
```powershell
npm test
```

### Build for Production / Offline Bundle
```powershell
npm run build
npm start
```

---

## Hardware Setup Guide (4× Seeed XIAO nRF52840 Sense + FSR)

1. **Default Anatomical Placement** (editable under **Device & Calibration**):
   - `IMU_1` (`KS_L_THIGH`): Left thigh, lateral/anterior above knee
   - `IMU_2` (`KS_L_SHANK`): Left shank, below knee
   - `IMU_3` (`KS_R_THIGH`): Right thigh, above knee
   - `IMU_4` (`KS_R_SHANK`): Right shank, below knee
   - Legacy 2-node CSV files (`KS_THIGH`, `KS_SHANK`) import automatically via **History & Compare**.
2. **Start the Local BLE Hardware Bridge (Windows):**
   ```powershell
   cd python_bridge
   pip install -r requirements.txt
   python kneesense_ble_bridge.py --server http://localhost:3000
   ```
   Update `DEFAULT_IMU_CHAR_UUID` in `python_bridge/kneesense_ble_bridge.py` to match your XIAO firmware's GATT notification characteristic UUID.
3. **Calibrate Before Recording:**
   - Open **Device & Calibration** → verify unique segment mapping → run the **Stationary Neutral Calibration** while the participant stands still for 2–4 seconds.
   - Configure only physically installed FSR channels and fit sensor-specific reference-load curves on your actual insole surface before interpreting Newtons or kPa.

---

## Video Marker Movement Analysis

The standalone video marker module is in [`kneesense-markers/`](kneesense-markers/). It includes the React analysis page, Python pose/video pipeline, gait calculations, API router, schemas, and teammate setup guide.

To add its package to this Round-3 app from a fresh clone:

```powershell
cd Round-3
npm install ./kneesense-markers
cd kneesense-markers
npm run setup
cd ..
```

Then follow [`TEAMMATE_QUICKSTART.md`](kneesense-markers/TEAMMATE_QUICKSTART.md) to mount the API router and render the page. For standalone use, run `npm run dev` inside `kneesense-markers` and open `http://127.0.0.1:3100`.

**Model redistribution:** the bundled HALPE checkpoint's redistribution terms have not been confirmed. Read [`THIRD_PARTY_NOTICES.md`](kneesense-markers/THIRD_PARTY_NOTICES.md) before redistributing that model in a public repository.
