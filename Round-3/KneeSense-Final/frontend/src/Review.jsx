import React, { useEffect, useState } from "react";
import {
  Activity,
  ChevronRight,
  ClipboardCheck,
  CloudUpload,
  Download,
  FileText,
  Footprints,
  Printer,
  Repeat2,
  Video,
} from "lucide-react";
import {
  Action,
  Badge,
  Empty,
  Problem,
  Section,
  api,
  sidPath,
  protocolName,
  showNum,
} from "./shared";
import { AIReport, CameraCourse, CameraReport } from "./CameraReport";
import "./review.css";

const sourceName = {
  course_stopwatch: "Independent stopwatch",
  course_video: "Course crossing video",
  paired_imus_insole: "Two motion pods and insole",
  shank_insole: "Shank and insole",
  manual_count: "Observer count",
  goniometer: "Goniometer",
};
const notes = {
  Complete: "The session met its recording checks.",
  Repeat:
    "Usable results appear below. The quality checks explain which part needs another look.",
  Withheld: "Some measurements need additional usable evidence.",
  Pending: "This session is awaiting recording or review.",
};
const asNum = (v) => (v === "" || v == null ? null : Number(v));

function Pair({ label, values, set }) {
  return (
    <fieldset className="rv-range">
      <legend>{label}</legend>
      <div className="ref-pair">
        {["Start (s)", "End (s)"].map((field, i) => (
          <label className="field" key={field}>
            {field}
            <input
              aria-label={label + " " + field}
              type="number"
              step="any"
              min="0"
              value={values?.[i] ?? ""}
              onChange={(e) => {
                const a = [...(values || [null, null])];
                a[i] = asNum(e.target.value);
                set(a);
              }}
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
}
function WalkInputs({ session, refresh }) {
  const [cfg, set] = useState(null),
    [err, setErr] = useState(""),
    [busy, setBusy] = useState(false),
    [success, setSuccess] = useState("");
  useEffect(() => {
    let live = true;
    api(sidPath(session.id, "inputs"))
      .then((v) => live && set(v))
      .catch((e) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [session.id]);
  if (!cfg) return <Problem message={err} />;
  function course(k, v) {
    set((prev) => ({ ...prev, course: { ...prev.course, [k]: v } }));
  }
  async function save() {
    setBusy(true);
    setErr("");
    setSuccess("");
    try {
      await api(sidPath(session.id, "analyze"), "POST", cfg);
      setSuccess(
        "Analysis saved. Measurements and quality checks have been updated.",
      );
      await refresh();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section
      title="Walking references"
      subtitle="Use the observed course time and the steady straight-walking interval for this pass."
    >
      <div className="rv-grid">
        <Pair
          label="Walking interval · shank clock"
          values={cfg.walking_interval_s}
          set={(v) => set({ ...cfg, walking_interval_s: v })}
        />
        <Pair
          label="Quiet standing · aligned clock"
          values={cfg.zero_interval_aligned_s}
          set={(v) => set({ ...cfg, zero_interval_aligned_s: v })}
        />
      </div>
      <div className="ref-pair">
        <label className="field">
          10 m timing method
          <select
            value={cfg.course.timing_source}
            onChange={(e) =>
              set({
                ...cfg,
                course: {
                  distance_m: 10,
                  pace: "comfortable",
                  timing_source: e.target.value,
                  elapsed_s: null,
                  crossings_video_s: null,
                },
              })
            }
          >
            <option value="course_stopwatch">Independent stopwatch</option>
            <option value="course_video">Video torso crossings</option>
          </select>
        </label>
        {cfg.course.timing_source === "course_video" ? (
          <Pair
            label="Video torso crossings"
            values={cfg.course.crossings_video_s}
            set={(v) => course("crossings_video_s", v)}
          />
        ) : (
          <label className="field">
            Time between torso crossings (s)
            <input
              type="number"
              min=".01"
              step="any"
              value={cfg.course.elapsed_s ?? ""}
              onChange={(e) => course("elapsed_s", asNum(e.target.value))}
            />
          </label>
        )}
      </div>
      <p className="rv-note">
        Standing reference:{" "}
        {cfg.goniometer_same_zero_pose
          ? showNum(cfg.standing_goniometer_deg, 1) +
            "° in the recorded zero pose"
          : "relative only"}
        .{" "}
        {cfg.calibration
          ? "Rig-verified axes available."
          : "Knee angles require a verified rig profile."}
      </p>
      <div className="rv-actions">
        <Action tier="primary" busy={busy} onClick={save}>
          <ClipboardCheck size={16} /> Calculate measurements
        </Action>
        {success && (
          <span className="rv-success" role="status">
            {success}
          </span>
        )}
      </div>
      <Problem message={err} />
    </Section>
  );
}
function Reference({ session, refresh }) {
  const [value, set] = useState(""),
    [zero, setZero] = useState([0.25, 1.75]),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [msg, setMsg] = useState("");
  const chair = session.protocol === "chair";
  return (
    <Section title={chair ? "Observed chair stands" : "Knee reference"}>
      <label className="field">
        {chair
          ? "Completed rises observed in 30 seconds"
          : "Observed goniometer angle (°)"}
        <input
          type="number"
          step={chair ? "1" : "any"}
          value={value}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      {!chair && (
        <Pair
          label="Quiet standing · aligned clock"
          values={zero}
          set={setZero}
        />
      )}
      <Action
        busy={busy}
        disabled={chair && value === ""}
        onClick={async () => {
          setBusy(true);
          setErr("");
          setMsg("");
          try {
            await api(
              sidPath(session.id, "analyze"),
              "POST",
              chair
                ? { manual_count: asNum(value) }
                : {
                    reference_deg: asNum(value),
                    zero_interval_aligned_s: zero,
                  },
            );
            await refresh();
            setMsg("Reference saved.");
          } catch (e) {
            setErr(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        Save observation
      </Action>
      <Problem message={err} />
      {msg && <p role="status">{msg}</p>}
    </Section>
  );
}
function Measurements({ items }) {
  return (
    <div className="rv-measures">
      {items.map((m) => (
        <div className="rv-metric" key={m.key}>
          <span>{m.label}</span>
          <div>
            <b>{showNum(m.value, 2)}</b>{" "}
            <small>{m.value != null ? m.unit : ""}</small>
          </div>
          <p>{m.value == null ? m.reason : m.meaning}</p>
          {m.value != null && m.source && (
            <small>{sourceName[m.source] || m.source}</small>
          )}
        </div>
      ))}
    </div>
  );
}
function printSheet(id, title) {
  const origin = document.getElementById(id);
  const w = window.open("", "_blank", "width=900,height=740");
  if (!w) {
    const closed = [
      ...origin.querySelectorAll("details[data-print-open]:not([open])"),
    ];
    closed.forEach((item) => {
      item.open = true;
    });
    try {
      window.print();
    } finally {
      closed.forEach((item) => {
        item.open = false;
      });
    }
    return;
  }
  const doc = w.document;
  doc.title = title;
  const css = doc.createElement("style");
  css.textContent =
    "@page{size:A4;margin:17mm}*{box-sizing:border-box}body{color:#142e3c;font:13px/1.5 system-ui, sans-serif}h1,h2,h3{color:#125a61;page-break-after:avoid}.print-head{border-bottom:2px solid #137a74;padding-bottom:9px}.rv-measures{display:flex;gap:12px}.rv-metric{flex:1;border:1px solid #bdcccf;padding:12px}.rv-metric b{font-size:22px}table{width:100%;border-collapse:collapse}td,th{text-align:left;vertical-align:top;border-bottom:1px solid #dce3e4;padding:7px}p{margin:.5em 0}.badge{font-weight:700}img{max-width:100%;max-height:110mm}.no-print,button{display:none}";
  doc.head.appendChild(css);
  const clone = origin.cloneNode(true);
  clone.querySelectorAll("details[data-print-open]").forEach((item) => {
    item.open = true;
  });
  doc.body.appendChild(clone);
  const pics = [...clone.querySelectorAll("img")];
  Promise.all(pics.map((p) => p.decode?.().catch(() => {}))).then(() => {
    w.focus();
    w.print();
  });
}
export default function Review({ session, view, onSaved, onSelect }) {
  const [r, setReport] = useState(null),
    [err, setErr] = useState(""),
    [msg, setMsg] = useState(""),
    [tab, setTab] = useState("patient"),
    [busy, setBusy] = useState(""),
    [settings, setSettings] = useState({});
  async function reload() {
    const v = await api(sidPath(session.id, "report"));
    setReport(v);
    return v;
  }
  useEffect(() => {
    let keep = true;
    setReport(null);
    setErr("");
    setMsg("");
    if (session)
      Promise.all([api(sidPath(session.id, "report")), api("/api/status")])
        .then(([v, s]) => {
          if (keep) {
            setReport(v);
            setSettings(s);
          }
        })
        .catch((e) => keep && setErr(e.message));
    return () => {
      keep = false;
    };
  }, [session?.id, session?.state, view]);
  const analysisState = r?.camera?.state;
  useEffect(() => {
    if (!session || !["queued", "processing"].includes(analysisState)) return;
    let live = true,
      timer;
    async function poll() {
      try {
        const next = await api(sidPath(session.id, "report"));
        if (!live) return;
        setReport(next);
        if (["queued", "processing"].includes(next.camera?.state))
          timer = setTimeout(poll, 2000);
      } catch (e) {
        if (live) setErr(e.message);
      }
    }
    timer = setTimeout(poll, 1500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session?.id, analysisState]);
  if (!session)
    return (
      <Empty
        icon={FileText}
        title="Select a session"
        detail="Choose a session from History to see its quality checks and reports."
      />
    );
  if (!r)
    return (
      <>
        <Problem message={err} />
        {!err && <p role="status">Loading session results…</p>}
      </>
    );
  const patientMode = view === "reports" && tab === "patient",
    bench = ["bench", "sync", "rig"].includes(session.protocol);
  const finished = ["complete", "stopped", "failed"].includes(r.session.state);
  const cameraOnly = r.report_mode === "camera";
  const showCamera =
    !bench && (cameraOnly || r.report_mode === "combined" || r.camera?.clip_id);
  const core = r.measures.filter(
      (m) => m.core && (!cameraOnly || m.value != null),
    ),
    support = r.measures.filter((m) => !m.core);
  async function act(k, fn) {
    setErr("");
    setMsg("");
    setBusy(k);
    try {
      const v = await fn();
      if (v?.message) setMsg(v.message);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }
  const repeat = () =>
    act("repeat", async () => {
      const s = await api("/api/sessions", "POST", {
        participant_id: session.participant_id,
        leg: session.leg,
        protocol: session.protocol,
        visit_id: session.visit_id,
        visit_date: session.visit_date,
        trial: session.trial,
        duration_s: session.duration_s,
        capture_mode: r.report_mode || "wearables",
      });
      await onSaved?.();
      onSelect?.(s, "capture");
    });
  return (
    <div className="review-stack">
      <Problem message={err} />
      {view === "reports" && (
        <div className="rv-actions split">
          <div className="rv-tabs" aria-label="Report audience">
            {[
              ["patient", "Participant copy"],
              ["operator", "Operator copy"],
            ].map(([k, label]) => (
              <button
                key={k}
                aria-pressed={tab === k}
                className={tab === k ? "selected" : ""}
                onClick={() => {
                  setTab(k);
                  setMsg("");
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <Action
            onClick={() =>
              printSheet(
                "session-sheet",
                patientMode
                  ? "KneeSense participant report"
                  : "KneeSense operator report",
              )
            }
          >
            <Printer size={15} /> Print / save PDF
          </Action>
        </div>
      )}
      <div id="session-sheet" className="review-stack">
        <section className={"panel rv-lead " + (patientMode ? "patient" : "")}>
          <div className="rv-actions split">
            <div className="rv-kicker">
              KneeSense ·{" "}
              {patientMode
                ? "Participant movement report"
                : "Operator session record"}
            </div>
            <Badge value={r.decision} />
          </div>
          <h2>{protocolName(session.protocol)}</h2>
          <p>
            {r.participant?.id || "Equipment check"}
            {r.participant?.age != null
              ? " · recorded age " + r.participant.age + " years"
              : ""}{" "}
            · {session.visit_date} ·{" "}
            {session.leg ? session.leg + " side · " : ""}Trial {session.trial}
          </p>
          <p>
            {notes[r.decision]}
            {r.provenance === "SIMULATED" && " Practice data only."}
          </p>
        </section>
        {core.length > 0 && <Measurements items={core} />}
        {showCamera && (
          <CameraReport
            result={r}
            operator={!patientMode}
            onOpen={onSelect && (() => onSelect(session, "markers"))}
          />
        )}
        {patientMode ? (
          <Section
            title={
              bench ? "About this equipment check" : "Your movement results"
            }
            icon={Footprints}
          >
            {r.patient_summary.map((s, i) => (
              <p key={i}>{s}</p>
            ))}
            {!bench && (
              <p className="rv-note">
                These measurements describe this visit. A clinician can
                interpret them alongside symptoms and an examination.
              </p>
            )}
          </Section>
        ) : (
          <>
            <Section title="Quality checks" icon={ClipboardCheck}>
              {r.checks.length ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Check</th>
                        <th>Result</th>
                        <th>Observation</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.checks.map((c, i) => (
                        <tr key={i}>
                          <td>{c.name}</td>
                          <td>
                            <Badge value={c.status} />
                          </td>
                          <td>{c.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty
                  title="No checks are available yet"
                  detail="Finish a recording to inspect the measured values."
                />
              )}
            </Section>
            {support.length > 0 && (
              <Section title="Supporting gait measurements" icon={Activity}>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Variable</th>
                        <th>Value</th>
                        <th>Source</th>
                        <th>Usable strides</th>
                        <th>Quality</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.measures.map((m) => (
                        <tr key={m.key}>
                          <td>{m.label}</td>
                          <td>
                            {showNum(m.value, 2)} {m.unit}
                          </td>
                          <td>{sourceName[m.source] || m.source || "—"}</td>
                          <td>{m.n_strides || "—"}</td>
                          <td>{m.reason || "Usable"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>
            )}
            {r.files
              .filter((f) => f.name.endsWith(".svg"))
              .map((f) => (
                <Section
                  key={f.name}
                  title={
                    {
                      "raw_traces.svg": "Full recording",
                      "bench_response.svg": "Response to each bench cue",
                      "sync_motion.svg": "Aligned pod rotation",
                      "walking_variables.svg": "Walking measurements",
                      "flexion_motion.svg": "Knee flexion trace",
                      "flexion_angle.svg": "Knee flexion trace",
                    }[f.name] || "Measured trace"
                  }
                >
                  <img
                    className="rv-trace"
                    src={f.url}
                    alt={f.name.replaceAll("_", " ").replace(".svg", "")}
                  />
                </Section>
              ))}
            {r.marker_summary?.annotation_version_count > 0 && (
              <Section title="Reviewed camera annotations" icon={Video}>
                <p>
                  {r.marker_summary.clip_count} clip(s) ·{" "}
                  {r.marker_summary.annotated_frame_count} marked frames ·{" "}
                  {r.marker_summary.cue_count} matched cues ·{" "}
                  {r.marker_summary.sync_status}
                </p>
              </Section>
            )}
          </>
        )}
        {view === "reports" && !bench && r.provenance === "RECORDED" && (
          <AIReport
            key={session.id}
            result={r}
            enabled={settings.ai_enabled}
            refresh={reload}
          />
        )}
      </div>
      {session.protocol === "walk" &&
        r.camera?.clip_id &&
        (view === "review" || (view === "reports" && !patientMode)) && (
          <CameraCourse key={r.camera.clip_id} result={r} refresh={reload} />
        )}
      {view === "review" &&
        finished &&
        !cameraOnly &&
        session.protocol === "walk" && (
          <WalkInputs key={session.id} session={session} refresh={reload} />
        )}
      {view === "review" &&
        finished &&
        ["chair", "flexion"].includes(session.protocol) && (
          <Reference key={session.id} session={session} refresh={reload} />
        )}
      {!patientMode && (
        <Section title="Session files" icon={FileText}>
          <div className="rv-file-list">
            {r.files.map((f) => (
              <a key={f.name} href={f.url} download={f.name}>
                {f.name}
                <Download size={13} />
              </a>
            ))}
          </div>
          {!r.files.length && <p>Files appear as the session is recorded.</p>}
        </Section>
      )}
      <div className="rv-actions">
        {finished && onSelect && (
          <Action onClick={repeat} busy={busy === "repeat"}>
            <Repeat2 size={15} /> Repeat test
          </Action>
        )}
        {(finished || r.camera?.state === "ready") && !patientMode && (
          <a className="btn secondary" href={sidPath(session.id, "export")}>
            <Download size={15} /> Export session ZIP
          </a>
        )}
        {finished &&
          !patientMode &&
          r.session.consent_cloud &&
          settings.firebase_enabled && (
            <Action
              busy={busy === "cloud"}
              onClick={() =>
                act("cloud", () =>
                  api(sidPath(session.id, "cloud"), "POST", {}),
                )
              }
            >
              <CloudUpload size={15} /> Sync coded summary
            </Action>
          )}
        {view === "review" && onSelect && (
          <Action tier="primary" onClick={() => onSelect(session, "reports")}>
            View report <ChevronRight size={16} />
          </Action>
        )}
      </div>
      {msg && (
        <p role="status" className="rv-success">
          {msg}
        </p>
      )}
    </div>
  );
}
