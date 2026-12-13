import React, { useEffect, useState } from "react";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Footprints,
  Layers3,
  Ruler,
  Save,
  SlidersHorizontal,
} from "lucide-react";
import {
  Action,
  Badge,
  Empty,
  Problem,
  Section,
  api,
  sidPath,
  localDate,
} from "./shared";
import "./review.css";

const steps = [
  [
    "bench",
    "Insole and pod response",
    "60 s",
    "Rotate each pod separately. Press and release each insole site at its cue.",
    Footprints,
  ],
  [
    "sync",
    "Clock agreement",
    "140 s",
    "Fix both pods to one rigid object. Follow the shared tap and rotation cues.",
    Clock3,
  ],
  [
    "rig",
    "Knee-angle reference",
    "200 s",
    "Use the angle rig and an independent goniometer to enable knee-angle measurements.",
    Ruler,
  ],
];
const sites = ["heel", "mt1", "mt5", "toe"];
const labels = ["Heel", "MT1 · inner ball", "MT5 · outer ball", "Big toe"];
const axisKeys = ["accel_sin_axis", "accel_cos_axis", "gyro_axis"];
const axes = ["+x", "-x", "+y", "-y", "+z", "-z"];
const emptyPod = () => ({
  accel_sin_axis: "",
  accel_cos_axis: "",
  gyro_axis: "",
  accel_counts_per_g: "",
  gyro_counts_per_dps: "",
  accel_range_g: 8,
  gyro_range_dps: 2000,
});
const fmt = (v, n = 1) => (Number.isFinite(v) ? v.toFixed(n) : "—");

function RigOutcome({ validation }) {
  if (!validation?.estimators) return null;
  return (
    <div>
      <p>
        <strong>
          {validation.selected_estimator
            ? "Verified estimator: " +
              (validation.estimators[validation.selected_estimator]?.label ||
                validation.selected_estimator)
            : "No angle estimator released for this kit."}
        </strong>
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orientation method</th>
              <th>Mean absolute error</th>
              <th>Measured holds</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(validation.estimators).map(([k, e]) => (
              <tr key={k}>
                <td>{e.label || k}</td>
                <td>{fmt(e.mean_absolute_error_deg, 2)}°</td>
                <td>{e.holds?.length || 0}</td>
                <td>{e.reason || e.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
function RigReview({ id, onDone }) {
  const [form, set] = useState(null),
    [settings, setSettings] = useState({
      thigh: emptyPod(),
      shank: emptyPod(),
    }),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [result, setResult] = useState(null);
  useEffect(() => {
    let keep = true;
    set(null);
    setErr("");
    setResult(null);
    api(sidPath(id, "rig-form"))
      .then((v) => {
        if (keep) {
          set(v);
          if (v.calibration)
            setSettings({
              thigh: v.calibration.thigh,
              shank: v.calibration.shank,
            });
          else setSettings({ thigh: emptyPod(), shank: emptyPod() });
        }
      })
      .catch((e) => keep && setErr(e.message));
    return () => {
      keep = false;
    };
  }, [id]);
  function editPod(p, k, v) {
    setSettings((prev) => ({ ...prev, [p]: { ...prev[p], [k]: v } }));
  }
  function changeWindow(i, k, v) {
    set((prev) => ({
      ...prev,
      windows: prev.windows.map((w, j) =>
        j === i ? { ...w, [k]: v === "" ? null : Number(v) } : w,
      ),
    }));
  }
  async function evaluate() {
    setBusy(true);
    setErr("");
    setResult(null);
    try {
      const calibration = Object.fromEntries(
        Object.entries(settings).map(([p, s]) => [
          p,
          {
            ...s,
            accel_counts_per_g: Number(s.accel_counts_per_g),
            gyro_counts_per_dps: Number(s.gyro_counts_per_dps),
          },
        ]),
      );
      const out = await api(sidPath(id, "rig"), "POST", {
        calibration,
        zero_interval: form.zero_interval,
        windows: form.windows,
      });
      setResult(out);
      await onDone();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="cal-details">
      <summary>Enter goniometer readings and verify axes</summary>
      <Problem message={err} />
      {form && (
        <div className="cal-editor">
          <p>
            Record the rig’s straight reference and review each hold on the
            aligned clock. Use the angle actually read on the goniometer.
          </p>
          <div className="cal-pod-grid">
            {["thigh", "shank"].map((p) => (
              <fieldset key={p}>
                <legend>{p === "thigh" ? "Thigh" : "Shank"} signed axes</legend>
                {axisKeys.map((k, i) => (
                  <label key={k} className="field">
                    {
                      [
                        "Sagittal sine axis",
                        "Sagittal cosine axis",
                        "Flexion gyro axis",
                      ][i]
                    }
                    <select
                      value={settings[p][k]}
                      onChange={(e) => editPod(p, k, e.target.value)}
                    >
                      <option value="">Select from rig</option>
                      {axes.map((a) => (
                        <option key={a}>{a}</option>
                      ))}
                    </select>
                  </label>
                ))}
                {[
                  ["accel_counts_per_g", "Accelerometer counts/g"],
                  ["gyro_counts_per_dps", "Gyroscope counts/(°/s)"],
                ].map(([k, label]) => (
                  <label key={k} className="field">
                    {label}
                    <input
                      type="number"
                      min=".01"
                      step="any"
                      value={settings[p][k]}
                      onChange={(e) => editPod(p, k, e.target.value)}
                    />
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
          <Action
            onClick={() =>
              setSettings((prev) =>
                Object.fromEntries(
                  Object.entries(prev).map(([k, s]) => [
                    k,
                    {
                      ...s,
                      accel_counts_per_g: 1 / 0.000244,
                      gyro_counts_per_dps: 1 / 0.07,
                    },
                  ]),
                ),
              )
            }
          >
            Use nominal v1.2 scales for the rig check
          </Action>
          <div className="ref-pair">
            {["Quiet zero start (s)", "Quiet zero end (s)"].map((l, i) => (
              <label className="field" key={l}>
                {l}
                <input
                  type="number"
                  min="0"
                  step=".01"
                  value={form.zero_interval?.[i] ?? ""}
                  onChange={(e) =>
                    set((f) => {
                      const a = [...(f.zero_interval || [null, null])];
                      a[i] =
                        e.target.value === "" ? null : Number(e.target.value);
                      return { ...f, zero_interval: a };
                    })
                  }
                />
              </label>
            ))}
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {[
                    "Repeat",
                    "Target °",
                    "Start (s)",
                    "End (s)",
                    "Measured °",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {form.windows.map((w, i) => (
                  <tr key={i}>
                    <td>{w.repeat}</td>
                    <td>{w.nominal_deg}°</td>
                    {["start_s", "end_s", "reference_deg"].map((k) => (
                      <td key={k}>
                        <input
                          aria-label={k + " hold " + (i + 1)}
                          type="number"
                          step="any"
                          value={w[k] ?? ""}
                          onChange={(e) => changeWindow(i, k, e.target.value)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Action
            tier="primary"
            busy={busy}
            disabled={form.windows.length !== 15}
            onClick={evaluate}
          >
            <Ruler size={16} /> Check angle agreement
          </Action>
          <RigOutcome validation={result?.rig_validation || form.validation} />
          {result && (
            <p role="status">
              {result.rig_validation
                ? "Mean absolute error " +
                  fmt(result.rig_validation.mean_absolute_error_deg, 2) +
                  "°. "
                : ""}
              {(result.checks || []).slice(-1)[0]?.detail || result.status}
            </p>
          )}
        </div>
      )}
    </details>
  );
}

export default function Calibration({ session, onSaved, onSelect }) {
  const [all, setAll] = useState([]),
    [profile, setProfile] = useState(null),
    [ids, setIds] = useState({ bench: "", sync: "", rig: "" }),
    [checked, setChecked] = useState({}),
    [err, setErr] = useState(""),
    [wait, setWait] = useState(""),
    [notice, setNotice] = useState(""),
    [manual, setManual] = useState(false),
    [thresholds, setThresholds] = useState({});
  async function refresh() {
    const [ss, pr] = await Promise.all([
      api("/api/sessions"),
      api("/api/preflight"),
    ]);
    setAll(ss);
    setProfile(pr.active);
    setIds((old) =>
      Object.fromEntries(
        steps.map(([k]) => [
          k,
          old[k] ||
            (session?.protocol === k && session.state === "complete"
              ? session.id
              : "") ||
            pr.active?.[k + "_id"] ||
            (k !== "rig" &&
              ss.find((x) => x.protocol === k && x.state === "complete")?.id) ||
            "",
        ]),
      ),
    );
  }
  useEffect(() => {
    refresh().catch((e) => setErr(e.message));
  }, [session?.id, session?.state]);
  useEffect(() => {
    let keep = true;
    setChecked({});
    setManual(false);
    Promise.all(
      Object.entries(ids)
        .filter(([, v]) => v)
        .map(async ([k, v]) => [k, await api(sidPath(v, "report"))]),
    )
      .then((data) => {
        if (keep) setChecked(Object.fromEntries(data));
      })
      .catch((e) => keep && setErr(e.message));
    return () => {
      keep = false;
    };
  }, [ids.bench, ids.sync, ids.rig, all]);
  const readings = sites.map((k) =>
    checked.bench?.checks.find((c) => c.name === k + " press and release"),
  );
  function suggested(site, c) {
    if (!c || !Number.isFinite(c.held_counts)) return {};
    const b = c.baseline_counts,
      d = c.held_counts - b,
      n = c.noise_span_counts;
    return {
      off: Math.ceil(b + Math.max(2 * n, 0.1 * d)),
      on: Math.ceil(b + Math.max(4 * n, 0.2 * d)),
    };
  }
  async function newRun(protocol) {
    setWait(protocol);
    setErr("");
    try {
      const s = await api("/api/sessions", "POST", {
        protocol,
        visit_id: "Equipment",
        visit_date: localDate(),
        trial: 1,
      });
      await onSaved?.();
      onSelect?.(s, "capture");
    } catch (e) {
      setErr(e.message);
    } finally {
      setWait("");
    }
  }
  async function save() {
    setWait("save");
    setErr("");
    setNotice("");
    try {
      const p = await api("/api/preflight", "POST", {
        bench_id: ids.bench,
        sync_id: ids.sync,
        rig_id: ids.rig || null,
        thresholds: manual ? thresholds : null,
      });
      setProfile(p.active);
      setNotice(
        "Profile saved. Participant recordings will connect to this exact pod pair.",
      );
      await onSaved?.();
    } catch (e) {
      setErr(e.message);
    } finally {
      setWait("");
    }
  }
  return (
    <div className="review-stack">
      <Problem message={err} />
      <Section
        title="Equipment readiness"
        icon={SlidersHorizontal}
        action={
          <Badge value={profile ? "pass" : "pending"}>
            {profile ? "Profile active" : "Awaiting calibration"}
          </Badge>
        }
      >
        <div className="cal-status">
          <span className="rv-icon">
            <Activity size={22} />
          </span>
          <div>
            <strong>
              {profile
                ? profile.scope === "angles_and_timing"
                  ? "Timing and knee angles enabled"
                  : "Timing and walking speed enabled"
                : "Prepare the two pods before a participant test"}
            </strong>
            <p>
              {profile
                ? Object.entries(profile.addresses)
                    .map(([k, v]) => k + " " + v)
                    .join("  ·  ")
                : "Start with the sensor response and shared clock checks. Add the goniometer rig to measure knee angles."}
            </p>
            {profile && (
              <p>
                Worst tap residual {fmt(profile.max_residual_ms, 2)} ms · middle
                motion lag {fmt(profile.middle_lag_ms, 1)} ms
                {profile.calibration?.estimator
                  ? " · angle method " +
                    profile.calibration.estimator.replace("_", " ")
                  : ""}
              </p>
            )}
          </div>
        </div>
        {profile && (
          <Action
            onClick={async () => {
              try {
                await api("/api/preflight/reset", "POST", {});
                setProfile(null);
                setNotice(
                  "Equipment profile cleared for the next recording. Previous sessions keep their own calibration.",
                );
                await onSaved?.();
              } catch (e) {
                setErr(e.message);
              }
            }}
          >
            Clear active profile after a hardware or mounting change
          </Action>
        )}
      </Section>
      <div className="cal-grid">
        {steps.map(([key, label, duration, note, Icon]) => (
          <section key={key} className="panel cal-card">
            <div className="cal-card-top">
              <span className="rv-icon">
                <Icon size={20} />
              </span>
              <span>{duration}</span>
            </div>
            <h2>{label}</h2>
            <p>{note}</p>
            <Action onClick={() => newRun(key)} busy={wait === key}>
              Set up run <ArrowRight size={15} />
            </Action>
            <label className="field">
              Recorded check
              <select
                value={ids[key]}
                onChange={(e) =>
                  setIds((o) => ({ ...o, [key]: e.target.value }))
                }
              >
                <option value="">
                  {key === "rig"
                    ? "Timing profile only"
                    : "Choose a completed run"}
                </option>
                {all
                  .filter((s) => s.protocol === key && s.state === "complete")
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.id} · {s.quality || "awaiting review"}
                    </option>
                  ))}
              </select>
            </label>
            {checked[key] && (
              <Badge value={checked[key].decision}>
                {checked[key].decision}
              </Badge>
            )}
          </section>
        ))}
      </div>
      {ids.rig && (
        <Section title="Rig readings" icon={Ruler}>
          <RigReview id={ids.rig} onDone={refresh} />
        </Section>
      )}
      <Section
        title="Insole calibration"
        subtitle="ADC counts from the individual press and release check."
        icon={Layers3}
      >
        {!readings.some((c) => c) ? (
          <Empty
            title="Awaiting a recorded press test"
            detail="Choose a bench recording above to review the unloaded and held levels."
          />
        ) : (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {[
                      "Site",
                      "Unloaded",
                      "Held",
                      "Contact on",
                      "Release off",
                      "Response",
                    ].map((t) => (
                      <th key={t}>{t}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sites.map((k, i) => {
                    const c = readings[i],
                      vals = manual ? thresholds[k] || {} : suggested(k, c);
                    return (
                      <tr key={k}>
                        <td>{labels[i]}</td>
                        <td>{fmt(c?.baseline_counts, 0)}</td>
                        <td>{fmt(c?.held_counts, 0)}</td>
                        {["on", "off"].map((f) => (
                          <td key={f}>
                            {manual ? (
                              <input
                                aria-label={k + " " + f}
                                type="number"
                                min="0"
                                max="4095"
                                value={vals[f] ?? ""}
                                onChange={(e) =>
                                  setThresholds((t) => ({
                                    ...t,
                                    [k]: {
                                      ...t[k],
                                      [f]:
                                        e.target.value === ""
                                          ? null
                                          : Number(e.target.value),
                                    },
                                  }))
                                }
                              />
                            ) : (
                              fmt(vals[f], 0)
                            )}
                          </td>
                        ))}
                        <td>
                          <Badge value={c?.status || "pending"} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <label className="rv-check">
              <input
                type="checkbox"
                checked={manual}
                onChange={(e) => {
                  setManual(e.target.checked);
                  setThresholds(
                    Object.fromEntries(
                      sites.map((s, i) => [s, suggested(s, readings[i])]),
                    ),
                  );
                }}
              />
              Enter thresholds measured for this shoe
            </label>
          </>
        )}
        <p className="rv-note">
          Suggested thresholds use each site’s measured noise and press range.
          Verify ground contact and release against the same strides on video.
        </p>
      </Section>
      <div className="rv-actions">
        <Action
          tier="primary"
          disabled={!ids.bench || !ids.sync}
          busy={wait === "save"}
          onClick={save}
        >
          <Save size={16} /> Use this calibration
        </Action>
        {notice && (
          <span className="rv-success" role="status">
            <CheckCircle2 size={16} />
            {notice}
          </span>
        )}
      </div>
    </div>
  );
}
