"""Private, transactional, local storage. A session ID is also its acquisition directory."""

import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4


class Conflict(ValueError):
    pass


def now():
    return datetime.now(UTC).isoformat(timespec="seconds")


def derive(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)


class Store:
    def __init__(self, home):
        self.home = Path(home).expanduser().resolve()
        self.home.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.sessions_dir = self.home / "sessions"
        self.sessions_dir.mkdir(mode=0o700, exist_ok=True)
        self.database = self.home / "workspace.sqlite3"
        with self.db() as con:
            con.execute("PRAGMA journal_mode=WAL")
            con.executescript("""
                CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS operator (id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL, salt BLOB NOT NULL, digest BLOB NOT NULL);
                CREATE TABLE IF NOT EXISTS tokens (digest TEXT PRIMARY KEY, expiry REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS participants (id TEXT PRIMARY KEY, document TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, participant_id TEXT REFERENCES participants(id),
                    created_at TEXT NOT NULL, state TEXT NOT NULL, quality TEXT, document TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS by_participant ON sessions(participant_id, created_at);
            """)
            con.execute(
                "INSERT OR IGNORE INTO settings VALUES ('installation',?)",
                (uuid4().hex,),
            )
            self.installation = con.execute(
                "SELECT value FROM settings WHERE key='installation'"
            ).fetchone()[0]
        os.chmod(self.database, 0o600)

    @contextmanager
    def db(self, immediate=False):
        con = sqlite3.connect(self.database, timeout=10)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys=ON")
        try:
            if immediate:
                con.execute("BEGIN IMMEDIATE")
            yield con
            con.commit()
        except BaseException:
            con.rollback()
            raise
        finally:
            con.close()

    def is_setup(self):
        with self.db() as con:
            return con.execute("SELECT 1 FROM operator").fetchone() is not None

    def setup(self, name, password):
        salt = secrets.token_bytes(16)
        digest = derive(password, salt)
        with self.db(immediate=True) as con:
            if con.execute("SELECT 1 FROM operator").fetchone():
                raise Conflict("This workspace already has an operator. Sign in.")
            con.execute("INSERT INTO operator VALUES (1,?,?,?)", (name, salt, digest))

    def login(self, name, password):
        with self.db() as con:
            row = con.execute("SELECT * FROM operator WHERE id=1").fetchone()
            if not row:
                return None
            good_password = hmac.compare_digest(
                derive(password, row["salt"]), row["digest"]
            )
            if name != row["name"] or not good_password:
                return None
            token = secrets.token_urlsafe(32)
            con.execute("DELETE FROM tokens WHERE expiry <= ?", (time.time(),))
            con.execute(
                "INSERT INTO tokens VALUES (?,?)",
                (self.token_hash(token), time.time() + 12 * 3600),
            )
            return token

    @staticmethod
    def token_hash(token):
        return hashlib.sha256(token.encode()).hexdigest()

    def operator(self, token):
        if not token:
            return None
        with self.db() as con:
            row = con.execute(
                "SELECT name FROM operator WHERE EXISTS (SELECT 1 FROM tokens WHERE digest=? AND expiry>?)",
                (self.token_hash(token), time.time()),
            ).fetchone()
        return {"name": row["name"]} if row else None

    def logout(self, token):
        with self.db() as con:
            con.execute(
                "DELETE FROM tokens WHERE digest=?", (self.token_hash(token or ""),)
            )

    def participants(self):
        with self.db() as con:
            return [
                json.loads(r[0])
                for r in con.execute(
                    "SELECT document FROM participants ORDER BY rowid DESC"
                )
            ]

    def participant(self, code):
        with self.db() as con:
            row = con.execute(
                "SELECT document FROM participants WHERE id=?", (code,)
            ).fetchone()
            return json.loads(row[0]) if row else None

    def add_participant(self, fields):
        with self.db(immediate=True) as con:
            code = fields.get("id")
            if not code:
                last = (
                    con.execute(
                        "SELECT MAX(CAST(substr(id,2) AS INTEGER)) FROM participants"
                    ).fetchone()[0]
                    or 0
                )
                code = f"P{last + 1:02d}"
            if con.execute("SELECT 1 FROM participants WHERE id=?", (code,)).fetchone():
                raise Conflict(f"Participant {code} already exists.")
            record = dict(fields, id=code, created_at=now())
            h, w = record.get("height_cm"), record.get("weight_kg")
            record["bmi"] = round(w / (h / 100) ** 2, 1) if h and w else None
            con.execute(
                "INSERT INTO participants VALUES (?,?)",
                (code, json.dumps(record, allow_nan=False)),
            )
            return record

    def add_session(self, fields, explicit_id=None, state="draft", quality=None):
        session_id = explicit_id or f"{fields['protocol'].upper()}_{uuid4().hex[:12]}"
        person = (
            self.participant(fields.get("participant_id"))
            if fields.get("participant_id")
            else None
        )
        if fields.get("participant_id") and person is None:
            raise ValueError("Choose an existing participant.")
        fields = {"capture_mode": "wearables", **fields}
        record = dict(
            fields,
            id=session_id,
            created_at=now(),
            consent_video=bool(person and person["consent_video"]),
            consent_cloud=bool(person and person["consent_cloud"]),
        )
        try:
            with self.db() as con:
                con.execute(
                    "INSERT INTO sessions VALUES (?,?,?,?,?,?)",
                    (
                        session_id,
                        record.get("participant_id"),
                        record["created_at"],
                        state,
                        quality,
                        json.dumps(record),
                    ),
                )
        except sqlite3.IntegrityError as exc:
            raise Conflict("This session already exists.") from exc
        return dict(record, state=state, quality=quality)

    @staticmethod
    def decode_session(row):
        return dict(
            {"capture_mode": "wearables", **json.loads(row["document"])}, state=row["state"], quality=row["quality"]
        )

    def session(self, sid):
        with self.db() as con:
            row = con.execute("SELECT * FROM sessions WHERE id=?", (sid,)).fetchone()
            return self.decode_session(row) if row else None

    def sessions(self, participant=None):
        with self.db() as con:
            if participant is not None:
                rows = con.execute(
                    "SELECT * FROM sessions WHERE participant_id=? ORDER BY created_at DESC,rowid DESC",
                    (participant,),
                )
            else:
                rows = con.execute(
                    "SELECT * FROM sessions ORDER BY created_at DESC,rowid DESC"
                )
            return [self.decode_session(r) for r in rows]

    def update(self, sid, state, quality=None):
        with self.db() as con:
            con.execute(
                "UPDATE sessions SET state=?,quality=? WHERE id=?",
                (state, quality, sid),
            )

    def reserve(self, sid):
        with self.db(immediate=True) as con:
            running = con.execute(
                "SELECT id FROM sessions WHERE state IN ('recording','connecting')"
            ).fetchone()
            if running:
                raise Conflict(f"Session {running['id']} already has the pods.")
            result = con.execute(
                "UPDATE sessions SET state='connecting' WHERE id=? AND state='draft'",
                (sid,),
            )
            if result.rowcount != 1:
                raise Conflict(
                    "This recording has already started. Create a new session for a repeat."
                )
