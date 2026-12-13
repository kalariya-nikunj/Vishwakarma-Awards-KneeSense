import React, { useRef, useState } from "react";
import { Activity, Check, Clock3, Film, Sparkles, Video } from "lucide-react";
import { Action, Problem, Section, api, showNum, sidPath } from "./shared";

const names = {
  queued: "The video is waiting for automatic tracking.",
  processing:
    "Tracking both sides of the body. This report updates when the clip is ready.",
  error:
    "Tracking could not finish. Open Camera analysis to review the clip and retry.",
  not_started:
    "Upload or record a side-view clip to analyze the walking pattern.",
};
const sides = ["left", "right"];
const timing = [
  ["step", "Time to each step"],
  ["stride", "Time for a full stride"],
];
const joints = ["knee", "hip", "shoulder", "elbow"];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function JointSpread({ map }) {
  const visible = joints.filter((j) =>
    sides.some((s) => map.has(`camera_${s}_${j}_observed_arc_deg`)),
  );
  if (!visible.length) return null;
  return (
    <div className="joint-spread">
      <h4>Joint movement in the camera view</h4>
      <p className="rv-note">
        Angle spread between the 5th and 95th percentiles. Each joint uses its
        longest continuously visible segment of the video.
      </p>
      <table>
        <thead>
          <tr>
            <th>Joint</th>
            <th>Left</th>
            <th>Right</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((joint) => (
            <tr key={joint}>
              <th scope="row">{cap(joint)}</th>
              {sides.map((side) => {
                const item = map.get(
                  `camera_${side}_${joint}_observed_arc_deg`,
                );
                return (
                  <td key={side}>
                    {item ? (
                      <>
                        <span>{showNum(item.value, 1)}°</span>
                        <span
                          aria-hidden="true"
                          className={"joint-bar " + side}
                        >
                          <i
                            style={{
                              width:
                                Math.min(100, (item.value / 180) * 100) + "%",
                            }}
                          />
                        </span>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function JointKinematics({ rows }) {
  if (!rows?.length) return null;
  return (
    <details className="rv-kinematics" data-print-open>
      <summary>Joint angles, angular speed and acceleration</summary>
      <p className="rv-note">
        Side-view estimates from the selected frames. The angle interval spans
        the 5th to 95th percentiles. Speed and acceleration show the 95th
        percentile magnitude. Each cell lists its usable frame count. Open
        Camera analysis to inspect signed time traces and segment angles
        relative to horizontal or vertical.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Side and joint</th>
              <th>Angle (°)</th>
              <th>Angular speed (°/s)</th>
              <th>Angular acceleration (°/s²)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.side + r.joint}>
                <th scope="row">
                  {cap(r.side)} {r.joint}
                </th>
                <td>
                  {showNum(r.angle_p05_deg, 1)} to {showNum(r.angle_p95_deg, 1)}
                  <small> · {r.angle_frames} frames</small>
                </td>
                <td>
                  {showNum(r.angular_speed_p95_deg_s, 1)}
                  <small> · {r.velocity_frames} frames</small>
                </td>
                <td>
                  {showNum(r.angular_acceleration_p95_deg_s2, 1)}
                  <small> · {r.acceleration_frames} frames</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function CameraReport({ result, onOpen, operator }) {
  const c = result.camera || {},
    marker = result.marker_summary || {};
  const map = new Map((c.measures || []).map((m) => [m.key, m]));
  const visible = timing.filter(([k]) =>
    sides.some((s) => map.has(`camera_${s}_${k}_time_s`)),
  );
  const cadence = map.get("camera_cadence_steps_min");
  const asymmetry = map.get("camera_step_time_asymmetry_pct");
  const combined =
    result.report_mode === "combined" ||
    (result.report_mode !== "camera" &&
      marker.clip_id &&
      result.session.protocol === "walk");
  return (
    <Section
      title="Camera walking pattern"
      icon={Video}
      action={
        onOpen && (
          <Action className="no-print" onClick={onOpen}>
            <Film size={15} />{" "}
            {c.ambiguous_frames
              ? "Choose the walker’s interval"
              : "Camera analysis"}
          </Action>
        )
      }
    >
      {c.state !== "ready" ? (
        <p role="status">{names[c.state] || names.not_started}</p>
      ) : (
        <>
          <p className="rv-camera-facts">
            <b>Landmarks detected in {showNum(c.coverage_pct, 0)}% of frames</b>
            <span>
              {c.detected_frames} / {c.frame_count} frames
            </span>
            <span>{showNum(c.duration_s, 1)} s analyzed</span>
          </p>
          {c.first_frame != null && c.last_frame != null && (
            <p className="rv-note">
              Selected recording interval · frames {c.first_frame}–
              {c.last_frame}
            </p>
          )}
          {cadence && (
            <p>
              Estimated cadence{" "}
              <strong>{showNum(cadence.value, 1)} steps/min</strong> from
              visible alternating contacts.
            </p>
          )}
          {visible.length > 0 && (
            <table className="rv-camera-timing">
              <thead>
                <tr>
                  <th>Video timing</th>
                  <th>Left</th>
                  <th>Right</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(([key, name]) => (
                  <tr key={key}>
                    <th scope="row">{name}</th>
                    {sides.map((s) => {
                      const item = map.get(`camera_${s}_${key}_time_s`);
                      return (
                        <td key={s}>
                          {item ? showNum(item.value, 2) + " s" : "—"}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {asymmetry && (
            <p>
              Step-time difference between sides{" "}
              <strong>{showNum(asymmetry.value, 1)}%</strong> (left minus right,
              relative to the average).
            </p>
          )}
          <JointSpread map={map} />
          {operator && <JointKinematics rows={c.joint_kinematics} />}
          {(c.notes || []).map((note) => (
            <p className="rv-note" key={note}>
              {note}
            </p>
          ))}
        </>
      )}
      {result.camera_course?.elapsed_s > 0 && (
        <p>
          Timed torso crossings on the measured 10 m course ·{" "}
          <strong>{showNum(10 / result.camera_course.elapsed_s, 2)} m/s</strong>{" "}
          over {showNum(result.camera_course.elapsed_s, 2)} s (camera frames).
        </p>
      )}
      {c.reviewed?.length > 0 && (
        <p>
          <strong>Reviewed hip, knee and ankle points</strong> ·{" "}
          {showNum(c.reviewed[0].value)}°
          {c.reviewed[0].n_observations > 1 &&
            " to " + showNum(c.reviewed[1].value) + "°"}{" "}
          of {c.reviewed[0].side} knee bend in {c.reviewed[0].n_observations}{" "}
          reviewed frame(s).
        </p>
      )}
      {combined && (
        <div className="rv-timing-note">
          <Clock3 size={17} />
          <div>
            <strong>Camera and wearable timing</strong>
            <p>
              {marker.sync_status === "passed"
                ? `Physical cue check passed across ${marker.cue_count ?? 0} cues. Only frames inside this interval can be compared with the pods.`
                : "Measurements are reported in their own time bases. Match shared physical cues in Camera analysis to compare individual moments."}
            </p>
            {(result.paired || []).map((pair) => (
              <p key={pair.key}>
                {pair.label} and wearable knee angle ·{" "}
                <b>{showNum(pair.mae_deg, 1)}°</b> mean absolute difference
                across {pair.n} overlapping frames.
              </p>
            ))}
          </div>
        </div>
      )}
    </Section>
  );
}

export function CameraCourse({ result, refresh }) {
  const id = result.camera.clip_id,
    sid = result.session.id;
  const player = useRef(null);
  const [times, setTimes] = useState(
    () => result.camera_course?.crossings_video_s || ["", ""],
  );
  const [error, setError] = useState(""),
    [success, setSuccess] = useState(""),
    [busy, setBusy] = useState(false);
  function update(i, v) {
    setSuccess("");
    setTimes((prev) => prev.map((old, index) => (index === i ? v : old)));
  }
  async function save() {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await api(sidPath(sid, "camera-course"), "POST", {
        clip_id: id,
        crossings_s: times.map(Number),
      });
      await refresh();
      setSuccess("Walking speed saved from the two crossing frames.");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="panel rv-course">
      <summary>
        <Clock3 size={18} /> Measure speed on the marked 10 m course
      </summary>
      <p>
        Pause the selected video when the torso crosses each course line. Save
        both crossings to calculate walking speed. If either line is outside the
        view, leave speed unavailable.
      </p>
      <video
        ref={player}
        controls
        playsInline
        preload="metadata"
        aria-label="10 metre course timing video"
        src={sidPath(sid, `markers/clip/${id}/video`)}
      />
      <div className="ref-pair">
        {["Start", "Finish"].map((label, i) => (
          <div key={label}>
            <label className="field">
              {label} crossing (s)
              <input
                type="number"
                step="any"
                min="0"
                value={times[i]}
                onChange={(e) => update(i, e.target.value)}
              />
            </label>
            <Action
              onClick={() => {
                if (player.current?.readyState >= 1) {
                  player.current.pause();
                  update(i, Number(player.current.currentTime.toFixed(5)));
                }
              }}
            >
              <Film size={14} /> Mark {label.toLowerCase()} at playhead
            </Action>
          </div>
        ))}
      </div>
      <Action
        tier="primary"
        onClick={save}
        busy={busy}
        disabled={times.some((v) => v === "")}
      >
        <Check size={16} /> Save crossing times
      </Action>
      <Problem message={error} />
      {success && (
        <p role="status" className="rv-success">
          {success}
        </p>
      )}
    </details>
  );
}

export function AIReport({ result, enabled, refresh }) {
  const [consent, setConsent] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const saved = result.ai_interpretation;
  const measured =
    result.measures.some((m) => m.value != null) ||
    result.camera?.measures.length > 0 ||
    result.camera?.reviewed?.length > 0;
  async function generate() {
    setBusy(true);
    setError("");
    try {
      await api(sidPath(result.session.id, "ai"), "POST", {
        consent_ai: consent,
      });
      await refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section
      title="AI interpretation"
      icon={Sparkles}
      className={saved ? "" : "no-print"}
    >
      {saved ? (
        <>
          <p className="rv-note">
            Generated with OpenAI · {saved.model} ·{" "}
            {new Date(saved.generated_at).toLocaleString()}
          </p>
          {saved.sentences.map((s, i) => (
            <p key={i}>{s}</p>
          ))}
        </>
      ) : !enabled ? (
        <p>
          For AI interpretation, run <code>./run.sh --ask-ai-key</code> in the
          project folder, enter your API key at the hidden prompt, then refresh
          Reports. Your measured report works offline.
        </p>
      ) : !measured ? (
        <p>
          AI interpretation becomes available when this session has a measured
          result.
        </p>
      ) : (
        <>
          <p>
            OpenAI receives summaries of usable wearable measurements, camera
            joint movement and gait timing, plus quality checks and any matched
            knee-angle differences. Full movement curves, video, identifiers,
            history and recorded age stay on this laptop.
          </p>
          <label className="rv-check">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            The participant permits sending these measurements to OpenAI for
            this report.
          </label>
          <Action
            tier="primary"
            busy={busy}
            disabled={!consent}
            onClick={generate}
          >
            <Activity size={15} /> Interpret measured movement
          </Action>
          <Problem message={error} />
        </>
      )}
    </Section>
  );
}
