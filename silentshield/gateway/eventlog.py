"""Phase 4: the gateway's logbook (SQLite).

Every decision is written down with a reason, so the system can always explain
why a message was trusted or rejected (promised in Round 1). Alerts go in a
separate table for the operator / UI.

Uses ":memory:" by default (fast, for simulation and tests); pass a file path
to keep the log on disk.

check_same_thread=False: the live API (Phase 9) creates the log in one thread
and reads it from the web server's thread. That is safe here because only one
piece of code touches the log at a time (the API holds a lock around the sim).
"""

from __future__ import annotations

import sqlite3

SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
    id        INTEGER PRIMARY KEY,
    t         REAL    NOT NULL,      -- simulation minute
    device_id INTEGER,
    counter   INTEGER,
    msg_class TEXT,
    accepted  INTEGER NOT NULL,      -- 1 = accepted, 0 = rejected
    reason    TEXT    NOT NULL,
    detail    TEXT
);
CREATE INDEX IF NOT EXISTS events_device ON events(device_id, t);
CREATE INDEX IF NOT EXISTS events_reason ON events(reason);

CREATE TABLE IF NOT EXISTS alerts (
    id        INTEGER PRIMARY KEY,
    t         REAL    NOT NULL,
    device_id INTEGER,
    kind      TEXT    NOT NULL,
    detail    TEXT
);
"""


class EventLog:
    def __init__(self, path: str = ":memory:"):
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.executescript(SCHEMA)

    # The prepared demo city is saved to disk with pickle (api/demo_prep.py). A database connection
    # can't be pickled, so the whole in-memory database travels as bytes (sqlite3 serialize).
    def __getstate__(self) -> dict:
        self.db.commit()
        return {"image": self.db.serialize()}

    def __setstate__(self, state: dict) -> None:
        self.db = sqlite3.connect(":memory:", check_same_thread=False)
        self.db.deserialize(state["image"])

    def event(self, t: float, device_id: int | None, counter: int | None, msg_class: str | None,
              accepted: bool, reason: str, detail: str = "") -> None:
        self.db.execute(
            "INSERT INTO events (t, device_id, counter, msg_class, accepted, reason, detail) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (t, device_id, counter, msg_class, int(accepted), reason, detail),
        )

    def alert(self, t: float, device_id: int | None, kind: str, detail: str = "") -> None:
        self.db.execute("INSERT INTO alerts (t, device_id, kind, detail) VALUES (?, ?, ?, ?)",
                        (t, device_id, kind, detail))

    def commit(self) -> None:
        self.db.commit()

    # ------------------------------------------------------------ queries (for UI and tests)
    def reason_counts(self) -> dict[str, int]:
        rows = self.db.execute("SELECT reason, COUNT(*) FROM events GROUP BY reason ORDER BY 2 DESC")
        return dict(rows.fetchall())

    def alerts(self) -> list[tuple[float, int | None, str, str]]:
        return self.db.execute("SELECT t, device_id, kind, detail FROM alerts ORDER BY id").fetchall()

    def recent(self, limit: int = 20) -> list[tuple]:
        return self.db.execute(
            "SELECT t, device_id, counter, msg_class, accepted, reason, detail "
            "FROM events ORDER BY id DESC LIMIT ?", (limit,)).fetchall()

    def events_since(self, after_id: int = 0, limit: int = 200,
                     device_id: int | None = None) -> list[dict]:
        """Events newer than `after_id` (oldest first), for the live feed and the UI log."""
        sql = ("SELECT id, t, device_id, counter, msg_class, accepted, reason, detail "
               "FROM events WHERE id > ?")
        args: list = [after_id]
        if device_id is not None:
            sql += " AND device_id = ?"
            args.append(device_id)
        sql += " ORDER BY id LIMIT ?"
        args.append(limit)
        cols = ("id", "t", "device_id", "counter", "msg_class", "accepted", "reason", "detail")
        return [dict(zip(cols, r)) | {"accepted": bool(r[5])}
                for r in self.db.execute(sql, args).fetchall()]

    def latest_events(self, limit: int = 50, device_id: int | None = None) -> list[dict]:
        """The newest `limit` events, oldest first."""
        where = " WHERE device_id = ?" if device_id is not None else ""
        args = ([device_id] if device_id is not None else []) + [limit]
        ids = [r[0] for r in self.db.execute(
            f"SELECT id FROM events{where} ORDER BY id DESC LIMIT ?", args).fetchall()]
        if not ids:
            return []
        return self.events_since(min(ids) - 1, limit, device_id)

    def alerts_since(self, after_id: int = 0) -> list[dict]:
        cols = ("id", "t", "device_id", "kind", "detail")
        rows = self.db.execute("SELECT id, t, device_id, kind, detail FROM alerts WHERE id > ? ORDER BY id",
                               (after_id,)).fetchall()
        return [dict(zip(cols, r)) for r in rows]

    def last_event_id(self) -> int:
        return self.db.execute("SELECT COALESCE(MAX(id), 0) FROM events").fetchone()[0]

    def for_device(self, device_id: int) -> list[tuple]:
        return self.db.execute(
            "SELECT t, counter, accepted, reason, detail FROM events WHERE device_id = ? ORDER BY id",
            (device_id,)).fetchall()
