import React from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Clock3,
  Database,
  Footprints,
  Layers3,
  LoaderCircle,
  Radio,
  Users,
} from 'lucide-react';

export const roles = ['KS-THIGH', 'KS-SHANK'];
export const groups = {
  bench: {
    name: 'Bench response',
    icon: Layers3,
    note: 'Place both pods on a table with the insole unloaded. Follow each tilt, press and release cue.',
  },
  sync: {
    name: 'Clock alignment',
    icon: Clock3,
    note: 'Secure both pods on the same rigid object. Follow the shared taps, rotations and still periods.',
  },
  rig: {
    name: 'Angle reference rig',
    icon: Layers3,
    note: 'Mount the pods on the goniometer rig. Match the reference angle and orientation prompted by the calibration workflow.',
  },
  walk: {
    name: 'Comfortable 10 m walk',
    icon: Footprints,
    note: 'Mark the 10 m course. Fit both pods and the insole to the same side. Have an observer time the torso crossings.',
  },
  chair: {
    name: '30-second chair stand',
    icon: Users,
    note: 'Use a stable chair. Arrange an observer to count completed stands during the timed 30-second interval.',
  },
  flexion: {
    name: 'Flexion check',
    icon: Activity,
    note: 'Prepare the angle reference and identify the zero pose. Record the reference alongside the flexion trial.',
  },
};
export const readable = (value) => {
  if (value == null || value === '') return '—';
  return String(value).replaceAll('_', ' ');
};
export function dateText(stamp, short = false) {
  if (!stamp) return '—';
  // Interpret date-only visit values as local calendar dates.
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(stamp) ? stamp + 'T12:00:00' : stamp);
  if (Number.isNaN(date.getTime())) return String(stamp);
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(short ? {} : { year: 'numeric' }),
  });
}
export function localDate() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}
export const protocolName = (id) => groups[id]?.name || readable(id);
export const sidPath = (id, tail = '') =>
  '/api/sessions/' + encodeURIComponent(id) + (tail ? '/' + tail : '');
export const inProgress = (value) => ['connecting', 'recording'].includes(value);
export function showNum(value, places = 1) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Number(value.toFixed(places)).toLocaleString()
    : '—';
}
export function sessionName(s) {
  if (!s) return '';
  return [
    s.participant_id || 'Hardware',
    protocolName(s.protocol),
    s.visit_id,
    s.leg,
    s.trial != null ? 'Trial ' + s.trial : null,
  ]
    .filter(Boolean)
    .join(' · ');
}
export async function api(path, method = 'GET', body) {
  const options = {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('The laptop receiver is unreachable. Check that the KneeSense app is running.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/api/auth/'))
      window.dispatchEvent(new Event('ks-auth-expired'));
    const detail = result?.detail;
    let message =
      typeof detail === 'string'
        ? detail
        : Array.isArray(detail)
          ? detail.map((d) => (d.loc?.slice(-1)[0] || 'Input') + ' ' + (d.msg || 'is invalid')).join('. ')
          : '';
    throw new Error(message || 'Receiver returned HTTP ' + response.status + '.');
  }
  if (result === null && response.status !== 204)
    throw new Error('The receiver returned an unreadable response.');
  return result;
}
export function Brand() {
  return (
    <div className="brand">
      <span className="brand-symbol">
        <Activity size={24} strokeWidth={2.8} aria-hidden="true" />
      </span>
      <div>
        <strong>
          Knee<span>Sense</span>
        </strong>
        <small>Motion workspace</small>
      </div>
    </div>
  );
}
export function Badge({ value, children }) {
  const text = children || readable(value);
  const status = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '');
  return (
    <span className={'badge s-' + status}>
      <i aria-hidden="true" />
      {text}
    </span>
  );
}
export function Problem({ message }) {
  return message ? (
    <div className="alert" role="alert">
      <AlertCircle size={18} />
      <span>{message}</span>
    </div>
  ) : null;
}
export function Empty({ icon: Icon = Database, title, detail, children }) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon size={23} />
      </span>
      <strong>{title}</strong>
      {detail && <p>{detail}</p>}
      {children}
    </div>
  );
}
export function Section({ title, subtitle, action, icon: Icon, children, className = '' }) {
  return (
    <section className={'panel ' + className}>
      <div className="panel-head">
        <div>
          {Icon && (
            <span className="section-symbol">
              <Icon size={17} />
            </span>
          )}
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
export function Action({ children, busy = false, tier = 'secondary', className = '', ...props }) {
  return (
    <button
      type="button"
      className={'btn ' + tier + ' ' + className}
      {...props}
      disabled={props.disabled || busy}
    >
      {busy && <LoaderCircle className="spin" size={15} />} {children}
    </button>
  );
}
export function SessionTable({ sessions, open, emptyAction }) {
  if (!sessions.length)
    return (
      <Empty
        icon={Radio}
        title="No sessions in this view"
        detail="A saved session appears here as soon as you create it."
      >
        {emptyAction}
      </Empty>
    );
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Recording</th>
            <th>Participant</th>
            <th>Visit date</th>
            <th>Side</th>
            <th>State</th>
            <th>
              <span className="sr-only">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((s) => (
            <tr key={s.id}>
              <td>
                <button className="table-link" onClick={() => open(s)}>
                  {protocolName(s.protocol)}
                </button>
                <small>
                  {s.visit_id || s.id}
                  {s.trial != null ? ' · Trial ' + s.trial : ''}
                </small>
              </td>
              <td className="code">{s.participant_id || 'Hardware'}</td>
              <td>{dateText(s.visit_date || s.created_at)}</td>
              <td className="capitalize">{readable(s.leg)}</td>
              <td>
                <Badge value={s.state} />
              </td>
              <td>
                <button className="icon-btn" aria-label={'Open ' + sessionName(s)} onClick={() => open(s)}>
                  <ArrowRight size={16} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
