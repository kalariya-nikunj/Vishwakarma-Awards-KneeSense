import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  Check,
  ChevronLeft,
  ClipboardList,
  Filter,
  GitCompareArrows,
  Plus,
  Search,
  ShieldCheck,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import {
  Action,
  Badge,
  Empty,
  Problem,
  Section,
  SessionTable,
  api,
  dateText,
  groups,
  protocolName,
  readable,
  sessionName,
  showNum,
} from './shared.jsx';

const blank = {
  id: '',
  age: '',
  sex: '',
  height_cm: '',
  weight_kg: '',
  symptoms: '',
  history: '',
  activity: '',
  consent: false,
  consent_video: false,
  consent_cloud: false,
};
const labelKey = {
  age: 'Age',
  sex: 'Sex',
  height_cm: 'Height (cm)',
  weight_kg: 'Weight (kg)',
  bmi: 'BMI (kg/m²)',
  activity: 'Usual activity',
  symptoms: 'Symptoms',
  history: 'Relevant history',
};
function ParticipantForm({ onCancel, onSaved }) {
  const [record, setRecord] = useState(blank);
  const [saving, setSaving] = useState(false),
    [error, setError] = useState('');
  const set = (key, value) => setRecord((previous) => ({ ...previous, [key]: value }));
  const bmi =
    Number(record.height_cm) > 0 && Number(record.weight_kg) > 0
      ? Number(record.weight_kg) / (Number(record.height_cm) / 100) ** 2
      : null;
  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const data = { ...record };
    for (const key of ['age', 'height_cm', 'weight_kg'])
      data[key] = record[key] === '' ? null : Number(record[key]);
    if (!data.id.trim()) delete data.id;
    else data.id = data.id.trim();
    try {
      const saved = await api('/api/participants', 'POST', data);
      await onSaved(saved);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="panel form-panel" onSubmit={submit}>
      <div className="panel-head">
        <div>
          <h2>Register participant</h2>
          <p>Use a study code. Keep direct identifiers out of free-text fields.</p>
        </div>
        <button type="button" className="icon-btn" aria-label="Close registration" onClick={onCancel}>
          <X size={18} />
        </button>
      </div>
      <div className="form-body">
        <div className="form-grid">
          <label className="field">
            Participant code <span className="optional">optional</span>
            <input
              value={record.id}
              onChange={(e) => set('id', e.target.value)}
              placeholder="Auto-assign or enter P01"
              pattern="P[0-9]{2,8}"
              title="Use P followed by 2–8 digits"
              maxLength={9}
            />
          </label>
          <label className="field">
            Age (years)
            <input
              type="number"
              min="0"
              max="120"
              step="1"
              value={record.age}
              onChange={(e) => set('age', e.target.value)}
            />
          </label>
          <label className="field">
            Sex
            <select aria-label="Sex" value={record.sex} onChange={(e) => set('sex', e.target.value)}>
              <option value="">Unspecified</option>
              <option value="female">Female</option>
              <option value="male">Male</option>
              <option value="other">Other</option>
              <option value="prefer not to say">Prefer not to say</option>
            </select>
          </label>
          <label className="field">
            Usual activity
            <input
              value={record.activity}
              onChange={(e) => set('activity', e.target.value)}
              maxLength={500}
              placeholder="e.g. Daily walking"
            />
          </label>
          <label className="field">
            Height (cm)
            <input
              type="number"
              min="0.1"
              max="300"
              step="0.1"
              value={record.height_cm}
              onChange={(e) => set('height_cm', e.target.value)}
            />
          </label>
          <label className="field">
            Weight (kg)
            <input
              type="number"
              min="0.1"
              max="700"
              step="0.1"
              value={record.weight_kg}
              onChange={(e) => set('weight_kg', e.target.value)}
            />
          </label>
          <div className="computed span-all">
            <span>Calculated BMI</span>
            <strong>
              {showNum(bmi)} <small>kg/m²</small>
            </strong>
          </div>
          <label className="field">
            Symptoms
            <textarea
              rows="2"
              value={record.symptoms}
              onChange={(e) => set('symptoms', e.target.value)}
              maxLength={2000}
            />
          </label>
          <label className="field">
            Relevant history
            <textarea
              rows="2"
              value={record.history}
              onChange={(e) => set('history', e.target.value)}
              maxLength={2000}
            />
          </label>
        </div>
        <fieldset className="consent">
          <legend>
            <ShieldCheck size={16} /> Recorded permissions
          </legend>
          <label>
            <input
              type="checkbox"
              required
              checked={record.consent}
              onChange={(e) => set('consent', e.target.checked)}
            />
            <span>
              Participant agreed to local study recording.<small>Required for a participant session.</small>
            </span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={record.consent_video}
              onChange={(e) => set('consent_video', e.target.checked)}
            />
            <span>Participant agreed to camera recording and marker analysis.</span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={record.consent_cloud}
              onChange={(e) => set('consent_cloud', e.target.checked)}
            />
            <span>Participant agreed to optional cloud storage of coded results.</span>
          </label>
        </fieldset>
        <Problem message={error} />
        <div className="actions">
          <Action type="submit" busy={saving} tier="primary">
            <Check size={16} /> Save participant
          </Action>
          <Action disabled={saving} onClick={onCancel}>
            Cancel
          </Action>
        </div>
      </div>
    </form>
  );
}
export function Participants({
  participants,
  sessions,
  reload,
  go,
  open,
  initialAdd = false,
  initialId = '',
}) {
  const [adding, setAdding] = useState(initialAdd),
    [query, setQuery] = useState(''),
    [selected, setSelected] = useState(initialId);
  const current = participants.find((p) => p.id === selected);
  const shown = participants.filter((p) => String(p.id).toLowerCase().includes(query.trim().toLowerCase()));
  if (adding)
    return (
      <ParticipantForm
        onCancel={() => setAdding(false)}
        onSaved={async (p) => {
          await reload();
          setAdding(false);
          setSelected(p.id);
        }}
      />
    );
  if (current) {
    const related = sessions.filter((s) => s.participant_id === current.id);
    return (
      <>
        <div className="content-actions">
          <Action onClick={() => setSelected('')}>
            <ChevronLeft size={16} /> Directory
          </Action>
          <Action tier="primary" onClick={() => go('capture', { participant: current.id, new: 1 })}>
            <Plus size={16} /> New session
          </Action>
        </div>
        <Section title={current.id} subtitle="Coded participant record" icon={UserRound}>
          <div className="form-body">
            <dl className="detail-grid">
              {Object.entries(labelKey).map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{key === 'bmi' ? showNum(current.bmi) : readable(current[key])}</dd>
                </div>
              ))}
            </dl>
            <div className="badge-row">
              {[
                ['consent', 'Study'],
                ['consent_video', 'Video'],
                ['consent_cloud', 'Cloud'],
              ].map(([key, label]) => (
                <Badge key={key} value={current[key] ? 'pass' : 'pending'}>
                  {label} · {current[key] ? 'consented' : 'no consent'}
                </Badge>
              ))}
            </div>
          </div>
        </Section>
        <Section title="Participant sessions" subtitle={related.length + ' saved'}>
          <SessionTable sessions={related} open={open} />
        </Section>
      </>
    );
  }
  return (
    <Section
      title="Participant directory"
      subtitle={participants.length + ' coded records'}
      action={
        <Action tier="primary" onClick={() => setAdding(true)}>
          <Plus size={17} /> Register participant
        </Action>
      }
    >
      <div className="tools-line">
        <label className="search">
          <Search size={16} />
          <input
            aria-label="Search participant codes"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search participant codes"
          />
        </label>
      </div>
      {shown.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Participant</th>
                <th>Age</th>
                <th>BMI (kg/m²)</th>
                <th>Video consent</th>
                <th>Sessions</th>
                <th>
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id}>
                  <td>
                    <button className="table-link code" onClick={() => setSelected(p.id)}>
                      {p.id}
                    </button>
                  </td>
                  <td>{p.age == null ? '—' : p.age + ' y'}</td>
                  <td>{showNum(p.bmi)}</td>
                  <td>{p.consent_video ? 'Granted' : 'No'}</td>
                  <td>{sessions.filter((s) => s.participant_id === p.id).length}</td>
                  <td>
                    <button
                      className="icon-btn"
                      aria-label={'Open participant ' + p.id}
                      onClick={() => setSelected(p.id)}
                    >
                      <ArrowRight size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          icon={Users}
          title={query ? 'No matching participants' : 'No participants registered'}
          detail={
            query
              ? 'Try a different study code.'
              : 'Register a participant before recording a walking, chair or flexion trial.'
          }
        />
      )}
    </Section>
  );
}
export function History({ sessions, open, go, initialState = '' }) {
  const [q, setQ] = useState(''),
    [protocol, setProtocol] = useState(''),
    [state, setState] = useState(initialState);
  const shown = sessions.filter(
    (s) =>
      (!protocol || s.protocol === protocol) &&
      (!state || (state === 'finished' ? ['complete', 'stopped'].includes(s.state) : s.state === state)) &&
      [s.id, s.participant_id, s.visit_id, protocolName(s.protocol)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q.toLowerCase().trim()),
  );
  return (
    <Section
      title="Recorded sessions"
      subtitle={shown.length + ' of ' + sessions.length + ' sessions'}
      action={
        <Action tier="primary" onClick={() => go('capture', { new: 1 })}>
          <Plus size={16} /> New session
        </Action>
      }
    >
      <div className="tools-line wrap">
        <label className="search">
          <Search size={16} />
          <input
            aria-label="Search sessions"
            placeholder="Search code, visit or session"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <select aria-label="Filter protocol" value={protocol} onChange={(e) => setProtocol(e.target.value)}>
          <option value="">All protocols</option>
          {Object.keys(groups).map((key) => (
            <option key={key} value={key}>
              {protocolName(key)}
            </option>
          ))}
        </select>
        <select aria-label="Filter session state" value={state} onChange={(e) => setState(e.target.value)}>
          <option value="">All states</option>
          <option value="finished">Finished recordings</option>
          {[...new Set(sessions.map((s) => s.state))].sort().map((key) => (
            <option key={key}>{key}</option>
          ))}
        </select>
      </div>
      <SessionTable sessions={shown} open={open} />
    </Section>
  );
}
export function Comparisons({ sessions, participants }) {
  const candidates = sessions.filter((s) => s.participant_id && s.protocol === 'walk');
  const [first, setFirst] = useState(''),
    [second, setSecond] = useState(''),
    [pid, setPid] = useState('');
  const [result, setResult] = useState(null),
    [visits, setVisits] = useState(null),
    [error, setError] = useState(''),
    [visitError, setVisitError] = useState('');
  useEffect(() => {
    let current = true;
    setError('');
    setResult(null);
    if (first && second && first !== second)
      api('/api/compare?' + new URLSearchParams({ first, second }))
        .then((r) => {
          if (current) setResult(r);
        })
        .catch((e) => {
          if (current) setError(e.message);
        });
    return () => {
      current = false;
    };
  }, [first, second]);
  useEffect(() => {
    let current = true;
    setVisitError('');
    setVisits(null);
    if (pid)
      api('/api/visits?' + new URLSearchParams({ participant_id: pid }))
        .then((r) => {
          if (current) setVisits(r);
        })
        .catch((e) => {
          if (current) setVisitError(e.message);
        });
    return () => {
      current = false;
    };
  }, [pid]);
  const label = (s) => {
    const p = participants.find((row) => row.id === s.participant_id);
    return (
      sessionName(s) +
      ' · ' +
      dateText(s.visit_date) +
      ' · ' +
      (p?.age != null ? p.age + ' y' : 'age unrecorded')
    );
  };
  return (
    <>
      <Section
        title="Compare two sessions"
        subtitle="Choose two comfortable walking recordings on the same side. Age is the recorded participant age."
        icon={GitCompareArrows}
      >
        <div className="form-body">
          <div className="form-grid">
            {[
              [first, setFirst, 'First recording', second],
              [second, setSecond, 'Second recording', first],
            ].map(([value, set, name, other]) => (
              <label key={name} className="field">
                {name}
                <select aria-label={name} value={value} onChange={(e) => set(e.target.value)}>
                  <option value="">Select recording</option>
                  {candidates
                    .filter(
                      (s) =>
                        s.id !== other &&
                        (!other || candidates.find((row) => row.id === other)?.leg === s.leg),
                    )
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {label(s)}
                      </option>
                    ))}
                </select>
              </label>
            ))}
          </div>
          <Problem message={error} />
        </div>
        {result ? (
          <>
            <div className="comparison-info">
              <Badge value="ready">{readable(result.kind)}</Badge>
              <p>{result.note}</p>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Measurement</th>
                    <th>First</th>
                    <th>Second</th>
                    <th>Difference</th>
                    <th>Interpretation</th>
                  </tr>
                </thead>
                <tbody>
                  {(result.rows || []).map((r) => (
                    <tr key={r.key}>
                      <td>
                        {r.label}
                        <small>{r.unit}</small>
                      </td>
                      <td>{showNum(r.first, 3)}</td>
                      <td>{showNum(r.second, 3)}</td>
                      <td>{showNum(r.delta, 3)}</td>
                      <td>{r.reason || 'Paired values available'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          !error && (
            <Empty
              icon={GitCompareArrows}
              title={first && second ? 'Reading comparison…' : 'Select a pair of recordings'}
              detail="Between-participant differences describe these recordings. They do not estimate age or osteoarthritis."
            />
          )
        )}
      </Section>
      <Section
        title="Walking measurements across visits"
        subtitle="Visit means use three comparable comfortable walking passes. Speed change is relative to the eligible baseline visit."
        icon={CalendarDays}
      >
        <div className="form-body compact">
          <label className="field limit">
            Participant
            <select aria-label="Participant" value={pid} onChange={(e) => setPid(e.target.value)}>
              <option value="">Select participant</option>
              {participants.map((p) => (
                <option key={p.id}>{p.id}</option>
              ))}
            </select>
          </label>
          <Problem message={visitError} />
        </div>
        {visits?.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Visit</th>
                  <th>Date</th>
                  <th>Leg</th>
                  <th>Passes</th>
                  <th>Mean speed (m/s)</th>
                  <th>Speed change (m/s)</th>
                  <th>Mean late-stance minimum knee flexion (°)</th>
                  <th>Mean stride knee range (°)</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {visits.map((v, i) => (
                  <tr key={v.visit_id + '-' + v.leg + '-' + i}>
                    <td>{v.visit_id}</td>
                    <td>{dateText(v.visit_date)}</td>
                    <td>{v.leg}</td>
                    <td>{v.n_passes ?? '—'}</td>
                    <td>{showNum(v.mean_speed, 3)}</td>
                    <td>{showNum(v.change, 3)}</td>
                    <td>{showNum(v.means?.late_stance_min_knee_flexion_deg, 2)}</td>
                    <td>{showNum(v.means?.stride_knee_rom_deg, 2)}</td>
                    <td>{v.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          visits && <Empty icon={ClipboardList} title="No walking visits available" />
        )}
      </Section>
    </>
  );
}
