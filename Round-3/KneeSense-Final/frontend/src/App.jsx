import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Camera,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  FileChartColumn,
  FolderClock,
  GitCompareArrows,
  Grid2X2,
  House,
  Layers3,
  LogOut,
  Menu,
  Radio,
  RefreshCw,
  ShieldCheck,
  Signal,
  SlidersHorizontal,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import {
  Action,
  Badge,
  Brand,
  Empty,
  Problem,
  Section,
  SessionTable,
  api,
  dateText,
  sessionName,
} from './shared.jsx';
import { Comparisons, History, Participants } from './Records.jsx';
import { Capture, NewSession } from './Capture.jsx';
import Monitor, { useLive } from './Monitor.jsx';
import Markers from './Markers.jsx';
import Review from './Review.jsx';
import Calibration from './Calibration.jsx';
import { activeWalkCamera } from './walkRecorder.js';
import heroImage from './assets/knee.jpg';

const pages = [
  ['overview', 'Overview', 'Workspace overview', House],
  ['participants', 'Participants', 'Participants', Users],
  ['history', 'Session history', 'Session history', FolderClock],
  ['calibration', 'Calibration', 'Hardware calibration', SlidersHorizontal],
  ['capture', 'Guided capture', 'Guided capture', Radio],
  ['monitor', 'Signal monitor', 'Signal monitor', Activity],
  ['markers', 'Camera analysis', 'Camera analysis', Camera],
  ['review', 'Quality review', 'Quality review', ClipboardCheck],
  ['reports', 'Reports', 'Session reports', FileChartColumn],
  ['compare', 'Comparisons', 'Compare recordings', GitCompareArrows],
];
const firstPages = ['overview', 'participants', 'history'];
const capturePages = ['calibration', 'capture', 'monitor', 'markers'];
const sections = [
  ['WORKSPACE', firstPages],
  ['ACQUISITION', capturePages],
  ['ANALYSIS', ['review', 'reports', 'compare']],
];
const help = {
  overview: 'Participant records, connected hardware and recent movement sessions.',
  participants: 'Coded study records, participant context and recording permissions.',
  history: 'Find a recorded trial and reopen its data, quality checks or report.',
  calibration: 'Verify the hardware profile before collecting participant measurements.',
  capture: 'Choose a camera, wearables, or both for the walking test.',
  monitor: 'Inspect actual pod notifications, raw IMU channels and four insole signals.',
  markers: 'Play the tracked walk, explore joint motion and align the shared taps.',
  review: 'Check measurement eligibility and supply the independent trial references.',
  reports: 'Read or print the operator and participant versions of a recorded session.',
  compare: 'Review changes across visits and descriptive differences between recordings.',
};
function readRoute() {
  const [candidate, search = ''] = window.location.hash.slice(1).split('?');
  const page = pages.some((row) => row[0] === candidate) ? candidate : 'overview';
  return { page, params: Object.fromEntries(new URLSearchParams(search)) };
}
function go(page, params = {}) {
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''));
  window.location.hash = page + (query.size ? '?' + query : '');
}
function Login({ setup, onSuccess }) {
  const [name, setName] = useState(''),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/auth/' + (setup ? 'setup' : 'login'), 'POST', { name: name.trim(), password });
      await onSuccess();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <section className="login-image">
        <Brand />
        <div className="login-art">
          <img src={heroImage} alt="Illustration of the thigh and shank sensors on a knee" />
        </div>
        <div className="login-caption">
          <h1>
            Walking &amp; movement
            <br />
            analysis
          </h1>
          <p>Record a walk, follow the joint motion and review the results on this laptop.</p>
        </div>
      </section>
      <section className="login-form">
        <div>
          <div className="auth-icon">
            <ShieldCheck size={24} />
          </div>
          <h2>{setup ? 'Set up your workspace' : 'Operator sign in'}</h2>
          <p>
            {setup
              ? 'Create the local operator account for this laptop.'
              : 'Sign in to access participant records and recording controls.'}
          </p>
          <form onSubmit={submit}>
            <label className="field">
              Operator name
              <input
                autoComplete="username"
                autoFocus
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
              />
            </label>
            <label className="field">
              Password
              <input
                autoComplete={setup ? 'new-password' : 'current-password'}
                type="password"
                minLength={setup ? 8 : undefined}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              {setup && <small>Use at least eight characters.</small>}
            </label>
            <Problem message={error} />
            <Action tier="primary" type="submit" busy={busy}>
              {setup ? 'Create operator account' : 'Sign in'} <ArrowRight size={16} />
            </Action>
          </form>
        </div>
      </section>
    </main>
  );
}
function Overview({ participants, sessions, go, open, activeId }) {
  const count = sessions.filter((s) => ['complete', 'stopped'].includes(s.state)).length;
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <span className="hero-pre">
            <Radio size={15} /> Guided acquisition
          </span>
          <h2>{activeId ? 'Recording in progress' : 'Record a walking test'}</h2>
          <p>
            {activeId
              ? 'Return to the active session to see the operator cues, pod streams and insole channels.'
              : 'Use a camera, the calibrated wearables, or both. Follow the recording through to its walking report.'}
          </p>
          <button
            className="hero-action"
            onClick={() => go('capture', activeId ? { session: activeId } : { new: 1 })}
          >
            {activeId ? 'Open active recording' : 'Prepare session'}
            <ArrowRight size={17} />
          </button>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="hero-grid" />
          <img src={heroImage} alt="" />
        </div>
      </section>
      <div className="stats-cards">
        {[
          [Users, 'Participants', participants.length, 'participants'],
          [ClipboardList, 'Saved sessions', sessions.length, 'history'],
          [ClipboardCheck, 'Finished recordings', count, 'history', { state: 'finished' }],
        ].map(([Icon, label, value, page, filters]) => (
          <button key={label} className="stat-card" onClick={() => go(page, filters)}>
            <span className="stat-icon">
              <Icon size={20} />
            </span>
            <span>
              <small>{label}</small>
              <strong>{value}</strong>
            </span>
            <ChevronRight size={15} className="stat-chevron" />
          </button>
        ))}
      </div>
      <div className="overview-layout">
        <Section
          title="Recent sessions"
          action={
            <button className="text-btn" onClick={() => go('history')}>
              View all <ArrowRight size={14} />
            </button>
          }
        >
          <SessionTable sessions={sessions.slice(0, 5)} open={open} />
        </Section>
        <Section title="Hardware setup">
          <div className="hardware-list">
            <div>
              <span>
                <Radio size={18} />
              </span>
              <p>
                <strong>Thigh pod</strong>
                <small>Three-axis accelerometer and gyroscope</small>
              </p>
            </div>
            <div>
              <span>
                <Layers3 size={18} />
              </span>
              <p>
                <strong>Shank pod and insole</strong>
                <small>Shank IMU and four wired FSR inputs</small>
              </p>
            </div>
            <div>
              <span>
                <Camera size={18} />
              </span>
              <p>
                <strong>Side-view camera</strong>
                <small>Automatic landmarks and independent timing</small>
              </p>
            </div>
            <button className="text-btn" onClick={() => go('calibration')}>
              Check hardware profile <ArrowRight size={14} />
            </button>
          </div>
        </Section>
      </div>
    </>
  );
}
function SessionPicker({ session, sessions, onChange }) {
  return (
    <div className="session-picker">
      <label>
        <span>
          <Layers3 size={15} /> Selected session
        </span>
        <select
          aria-label="Selected session"
          value={session?.id || ''}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">Choose a session</option>
          {sessions.map((s) => (
            <option value={s.id} key={s.id}>
              {sessionName(s)} · {dateText(s.visit_date || s.created_at)}
            </option>
          ))}
        </select>
      </label>
      {session && <Badge value={session.state} />}
    </div>
  );
}
function Workspace({ initial, onSignOut, refreshAuth }) {
  const [status, setStatus] = useState(initial),
    [records, setRecords] = useState({ participants: [], sessions: [] }),
    [error, setError] = useState(''),
    [loaded, setLoaded] = useState(false);
  const [route, setRoute] = useState(readRoute),
    [drawer, setDrawer] = useState(false),
    [signing, setSigning] = useState(false);
  const memoryKey = 'kneesense.active-selection.' + initial.operator.name;
  const [last, setLast] = useState(() => {
    try {
      return sessionStorage.getItem(memoryKey) || '';
    } catch {
      return '';
    }
  });
  const [extra, setExtra] = useState(null);
  const loadSeq = useRef(0),
    { page, params } = route;
  useEffect(() => {
    const apply = () => {
      setRoute(readRoute());
      setExtra(null);
      setDrawer(false);
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('hashchange', apply);
    return () => window.removeEventListener('hashchange', apply);
  }, []);
  useEffect(() => {
    if (!drawer) return;
    const escape = (e) => {
      if (e.key === 'Escape') setDrawer(false);
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [drawer]);
  const refresh = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const [fresh, participants, sessions] = await Promise.all([
        api('/api/status'),
        api('/api/participants'),
        api('/api/sessions'),
      ]);
      if (seq !== loadSeq.current) return;
      if (!fresh.operator) return refreshAuth();
      setStatus(fresh);
      setRecords({ participants, sessions });
      setError('');
      setLoaded(true);
    } catch (err) {
      if (seq === loadSeq.current) {
        setError(err.message);
      }
    }
  }, [refreshAuth]);
  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      ++loadSeq.current;
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);
  useEffect(() => {
    if (!params.session) return;
    setLast(params.session);
    try {
      sessionStorage.setItem(memoryKey, params.session);
    } catch {}
  }, [params.session, memoryKey]);
  const id = params.session || last || status.active_session_id || '';
  const session = records.sessions.find((s) => s.id === id) || (extra?.id === id ? extra : null);
  useEffect(() => {
    if (!id || !loaded || session) return;
    let current = true;
    api('/api/sessions/' + encodeURIComponent(id))
      .then((s) => {
        if (current) setExtra(s);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [id, loaded, session]);
  useEffect(() => {
    if (!status.active_session_id || ['capture', 'monitor'].includes(page)) return;
    const timer = window.setInterval(refresh, 4000);
    return () => window.clearInterval(timer);
  }, [status.active_session_id, page, refresh]);
  const selectionPages = ['capture', 'monitor', 'markers', 'review', 'reports'];
  const fresh = page === 'capture' && (params.new || (!session && !params.session));
  const needsSession = selectionPages.includes(page) && !fresh;
  const feed = useLive(id, Boolean(id) && !fresh && ['capture', 'monitor'].includes(page));
  const live =
    feed.data?.state === 'idle' && session ? { ...feed, data: { ...feed.data, state: session.state } } : feed;
  const previousLive = useRef({});
  useEffect(() => {
    if (!live.data?.state || !id) return;
    const before = previousLive.current[id];
    previousLive.current[id] = live.data.state;
    if ((before && before !== live.data.state) || (session && session.state !== live.data.state && !before))
      refresh();
  }, [live.data?.state, id, session, refresh]);
  const onSelect = async (s, view = 'capture') => {
    const key = typeof s === 'string' ? s : s?.id;
    if (!key) return refresh();
    if (typeof s === 'object') setExtra(s);
    setLast(key);
    try {
      sessionStorage.setItem(memoryKey, key);
    } catch {}
    go(view, { session: key });
    await refresh();
  };
  const open = (s) => {
    onSelect(s, ['draft', 'recording', 'connecting'].includes(s.state) ? 'capture' : s.protocol === 'walk' ? 'reports' : 'review');
  };
  async function signOut() {
    const camera = activeWalkCamera();
    if (camera) {
      go('capture', { session: camera });
      setError('Finish or save the open camera recording before signing out.');
      return;
    }
    setSigning(true);
    try {
      await api('/api/auth/logout', 'POST', {});
      onSignOut();
    } catch (err) {
      setError(err.message);
      setSigning(false);
    }
  }
  const selectId = (key) => {
    if (key) go(page, { session: key });
    else {
      setLast('');
      try {
        sessionStorage.removeItem(memoryKey);
      } catch {}
      go(page);
    }
  };
  const pageInfo = pages.find((p) => p[0] === page);
  const activeSession = status.active_session_id;
  const unavailable = (
    <Empty
      icon={ClipboardList}
      title={params.session ? 'Session unavailable' : 'Select a session'}
      detail="Choose a saved recording above or prepare a new session."
    >
      <Action onClick={() => go('capture', { new: 1 })}>
        Prepare session <ArrowRight size={15} />
      </Action>
    </Empty>
  );
  return (
    <div className="workspace">
      {drawer && (
        <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setDrawer(false)} />
      )}
      <aside className={'sidebar ' + (drawer ? 'shown' : '')}>
        <button className="brand-home" onClick={() => go('overview')} aria-label="KneeSense overview">
          <Brand />
        </button>
        <button
          className="mobile-close icon-btn"
          aria-label="Close navigation"
          onClick={() => setDrawer(false)}
        >
          <X size={19} />
        </button>
        <nav aria-label="Workspace navigation">
          {sections.map(([label, items]) => (
            <div className="nav-section" key={label}>
              <span>{label}</span>
              {items.map((key) => {
                const [, name, , Icon] = pages.find((p) => p[0] === key);
                return (
                  <button
                    key={key}
                    aria-current={page === key ? 'page' : undefined}
                    onClick={() => {
                      setDrawer(false);
                      go(
                        key,
                        selectionPages.includes(key) && (id || activeSession)
                          ? {
                              session:
                                ['capture', 'monitor'].includes(key) && activeSession ? activeSession : id,
                            }
                          : {},
                      );
                    }}
                  >
                    <Icon size={17} />
                    {name}
                    {key === 'capture' && activeSession && <i className="nav-pulse" />}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="operator">
          <span className="avatar">
            <UserRound size={18} />
          </span>
          <div>
            <strong>{initial.operator.name}</strong>
            <small>Local operator</small>
          </div>
          <button disabled={signing} onClick={signOut} aria-label="Sign out" title="Sign out">
            <LogOut size={16} />
          </button>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div>
            <button
              className="mobile-toggle icon-btn"
              aria-label="Open navigation"
              onClick={() => setDrawer(true)}
            >
              <Menu size={20} />
            </button>
            <Grid2X2 size={15} />
            <span>Workspace</span>
            <ChevronRight size={13} />
            <b>{pageInfo[1]}</b>
          </div>
          <span className="local-state">
            <i /> Local workspace
          </span>
        </header>
        <main className={'main-content page-' + page} id="main-content">
          <div className="page-title">
            <div>
              <h1>{pageInfo[2]}</h1>
              <p>{help[page]}</p>
            </div>
            {page === 'overview' && <span className="today">{dateText(new Date().toISOString())}</span>}
          </div>
          <Problem message={error} />
          {error && (
            <Action onClick={refresh}>
              <RefreshCw size={14} /> Retry workspace data
            </Action>
          )}
          {!loaded && !error && (
            <div className="loading" role="status">
              Loading workspace…
            </div>
          )}
          {loaded && (
            <>
              {needsSession && (
                <SessionPicker session={session} sessions={records.sessions} onChange={selectId} />
              )}
              {page === 'overview' && <Overview {...records} go={go} open={open} activeId={activeSession} />}
              {page === 'participants' && (
                <Participants
                  key={(params.add || '') + (params.participant || '')}
                  {...records}
                  go={go}
                  open={open}
                  reload={refresh}
                  initialAdd={Boolean(params.add)}
                  initialId={params.participant}
                />
              )}
              {page === 'history' && (
                <History
                  key={params.state || ''}
                  initialState={params.state}
                  sessions={records.sessions}
                  go={go}
                  open={open}
                />
              )}
              {page === 'compare' && <Comparisons {...records} />}
              {page === 'calibration' && (
                <Calibration session={session} onSaved={refresh} onSelect={onSelect} />
              )}
              {page === 'capture' &&
                (fresh ? (
                  <NewSession
                    key={JSON.stringify(params)}
                    protocols={status.protocols || []}
                    participants={records.participants}
                    defaults={params}
                    go={go}
                    activeId={activeSession}
                    onCreate={(s) => onSelect(s, 'capture')}
                  />
                ) : session ? (
                  <Capture
                    key={session.id}
                    session={session}
                    live={live.data}
                    liveError={live.error}
                    go={go}
                    activeId={activeSession}
                    onRefresh={refresh}
                  />
                ) : (
                  unavailable
                ))}
              {page === 'monitor' &&
                (session ? (
                  <Monitor key={session.id} session={session} live={live.data} error={live.error} go={go} />
                ) : (
                  unavailable
                ))}
              {page === 'markers' &&
                (session ? <Markers key={session.id} session={session} onSaved={refresh} go={go} /> : unavailable)}
              {['review', 'reports'].includes(page) &&
                (session ? (
                  <Review
                    key={session.id + page}
                    view={page}
                    session={session}
                    onSaved={refresh}
                    onSelect={onSelect}
                  />
                ) : (
                  unavailable
                ))}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
export default function App() {
  const [status, setStatus] = useState(null),
    [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      const s = await api('/api/status');
      setStatus(s);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener('ks-auth-expired', refresh);
    return () => window.removeEventListener('ks-auth-expired', refresh);
  }, [refresh]);
  if (!status)
    return (
      <main className="boot">
        <Brand />
        {error ? (
          <>
            <Problem message={error} />
            <Action onClick={refresh}>
              <RefreshCw size={16} /> Retry connection
            </Action>
          </>
        ) : (
          <p>Opening local workspace…</p>
        )}
      </main>
    );
  if (!status.operator)
    return <Login key={String(status.setup_required)} setup={status.setup_required} onSuccess={refresh} />;
  return <Workspace key={status.operator.name} initial={status} onSignOut={refresh} refreshAuth={refresh} />;
}
