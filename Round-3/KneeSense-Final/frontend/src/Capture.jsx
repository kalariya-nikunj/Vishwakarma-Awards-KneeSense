import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Bluetooth,
  Camera,
  ClipboardList,
  ListChecks,
  Play,
  Plus,
  Radio,
  ScanLine,
  ShieldCheck,
  Square,
} from 'lucide-react';
import {
  Action,
  Badge,
  Problem,
  Section,
  api,
  groups,
  inProgress,
  localDate,
  protocolName,
  roles,
  sidPath,
} from './shared.jsx';
import Monitor, { Cue } from './Monitor.jsx';
import { WalkCamera } from './WalkCamera.jsx';
import { useWalkRecorder } from './walkRecorder.js';

const participantModes = ['walk', 'chair', 'flexion'];
function CalibrationLink({ profile, go }) {
  return (
    <div className={'profile-callout ' + (profile ? 'verified' : '')}>
      <span className="profile-icon">
        <ShieldCheck size={21} />
      </span>
      <div>
        <strong>
          {profile
            ? profile.scope === 'angles_and_timing'
              ? 'Angle and timing profile verified'
              : 'Timing profile verified'
            : 'Hardware calibration'}
        </strong>
        <p>
          {profile
            ? profile.scope === 'angles_and_timing'
              ? 'The linked boards have passed sensor response, clock and angle-rig checks.'
              : 'The linked boards have passed sensor response and clock checks. Verify the angle rig to release knee-angle outputs.'
            : 'Check the insole and clocks on the bench, then verify the angle rig for knee-angle measurements.'}
        </p>
      </div>
      <Action onClick={() => go('calibration')}>
        Open calibration <ArrowRight size={15} />
      </Action>
    </div>
  );
}
function usePreflight() {
  const [result, setResult] = useState({ loading: true, data: null, error: '' });
  useEffect(() => {
    let current = true;
    api('/api/preflight')
      .then((data) => {
        if (current) setResult({ loading: false, data, error: '' });
      })
      .catch((e) => {
        if (current) setResult({ loading: false, data: null, error: e.message });
      });
    return () => {
      current = false;
    };
  }, []);
  return result;
}
const walkModes = [
  ['combined', 'Wearables + camera', 'Record the same walk from both sources.'],
  ['camera', 'Camera only', 'Get a walking report from a side-view video.'],
  ['wearables', 'Wearables only', 'Use the thigh pod and the shank with insole.'],
];
export function NewSession({ protocols, participants, defaults = {}, onCreate, go, activeId }) {
  const initial = defaults.protocol || 'walk';
  const [form, setForm] = useState({
    participant_id: defaults.participant || '',
    protocol: initial,
    leg: defaults.leg || 'right',
    trial: defaults.trial || 1,
    visit_id: defaults.visit_id || 'V01',
    visit_date: defaults.visit_date || localDate(),
    capture_mode: defaults.capture_mode || '',
  });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const check = usePreflight();
  const set = (key, value) => setForm((previous) => ({ ...previous, [key]: value }));
  const needsPerson = participantModes.includes(form.protocol);
  const person = participants.find((p) => p.id === form.participant_id);
  const cameraAllowed = person?.consent_video === true;
  const mode = form.protocol === 'walk' && (!person || cameraAllowed)
    ? form.capture_mode || (cameraAllowed ? 'combined' : 'wearables') : 'wearables';
  const protocol = protocols.find((p) => p.id === form.protocol);
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const data = {
        ...form,
        capture_mode: mode,
        leg: needsPerson ? form.leg : null,
        participant_id: needsPerson ? form.participant_id : null,
        trial: Number(form.trial),
      };
      const s = await api('/api/sessions', 'POST', data);
      await onCreate(s);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form className="panel" onSubmit={save}>
        <div className="panel-head">
          <div>
            <h2>Prepare a recording</h2>
            <p>Choose the test, participant and recording source.</p>
          </div>
          <span className="header-icon">
            <ClipboardList size={20} />
          </span>
        </div>
        <div className="form-body">
          <fieldset className="protocol-set">
            <legend>Acquisition protocol</legend>
            <div className="protocol-list">
              {protocols.map((p) => {
                const Icon = groups[p.id]?.icon || Activity;
                return (
                  <label key={p.id} className={form.protocol === p.id ? 'chosen' : ''}>
                    <input
                      type="radio"
                      name="protocol"
                      value={p.id}
                      checked={form.protocol === p.id}
                      onChange={() => set('protocol', p.id)}
                    />
                    <Icon size={19} />
                    <span>
                      {protocolName(p.id)}
                      {Number.isFinite(p.duration_s) && <small>{p.duration_s} s</small>}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          {protocol && <p className="protocol-note">{protocol.id === 'walk'
            ? 'Mark a straight 10 m course. Have an observer time the two torso crossings for walking speed.'
            : groups[protocol.id]?.note || protocol.description}</p>}
          <div className="form-grid">
            {needsPerson && (
              <label className="field">
                Participant
                <select
                  aria-label="Participant"
                  value={form.participant_id}
                  required
                  onChange={(e) => set('participant_id', e.target.value)}
                >
                  <option value="">Select participant</option>
                  {participants
                    .filter((p) => p.consent)
                    .map((p) => (
                      <option key={p.id}>{p.id}</option>
                    ))}
                </select>
              </label>
            )}
            {needsPerson && (
              <label className="field">
                Measured leg
                <select
                  aria-label="Measured leg"
                  value={form.leg}
                  onChange={(e) => set('leg', e.target.value)}
                >
                  <option value="right">Right</option>
                  <option value="left">Left</option>
                </select>
              </label>
            )}
            <label className="field">
              Visit code
              <input
                required
                maxLength={80}
                value={form.visit_id}
                onChange={(e) => set('visit_id', e.target.value)}
              />
            </label>
            <label className="field">
              Visit date
              <input
                required
                type="date"
                value={form.visit_date}
                onChange={(e) => set('visit_date', e.target.value)}
              />
            </label>
            <label className="field">
              Trial number
              <input
                required
                min="1"
                max="999"
                step="1"
                type="number"
                value={form.trial}
                onChange={(e) => set('trial', e.target.value)}
              />
            </label>
          </div>
          {form.protocol === 'walk' && <fieldset className="walk-modes">
            <legend>How will you record this walk?</legend>
            <div className="walk-options">
              {walkModes.map(([key, label, description]) => <label key={key}>
                <input name="capture-mode" type="radio" checked={mode === key}
                  disabled={Boolean(person && !cameraAllowed && key !== 'wearables')}
                  onChange={() => set('capture_mode', key)} />
                <span><strong>{label}</strong><small>{description}</small></span>
              </label>)}
            </div>
            {person && !cameraAllowed && <p>The participant record has no video consent.</p>}
          </fieldset>}
          {needsPerson && !participants.some((p) => p.consent) && (
            <div className="notice">
              <span>A consented participant is required for this protocol.</span>
              <Action onClick={() => go('participants', { add: 1 })}>Register participant</Action>
            </div>
          )}
          {mode !== 'camera' && needsPerson && <CalibrationLink profile={check.data?.active} go={go} />}
          {activeId && (
            <div className="notice">
              <span>A session is already using the receiver.</span>
              <Action onClick={() => go('capture', { session: activeId })}>Open active session</Action>
            </div>
          )}
          <Problem message={error} />
          <div className="actions">
            <Action
              type="submit"
              tier="primary"
              busy={busy}
              disabled={!protocol || (needsPerson && !form.participant_id)}
            >
              <Plus size={16} /> Create session
            </Action>
          </div>
        </div>
      </form>
    </>
  );
}
function DeviceSelect({ devices, addresses, setAddresses, profiled, scanDone }) {
  return (
    <div className="device-grid">
      {roles.map((role) => {
        const found = devices.filter((d) => d.role === role || d.name === role);
        return (
          <label className="device-select" key={role}>
            <div>
              <span className="pod-icon">
                <Radio size={18} />
              </span>
              <div>
                <strong>{role}</strong>
                <small>{role === 'KS-THIGH' ? 'Thigh IMU' : 'Shank IMU + four insole sites'}</small>
              </div>
            </div>
            <select
              aria-label={role + ' address'}
              value={addresses[role] || ''}
              onChange={(e) => setAddresses((prev) => ({ ...prev, [role]: e.target.value }))}
            >
              <option value="">{profiled ? 'Use verified board' : 'Automatic discovery'}</option>
              {found.map((d) => (
                <option key={d.address} value={d.address}>
                  {d.address}
                </option>
              ))}
            </select>
            {scanDone && (
              <span className="muted">
                {found.length === 0
                  ? 'No matching advertisement found'
                  : found.length + ' matching advertisement' + (found.length === 1 ? '' : 's')}
              </span>
            )}
          </label>
        );
      })}
    </div>
  );
}
export function Capture({ session, live, liveError, go, activeId, onRefresh }) {
  const [recorder, camera] = useWalkRecorder(session.id);
  const mode = session.capture_mode || 'wearables';
  const cameraOnly = mode === 'camera';
  const withCamera = session.protocol === 'walk' && ['camera', 'combined'].includes(mode);
  const [external, setExternal] = useState(false);
  const [devices, setDevices] = useState([]),
    [addresses, setAddresses] = useState({}),
    [scanned, setScanned] = useState(false);
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [ref, setRef] = useState('relative'),
    [angle, setAngle] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [stopping, setStopping] = useState(false);
  const preflight = usePreflight();
  const [transition, setTransition] = useState(null);
  const state = transition || live?.state || session.state;
  useEffect(() => {
    if (live?.state && live.state !== 'draft') setTransition(null);
  }, [live?.state]);
  const draft = state === 'draft',
    active = inProgress(state);
  const participant = participantModes.includes(session.protocol),
    withReference = ['walk', 'flexion'].includes(session.protocol);
  const activeOther = Boolean(activeId && activeId !== session.id);
  const refReady =
    !withReference ||
    ref === 'relative' ||
    (ref === 'anatomical' &&
      angle.trim() !== '' &&
      Number.isFinite(Number(angle)) &&
      Number(angle) >= -90 &&
      Number(angle) <= 180 &&
      confirmed);
  const scan = async () => {
    setBusy('scan');
    setError('');
    setScanned(false);
    try {
      const items = await api('/api/devices');
      setDevices(items);
      setScanned(true);
      setAddresses((previous) =>
        Object.fromEntries(
          roles.map((role) => [
            role,
            items.some((i) => i.role === role && i.address === previous[role]) ? previous[role] : '',
          ]),
        ),
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };
  const start = async () => {
    setError('');
    setBusy('start');
    const payload = { addresses: Object.fromEntries(Object.entries(addresses).filter(([, v]) => v)) };
    const useBrowserCamera = mode === 'combined' && !external;
    if (useBrowserCamera) payload.camera_handshake = true;
    if (withReference && ref === 'relative') payload.relative_only = true;
    if (withReference && ref === 'anatomical') {
      payload.standing_goniometer_deg = Number(angle);
      payload.goniometer_same_zero_pose = confirmed;
    }
    try {
      if (useBrowserCamera) recorder.arm();
      const data = await api(sidPath(session.id, 'start'), 'POST', payload);
      if (useBrowserCamera) recorder.watchWearables(session);
      setTransition(data?.state || 'connecting');
      await onRefresh();
    } catch (err) {
      if (useBrowserCamera) recorder.releaseArm('The pods could not start. Retry or finish the walk with the camera.');
      setError(err.message);
    } finally {
      setBusy('');
    }
  };
  const stop = async () => {
    setBusy('stop');
    setError('');
    try {
      const data = await api(sidPath(session.id, 'stop'), 'POST', {});
      setTransition(data?.state || 'stopped');
      setStopping(false);
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      <div className="content-actions">
        <div className="badge-row">
          <Badge value={state} />
          <span className="muted">
            {session.duration_s != null && session.duration_s + ' s'}{' '}
            {session.leg && ' · ' + session.leg + ' leg'}
          </span>
        </div>
        <Action onClick={() => go('capture', { new: 1 })}>
          <Plus size={16} /> New session
        </Action>
      </div>
      {withCamera && <WalkCamera session={session} mode={mode} state={state} camera={camera}
        recorder={recorder} external={external} setExternal={setExternal} go={go} onSaved={onRefresh} />}
      {!cameraOnly && <CalibrationLink profile={preflight.data?.active} go={go} />}
      {!cameraOnly && draft && (
        <Section
          title="Connect the hardware"
          subtitle={
            participant
              ? 'The receiver uses the boards attached to the selected calibration profile.'
              : 'Power both pods and keep other Bluetooth readers disconnected.'
          }
          icon={Bluetooth}
          action={
            <Action busy={busy === 'scan'} disabled={Boolean(busy)} onClick={scan}>
              <ScanLine size={16} /> Scan for pods
            </Action>
          }
        >
          <div className="form-body">
            <DeviceSelect
              devices={devices}
              addresses={addresses}
              setAddresses={setAddresses}
              profiled={participant}
              scanDone={scanned}
            />
            {withReference && (
              <fieldset className="consent">
                <legend>Standing reference</legend>
                <label>
                  <input
                    type="radio"
                    name="reference"
                    checked={ref === 'anatomical'}
                    onChange={() => setRef('anatomical')}
                  />
                  <span>
                    Record the goniometer zero pose.
                    <small>Use the signed anatomical knee angle in degrees. Flexion is positive.</small>
                  </span>
                </label>
                {ref === 'anatomical' && (
                  <div className="reference-inputs">
                    <label className="field limit">
                      Standing angle (°)
                      <input
                        type="number"
                        min="-90"
                        max="180"
                        step="any"
                        value={angle}
                        onChange={(e) => setAngle(e.target.value)}
                      />
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(e) => setConfirmed(e.target.checked)}
                      />
                      <span>Measured in the same quiet zero pose as the pods.</span>
                    </label>
                  </div>
                )}
                <label>
                  <input
                    type="radio"
                    name="reference"
                    checked={ref === 'relative'}
                    onChange={() => setRef('relative')}
                  />
                  <span>
                    Use relative motion only.
                    <small>
                      Timing can be retained. A verified angle rig also enables eligible range of motion. The
                      anatomical minimum knee angle is withheld.
                    </small>
                  </span>
                </label>
              </fieldset>
            )}
            <p className="protocol-note">{groups[session.protocol]?.note}</p>
            {participant && !preflight.data?.ready && (
              <div className="notice">
                {preflight.loading
                  ? 'Checking the calibration profile…'
                  : preflight.error ||
                    'Complete the bench and clock checks in Calibration before recording a participant.'}
              </div>
            )}
            {activeOther && (
              <div className="notice">
                Another session is using the receiver.{' '}
                <Action onClick={() => go('capture', { session: activeId })}>Open active session</Action>
              </div>
            )}
            <div className="actions">
              <Action
                tier="primary"
                busy={busy === 'start'}
                disabled={
                  Boolean(busy) || activeOther || !refReady || (participant && !preflight.data?.ready)
                    || (mode === 'combined' && !external && camera.phase !== 'ready')
                }
                onClick={start}
              >
                <Play size={16} /> {mode === 'combined' ? (external ? 'Start wearable recording' : 'Start camera and wearables') : 'Start recording'}
              </Action>
              {!withCamera && session.consent_video && <Action onClick={() => go('markers', { session: session.id })}>
                <Camera size={16} /> Camera markers
              </Action>}
            </div>
          </div>
        </Section>
      )}
      <Problem message={error || (!cameraOnly && (liveError || live?.error))} />
      {mode === 'combined' && live?.camera_handshake === 'camera_timeout_wearables_started' && (
        <div className="notice" role="status">
          The pods reached the camera timeout and started recording. Check the saved clip and its shared impacts before comparing the two timelines.
        </div>
      )}
      {!cameraOnly && !draft && (
        <>
          <Cue session={session} live={live} />
          {active && mode === 'combined' && <details className="walk-signal-drawer">
            <summary>Live wearable signals and packets · Thigh {live?.pods?.['KS-THIGH']?.packets ?? 0} · Shank {live?.pods?.['KS-SHANK']?.packets ?? 0}</summary>
            <Monitor session={session} live={live} error={liveError} go={go} inline />
          </details>}
          <Section
            title={active ? 'Recording controls' : 'Session actions'}
            subtitle={
              active
                ? 'Watch the raw streams and follow the timed operator cue.'
                : 'Inspect the quality checks and linked measurements for this trial.'
            }
            icon={active ? Radio : ListChecks}
          >
            <div className="form-body">
              <div className="actions">
                <Action
                  tier={active ? 'primary' : 'secondary'}
                  onClick={() => go('monitor', { session: session.id })}
                >
                  <Activity size={16} /> Signal monitor
                </Action>
                <Action onClick={() => go('markers', { session: session.id })}>
                  <Camera size={16} /> Camera markers
                </Action>
                {!active && ['bench', 'sync', 'rig'].includes(session.protocol) && (
                  <Action onClick={() => go('calibration', { session: session.id })}>
                    <ShieldCheck size={16} /> Continue calibration
                  </Action>
                )}
                {!active && (
                  <Action tier="primary" onClick={() => go('review', { session: session.id })}>
                    Review results <ArrowRight size={15} />
                  </Action>
                )}
                {active && !stopping && (
                  <Action tier="danger" onClick={() => setStopping(true)}>
                    <Square size={14} /> End early
                  </Action>
                )}
              </div>
              {active && stopping && (
                <div className="notice">
                  <span>End this recording now? The receiver keeps the samples collected so far.</span>
                  <Action tier="danger" busy={busy === 'stop'} onClick={stop}>
                    Stop recording
                  </Action>
                  <Action disabled={busy === 'stop'} onClick={() => setStopping(false)}>
                    Keep recording
                  </Action>
                </div>
              )}
            </div>
          </Section>
        </>
      )}
    </>
  );
}
