import type { Quaternion, Vector3 } from '../types/kneesense';

export const IDENTITY_QUAT: Quaternion = { w: 1, x: 0, y: 0, z: 0 };

export function quatNormalize(q: Quaternion): Quaternion {
  const norm = Math.hypot(q.w, q.x, q.y, q.z);
  if (!Number.isFinite(norm) || norm < 1e-12) {
    return { ...IDENTITY_QUAT };
  }
  return { w: q.w / norm, x: q.x / norm, y: q.y / norm, z: q.z / norm };
}

export function quatConjugate(q: Quaternion): Quaternion {
  return { w: q.w, x: -q.x, y: -q.y, z: -q.z };
}

export function quatInverse(q: Quaternion): Quaternion {
  const normSq = q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z;
  if (!Number.isFinite(normSq) || normSq < 1e-12) {
    return { ...IDENTITY_QUAT };
  }
  return {
    w: q.w / normSq,
    x: -q.x / normSq,
    y: -q.y / normSq,
    z: -q.z / normSq
  };
}

export function quatMultiply(a: Quaternion, b: Quaternion): Quaternion {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w
  };
}

export function quatFromAxisAngle(axis: Vector3, angleRad: number): Quaternion {
  const n = Math.hypot(axis.x, axis.y, axis.z);
  if (n < 1e-12) return { ...IDENTITY_QUAT };
  const half = angleRad * 0.5;
  const s = Math.sin(half) / n;
  return quatNormalize({
    w: Math.cos(half),
    x: axis.x * s,
    y: axis.y * s,
    z: axis.z * s
  });
}

export function quatRotateVector(q: Quaternion, v: Vector3): Vector3 {
  const qv: Quaternion = { w: 0, x: v.x, y: v.y, z: v.z };
  const res = quatMultiply(quatMultiply(q, qv), quatConjugate(q));
  return { x: res.x, y: res.y, z: res.z };
}

export function vecNormalize(v: Vector3): Vector3 {
  const n = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(n) || n < 1e-12) return { x: 0, y: 0, z: 1 };
  return { x: v.x / n, y: v.y / n, z: v.z / n };
}

export function vecDot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function vecCross(a: Vector3, b: Vector3): Vector3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x
  };
}

/**
 * Extract signed rotation angle (radians) around a unit hinge axis via swing-twist decomposition.
 * Avoids Euler gimbal lock and independent Euler subtraction artifacts.
 */
export function extractTwistAngleRad(qRel: Quaternion, hingeAxis: Vector3): number {
  const q = quatNormalize(qRel);
  const axis = vecNormalize(hingeAxis);
  const proj = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  const twist = quatNormalize({
    w: q.w,
    x: axis.x * proj,
    y: axis.y * proj,
    z: axis.z * proj
  });
  const sinHalf = twist.x * axis.x + twist.y * axis.y + twist.z * axis.z;
  let angle = 2 * Math.atan2(sinHalf, twist.w);
  // Wrap into [-pi, pi]
  while (angle > Math.PI) angle -= 2 * Math.PI;
  while (angle < -Math.PI) angle += 2 * Math.PI;
  return angle;
}

/**
 * Compute sagittal pitch angle (deg) from a segment quaternion relative to vertical gravity.
 */
export function quaternionToPitchDeg(q: Quaternion): number {
  const nq = quatNormalize(q);
  const sinp = 2 * (nq.w * nq.y - nq.z * nq.x);
  const clamped = Math.max(-1, Math.min(1, sinp));
  return (Math.asin(clamped) * 180) / Math.PI;
}

/**
 * Six-axis IMU orientation estimator (Mahony complementary filter, IMU-only mode).
 * Explicitly uses ONLY 3-axis accelerometer and 3-axis gyroscope; does NOT claim magnetometer heading correction.
 * Gravity vector anchors pitch and roll; heading/yaw remains subject to gyro integration drift over time.
 */
export class SixAxisImuFilter {
  private q: Quaternion;
  private integralError: Vector3 = { x: 0, y: 0, z: 0 };
  private readonly kp: number;
  private readonly ki: number;
  private readonly mode: 'mahony_6axis' | 'madgwick_6axis';
  private readonly beta: number;

  constructor(options?: {
    mode?: 'mahony_6axis' | 'madgwick_6axis';
    kp?: number;
    ki?: number;
    beta?: number;
    initialQuaternion?: Quaternion;
  }) {
    this.mode = options?.mode ?? 'mahony_6axis';
    this.kp = options?.kp ?? 1.4;
    this.ki = options?.ki ?? 0.02;
    this.beta = options?.beta ?? 0.06;
    this.q = quatNormalize(options?.initialQuaternion ?? IDENTITY_QUAT);
  }

  /**
   * Align initial orientation pitch/roll to a static accelerometer gravity measurement.
   */
  public alignToGravity(ax: number, ay: number, az: number): Quaternion {
    const aNorm = Math.hypot(ax, ay, az);
    if (aNorm < 1e-6) return this.getQuaternion();
    const gx = ax / aNorm;
    const gy = ay / aNorm;
    const gz = az / aNorm;
    // Rotate measured gravity vector onto world +Z (0, 0, 1)
    const target: Vector3 = { x: 0, y: 0, z: 1 };
    const dot = gx * target.x + gy * target.y + gz * target.z;
    if (dot > 0.999999) {
      this.q = { ...IDENTITY_QUAT };
    } else if (dot < -0.999999) {
      this.q = { w: 0, x: 1, y: 0, z: 0 };
    } else {
      const cross = vecCross({ x: gx, y: gy, z: gz }, target);
      this.q = quatNormalize({
        w: 1 + dot,
        x: cross.x,
        y: cross.y,
        z: cross.z
      });
    }
    this.integralError = { x: 0, y: 0, z: 0 };
    return this.getQuaternion();
  }

  /**
   * Update filter with one sample.
   * @param ax, ay, az Accelerometer in m/s^2 (or g; normalized internally for gravity direction)
   * @param gxDps, gyDps, gzDps Gyroscope in deg/s
   * @param dt Step duration in seconds
   */
  public update(
    ax: number,
    ay: number,
    az: number,
    gxDps: number,
    gyDps: number,
    gzDps: number,
    dt: number
  ): Quaternion {
    if (!Number.isFinite(dt) || dt <= 0 || dt > 0.5) {
      return this.getQuaternion();
    }

    const deg2rad = Math.PI / 180;
    let gx = gxDps * deg2rad;
    let gy = gyDps * deg2rad;
    let gz = gzDps * deg2rad;

    const aNorm = Math.hypot(ax, ay, az);

    if (this.mode === 'madgwick_6axis') {
      return this.updateMadgwick(ax, ay, az, aNorm, gx, gy, gz, dt);
    }

    // Mahony 6-axis IMU update
    // Apply accelerometer gravity feedback only when acceleration magnitude is near 1g (gating dynamic impacts)
    if (aNorm > 1e-3) {
      const invNorm = 1 / aNorm;
      const nax = ax * invNorm;
      const nay = ay * invNorm;
      const naz = az * invNorm;

      // Estimated gravity direction in sensor frame (third column of R^T)
      const { w: qw, x: qx, y: qy, z: qz } = this.q;
      const vx = 2 * (qx * qz - qw * qy);
      const vy = 2 * (qw * qx + qy * qz);
      const vz = qw * qw - qx * qx - qy * qy + qz * qz;

      // Adaptive weight: down-weight accel correction during high linear acceleration shocks
      const accelDeviation = Math.abs(aNorm - 9.80665) / 9.80665;
      const gainScale = accelDeviation > 0.4 ? 0.25 : 1.0;

      const ex = nay * vz - naz * vy;
      const ey = naz * vx - nax * vz;
      const ez = nax * vy - nay * vx;

      if (this.ki > 0) {
        this.integralError.x += this.ki * gainScale * ex * dt;
        this.integralError.y += this.ki * gainScale * ey * dt;
        this.integralError.z += this.ki * gainScale * ez * dt;
        gx += this.integralError.x;
        gy += this.integralError.y;
        gz += this.integralError.z;
      }

      gx += this.kp * gainScale * ex;
      gy += this.kp * gainScale * ey;
      gz += this.kp * gainScale * ez;
    }

    const { w: qw, x: qx, y: qy, z: qz } = this.q;
    const halfDt = 0.5 * dt;
    this.q = quatNormalize({
      w: qw + (-qx * gx - qy * gy - qz * gz) * halfDt,
      x: qx + (qw * gx + qy * gz - qz * gy) * halfDt,
      y: qy + (qw * gy - qx * gz + qz * gx) * halfDt,
      z: qz + (qw * gz + qx * gy - qy * gx) * halfDt
    });

    return this.getQuaternion();
  }

  private updateMadgwick(
    ax: number,
    ay: number,
    az: number,
    aNorm: number,
    gx: number,
    gy: number,
    gz: number,
    dt: number
  ): Quaternion {
    const { w: q0, x: q1, y: q2, z: q3 } = this.q;
    let qDot1 = 0.5 * (-q1 * gx - q2 * gy - q3 * gz);
    let qDot2 = 0.5 * (q0 * gx + q2 * gz - q3 * gy);
    let qDot3 = 0.5 * (q0 * gy - q1 * gz + q3 * gx);
    let qDot4 = 0.5 * (q0 * gz + q1 * gy - q2 * gx);

    if (aNorm > 1e-3) {
      const invA = 1 / aNorm;
      const nax = ax * invA;
      const nay = ay * invA;
      const naz = az * invA;

      const f1 = 2 * (q1 * q3 - q0 * q2) - nax;
      const f2 = 2 * (q0 * q1 + q2 * q3) - nay;
      const f3 = 2 * (0.5 - q1 * q1 - q2 * q2) - naz;

      let s0 = -2 * q2 * f1 + 2 * q1 * f2;
      let s1 = 2 * q3 * f1 + 2 * q0 * f2 - 4 * q1 * f3;
      let s2 = -2 * q0 * f1 + 2 * q3 * f2 - 4 * q2 * f3;
      let s3 = 2 * q1 * f1 + 2 * q2 * f2;

      const sNorm = Math.hypot(s0, s1, s2, s3);
      if (sNorm > 1e-12) {
        s0 /= sNorm;
        s1 /= sNorm;
        s2 /= sNorm;
        s3 /= sNorm;
        qDot1 -= this.beta * s0;
        qDot2 -= this.beta * s1;
        qDot3 -= this.beta * s2;
        qDot4 -= this.beta * s3;
      }
    }

    this.q = quatNormalize({
      w: q0 + qDot1 * dt,
      x: q1 + qDot2 * dt,
      y: q2 + qDot3 * dt,
      z: q3 + qDot4 * dt
    });
    return this.getQuaternion();
  }

  public getQuaternion(): Quaternion {
    return { ...this.q };
  }
}
