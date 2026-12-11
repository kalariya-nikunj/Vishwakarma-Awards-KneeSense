# KneeSense — Algorithms, Signal Processing & Mathematical Formulation

**Project:** KneeSense — A Portable System for Knee-Movement Assessment and Longitudinal Monitoring Research (`VK26-IITI-HT-0186`)

---

## 1. Multi-Device Clock Synchronization (`src/engine/sync.ts`)
Each Seeed XIAO nRF52840 Sense node reports an internal hardware millisecond clock ($t_{\text{dev}}$) alongside host reception time ($t_{\text{host}}$). Because BLE notifications arrive in bursts and nodes boot independently, each stream is mapped onto a unified host timebase using linear offset and crystal-drift regression:

$$t_{\text{sync}}(i) = \beta_0 + \beta_1 \cdot \bigl(t_{\text{dev}}(i) - t_{\text{dev}}(0)\bigr)$$

where $\beta_1$ is bounded to physical oscillator tolerance ($\pm 5000\text{ ppm}$). Duplicate device timestamps are discarded prior to regression. All active IMU and FSR channels are linearly interpolated onto a common $50\text{ Hz}$ grid across the overlapping interval $[\max_k t_{\text{start},k}, \min_k t_{\text{end},k}]$.

---

## 2. Six-Axis IMU Orientation & Calibration (`src/engine/quaternion.ts`, `src/engine/kinematics.ts`)
Because the Seeed XIAO nRF52840 Sense provides a 6-axis IMU (3-axis accelerometer + 3-axis gyroscope without magnetometer), orientation is computed via a **6-axis Mahony / Madgwick IMU-mode complementary filter**:

- **Stationary Gyroscope Bias Removal:** Mean angular velocity $\bar{\omega} = \frac{1}{N}\sum_{i=1}^N \omega_i$ is subtracted from subsequent readings. Calibration is rejected automatically if stationary angular-velocity standard deviation exceeds $6.5^\circ/\text{s}$ or gravity magnitude deviates outside $[6.0, 14.0]\text{ m/s}^2$.
- **Gravity-Anchored Pitch/Roll & Impact Gating:** Accelerometer feedback gain is attenuated when $|\|a\| - 9.80665| / 9.80665 > 0.40$ to prevent heel-strike impacts from tilting estimated segment pitch.
- **Explicit 6-Axis Limitation:** Without a magnetometer, heading/yaw around the vertical gravity vector is subject to gyroscope integration drift. Sagittal flexion remains gravity-anchored.

### Relative Knee Flexion Angle (Swing-Twist Decomposition)
For each uniquely assigned thigh–shank pair, independent Euler subtraction is explicitly avoided. Instead, the relative quaternion between thigh ($q_T$) and shank ($q_S$) is corrected by the calibrated neutral standing relative quaternion ($q_{\text{ref}}$):

$$q_{\text{rel}} = q_T^{-1} \otimes q_S, \qquad q_{\text{knee}} = q_{\text{ref}}^{-1} \otimes q_{\text{rel}}$$

The signed knee flexion angle $\theta_{\text{knee}}$ around the calibrated anatomical hinge unit axis $\hat{u}$ is extracted by swing-twist decomposition:

$$q_{\text{twist}} = \text{normalize}\!\bigl(q_w,\; (\vec{q}_v \cdot \hat{u})\,\hat{u}\bigr), \qquad \theta_{\text{knee}} = 2\,\text{atan2}\!\bigl(\vec{q}_{\text{twist},v} \cdot \hat{u},\; q_{\text{twist},w}\bigr)$$

Derived leg parameters:
- **Range of Motion (ROM):** $\text{ROM} = \max(\theta_{\text{knee}}) - \min(\theta_{\text{knee}})$
- **Cycle Variability (CV):** $\text{CV}\% = (\text{SD}_{\text{peak}} / \text{Mean}_{\text{peak}}) \times 100$

---

## 3. Signal Conditioning Filters (`src/engine/filters.ts`)
- **Zero-Phase 2nd-Order Butterworth Bandpass ($0.3\text{–}5.0\text{ Hz}$):** Forward-backward (`filtfilt`) biquad cascade used on shank angular velocity to isolate walking cadence while suppressing baseline drift and impact noise without introducing phase lag.
- **Adaptive Weighted Sliding Filter (Plantar FSR):** Adjusts neighbor smoothing weights inversely to the normalized local signal gradient:

$$w_{\text{neighbor}} = \frac{1}{1 + \left(\alpha \cdot \frac{\Delta s_{\text{local}}}{\Delta s_{\text{ref}}}\right)^2}$$

During steady contact or unloaded swing, smoothing increases; during sharp heel-contact or push-off transitions, neighbor weights collapse toward zero to preserve peak load and event timing.

---

## 4. Gait Event Detection & Spatiotemporal Parameters (`src/engine/gait.ts`)
- **Full 5-Event Stance Model (IFC, IMC, IFFC, HO, LFC):** Activated **only** when distinct heel and forefoot FSR channels are physically configured and active on the same foot. Computes stance sub-phases:
  - $T_{\text{ICP}} = t_{\text{IMC}} - t_{\text{IFC}}$
  - $T_{\text{FFCP}} = t_{\text{IFFC}} - t_{\text{IMC}}$
  - $T_{\text{FFP}} = t_{\text{HO}} - t_{\text{IFFC}}$
  - $T_{\text{FFPOP}} = t_{\text{LFC}} - t_{\text{HO}}$
- **Reduced 2-Event Model (IC, TO):** Used automatically when fewer FSR regions or IMU-only shank angular velocity are active; sub-phases are withheld rather than fabricated.
- **Refractory-Gated Cadence:** $\text{Cadence} = \frac{N_{\text{valid steps}}}{T_{\text{minutes}}}$ (steps/min).
- **Stance & Swing:** $T_{\text{stance}} = t_{\text{LFC}} - t_{\text{IFC}}$, $T_{\text{swing}} = t_{\text{IFC},n+1} - t_{\text{LFC},n}$.
- **Walking Speed & Step/Stride Length:** Reference-validated strictly when a measured walkway distance $D_{\text{ref}}$ is entered ($v = D_{\text{ref}} / T_{\text{walk}}$). Double integration of thigh/shank acceleration is intentionally not presented as validated distance; an optional proxy is isolated and tagged `Experimental (unvalidated)`.

---

## 5. FSR Calibration & Kinetic Metrics (`src/engine/pressure.ts`)
- **Regression Model:** Sensor-specific linear ($F = aV + b$) or quadratic ($F = aV^2 + bV + c$) ordinary least-squares fit on repeated reference loads (N), outputting $R^2$, Adjusted $R^2$, RMSE (N), and repeat-trial hysteresis %.
- **Pressure (kPa):** Computed via $P_{\text{kPa}} = (F_{\text{N}} / A_{\text{cm}^2}) \times 10$ **only** when valid contact area $A_{\text{cm}^2}$ and force calibration exist.
- **Trapezoidal Force Impulse:** $I = \sum_{k=1}^{N-1} \frac{F_k + F_{k+1}}{2}\,\Delta t$ ($\text{N}\cdot\text{s}$).
- **Relative Channel Contribution:** $\text{Share}_j\% = \frac{I_j}{\sum_m I_m} \times 100$ (computed across calibrated N·s only when all channels share compatible load calibration).

---

## 6. Reference Validation Statistics (`src/engine/validation.ts`)
For paired reference ($r_i$) and estimated ($e_i$) angles ($d_i = e_i - r_i$):
- $\text{MAE} = \frac{1}{N}\sum |d_i|$, $\quad \text{RMSE} = \sqrt{\frac{1}{N}\sum d_i^2}$
- $\text{Mean Bias} = \bar{d}$, $\quad \text{Bland–Altman 95\% LoA} = \bar{d} \pm 1.96\,s_d$
