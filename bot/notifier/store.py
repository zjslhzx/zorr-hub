"""SQLite spawn/death/restart state with a monotonic change cursor.

Schema v2 stores explicit queryable columns alongside the canonical JSON
payload. The ``spawns`` table keeps the current projection of every retained
spawn (spawned or defeated). The ``restarts`` table keeps the latest restart
announcement per Discord message. The ``changes`` table is an append-only
delivery log used as the cursor. A death mutates the existing spawn row and
appends a change; it never creates a second row or reuses the stable event key.
"""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCHEMA_VERSION = "2"

SPAWN_COLUMNS = [
    ("channel_id", "TEXT"),
    ("mob", "TEXT"),
    ("mob_name", "TEXT"),
    ("known", "INTEGER DEFAULT 1"),
    ("rarity", "INTEGER"),
    ("rarity_name", "TEXT"),
    ("variant", "TEXT"),
    ("variant_name", "TEXT"),
    ("type", "TEXT DEFAULT 'spawn'"),
    ("dead", "INTEGER DEFAULT 0"),
    ("killed_by", "TEXT"),
    ("damage_pct", "REAL"),
    ("name", "TEXT"),
    ("created_at", "TEXT"),
    ("killed_at", "TEXT"),
]


def _defaults(payload: dict) -> dict:
    """Backfill lifecycle and tolerant-parser fields for older payloads."""
    payload.setdefault("type", "spawn")
    payload.setdefault("dead", False)
    payload.setdefault("killedBy", None)
    payload.setdefault("killedAt", None)
    payload.setdefault("damagePct", None)
    payload.setdefault("channelId", "")
    payload.setdefault("mobName", "")
    payload.setdefault("rarityName", "")
    payload.setdefault("variantName", "")
    payload.setdefault("known", True)
    payload.setdefault("knownRarity", True)
    payload.setdefault("knownVariant", True)
    return payload


def _flat(payload: dict) -> dict:
    return {key: value for key, value in payload.items() if key not in ("id", "sequence")}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class EventStore:
    def __init__(self, path: str | Path, *, retention: int = 0,
                 change_retention: int = 0, restart_retention: int = 500) -> None:
        # 0 means unlimited retention (the default for a complete archive).
        self.retention = max(0, int(retention))
        self.change_retention = max(0, int(change_retention))
        self.restart_retention = max(1, int(restart_retention))
        memory = str(path) == ":memory:"
        if not memory:
            path = Path(path)
            path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path)
        if not memory:
            Path(path).chmod(0o600)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=NORMAL")
        self.db.execute("PRAGMA busy_timeout=5000")
        self._tx_depth = 0
        self.write_version = 0
        self._ensure_tables()
        self._migrate()
        self.db.commit()

    @contextmanager
    def transaction(self):
        """Group writes into one commit; nested calls join the outer transaction."""
        outer = self._tx_depth == 0
        self._tx_depth += 1
        try:
            yield
        except Exception:
            self._tx_depth -= 1
            if outer:
                self.db.rollback()
            raise
        else:
            self._tx_depth -= 1
            if outer:
                self.db.commit()

    @contextmanager
    def batch(self):
        """Batch ingestion/backfill writes into a single SQLite commit."""
        with self.transaction():
            yield

    # -- schema -----------------------------------------------------------

    def _ensure_tables(self) -> None:
        columns = "".join(f", {name} {decl}" for name, decl in SPAWN_COLUMNS)
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS spawns (id INTEGER PRIMARY KEY AUTOINCREMENT, "
            f"event_key TEXT NOT NULL UNIQUE, payload TEXT NOT NULL{columns})"
        )
        existing = {row[1] for row in self.db.execute("PRAGMA table_info(spawns)")}
        for name, decl in SPAWN_COLUMNS:
            if name not in existing:
                self.db.execute(f"ALTER TABLE spawns ADD COLUMN {name} {decl}")
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS changes (id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "spawn_id INTEGER NOT NULL, event_key TEXT NOT NULL, payload TEXT NOT NULL)"
        )
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS restarts (id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "event_key TEXT NOT NULL UNIQUE, payload TEXT NOT NULL)"
        )
        self.db.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS dead_letters (id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "channel_id TEXT, message_id TEXT, created_at TEXT, reason TEXT, text TEXT)"
        )
        self.db.execute("CREATE INDEX IF NOT EXISTS changes_event_key ON changes(event_key)")
        self.db.execute("CREATE INDEX IF NOT EXISTS changes_spawn ON changes(spawn_id)")
        self.db.execute("CREATE INDEX IF NOT EXISTS spawns_created ON spawns(created_at)")
        self.db.execute("CREATE INDEX IF NOT EXISTS spawns_mob ON spawns(mob)")
        self.db.execute("CREATE INDEX IF NOT EXISTS spawns_killed_by ON spawns(killed_by)")
        self.db.execute("CREATE INDEX IF NOT EXISTS spawns_channel ON spawns(channel_id)")
        self.db.execute("CREATE INDEX IF NOT EXISTS spawns_dead ON spawns(dead)")
        self.db.execute("CREATE INDEX IF NOT EXISTS spawns_rarity ON spawns(rarity)")
        self.db.execute("CREATE INDEX IF NOT EXISTS spawns_variant ON spawns(variant)")
        self.db.execute("CREATE INDEX IF NOT EXISTS dead_letters_message ON dead_letters(message_id)")

    def _migrate(self) -> None:
        """Migrate legacy v1 databases in place, preserving IDs and cursors."""
        with self.transaction():
            marker = self.db.execute(
                "SELECT value FROM meta WHERE key = 'schema_version'"
            ).fetchone()
            if marker is None or marker[0] != SCHEMA_VERSION:
                rows = self.db.execute(
                    "SELECT id, event_key, payload FROM spawns ORDER BY id"
                ).fetchall()
                for spawn_id, event_key, raw in rows:
                    payload = _defaults(json.loads(raw))
                    if "sequence" not in payload:
                        # Legacy v1 rows become the initial spawn change at the
                        # same numeric cursor (IDs may be sparse).
                        payload["sequence"] = spawn_id
                        self.db.execute(
                            "INSERT OR IGNORE INTO changes(id, spawn_id, event_key, payload) "
                            "VALUES (?,?,?,?)",
                            (spawn_id, spawn_id, event_key,
                             json.dumps(_flat(payload), ensure_ascii=False)),
                        )
                    self._write_columns(spawn_id, payload)
                    self.db.execute(
                        "UPDATE spawns SET payload = ? WHERE id = ?",
                        (json.dumps(payload, ensure_ascii=False), spawn_id),
                    )
                self.db.execute(
                    "INSERT INTO meta(key, value) VALUES ('schema_version', ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (SCHEMA_VERSION,),
                )
            else:
                self._repair_unindexed_rows()

    def _repair_unindexed_rows(self) -> None:
        """Repair rows written by an older build without lifecycle fields."""
        rows = self.db.execute(
            "SELECT id, event_key, payload FROM spawns "
            "WHERE type IS NULL OR mob IS NULL AND name IS NULL"
        ).fetchall()
        for spawn_id, event_key, raw in rows:
            payload = _defaults(json.loads(raw))
            if "sequence" not in payload:
                sequence = self.db.execute(
                    "INSERT INTO changes(spawn_id, event_key, payload) VALUES (?,?,?)",
                    (spawn_id, event_key,
                     json.dumps(_flat(payload), ensure_ascii=False)),
                ).lastrowid
                payload["sequence"] = sequence
            self._write_columns(spawn_id, payload)
            self.db.execute(
                "UPDATE spawns SET payload = ? WHERE id = ?",
                (json.dumps(payload, ensure_ascii=False), spawn_id),
            )

    # -- column helpers ---------------------------------------------------

    @staticmethod
    def _column_values(payload: dict) -> tuple:
        known = 1 if payload.get("known", True) else 0
        dead = 1 if (payload.get("dead") or payload.get("type") == "death") else 0
        rarity = payload.get("rarity")
        if not isinstance(rarity, int):
            rarity = -1
        damage = payload.get("damagePct")
        if damage is not None:
            try:
                damage = float(damage)
            except (TypeError, ValueError):
                damage = None
        return (
            str(payload.get("channelId") or ""),
            str(payload.get("mob") or ""),
            str(payload.get("mobName") or ""),
            known,
            rarity,
            str(payload.get("rarityName") or ""),
            str(payload.get("variant") or ""),
            str(payload.get("variantName") or ""),
            "death" if dead else "spawn",
            dead,
            payload.get("killedBy"),
            damage,
            str(payload.get("name") or ""),
            payload.get("createdAt"),
            payload.get("killedAt"),
        )

    def _write_columns(self, spawn_id: int, payload: dict) -> None:
        assignments = ", ".join(f"{name} = ?" for name, _ in SPAWN_COLUMNS)
        self.db.execute(
            f"UPDATE spawns SET {assignments} WHERE id = ?",
            (*self._column_values(payload), spawn_id),
        )

    def _insert_spawn_row(self, event_key: str, payload: dict) -> int:
        names = ", ".join(name for name, _ in SPAWN_COLUMNS)
        placeholders = ", ".join("?" for _ in SPAWN_COLUMNS)
        return self.db.execute(
            f"INSERT INTO spawns(event_key, payload, {names}) "
            f"VALUES (?, ?, {placeholders})",
            (event_key, json.dumps(payload, ensure_ascii=False),
             *self._column_values(payload)),
        ).lastrowid

    # -- retention --------------------------------------------------------

    def _prune_spawns(self) -> None:
        if self.retention <= 0:
            return
        self.db.execute(
            "DELETE FROM spawns WHERE id < "
            "(SELECT id FROM spawns ORDER BY id DESC LIMIT 1 OFFSET ?)",
            (self.retention - 1,),
        )

    def _prune_changes(self) -> None:
        if self.change_retention <= 0:
            return
        self.db.execute(
            "DELETE FROM changes WHERE id < "
            "(SELECT id FROM changes ORDER BY id DESC LIMIT 1 OFFSET ?)",
            (self.change_retention - 1,),
        )

    def _prune_restarts(self) -> None:
        rows = self.db.execute("SELECT id, payload FROM restarts").fetchall()
        if len(rows) <= self.restart_retention:
            return
        items = [
            (restart_id, json.loads(payload).get("createdAt") or "")
            for restart_id, payload in rows
        ]
        items.sort(key=lambda item: (item[1], item[0]), reverse=True)
        for restart_id, _ in items[self.restart_retention:]:
            self.db.execute("DELETE FROM restarts WHERE id = ?", (restart_id,))

    def _prune_dead_letters(self) -> None:
        self.db.execute(
            "DELETE FROM dead_letters WHERE id < "
            "(SELECT id FROM dead_letters ORDER BY id DESC LIMIT 1 OFFSET 999)"
        )

    # -- low-level writes -------------------------------------------------

    def _append_change(self, spawn_id: int, event_key: str, payload: dict) -> dict:
        clean = _flat(payload)
        sequence = self.db.execute(
            "INSERT INTO changes(spawn_id, event_key, payload) VALUES (?,?,?)",
            (spawn_id, event_key, json.dumps(clean, ensure_ascii=False)),
        ).lastrowid
        self._prune_changes()
        self.write_version += 1
        return {**clean, "id": spawn_id, "sequence": sequence}

    def _write_projection(self, spawn_id: int, payload: dict) -> None:
        self.db.execute(
            "UPDATE spawns SET payload = ? WHERE id = ?",
            (json.dumps(payload, ensure_ascii=False), spawn_id),
        )
        self._write_columns(spawn_id, payload)

    def _write_restart_projection(self, restart_id: int, payload: dict) -> None:
        self.db.execute(
            "UPDATE restarts SET payload = ? WHERE id = ?",
            (json.dumps(payload, ensure_ascii=False), restart_id),
        )

    # -- writes -----------------------------------------------------------

    def add(self, event: dict) -> dict | None:
        """Backward-compatible entry point; dispatches by event type."""
        if event.get("type") == "restart":
            return self.add_restart(event)
        return self.add_death(event) if event.get("type") == "death" else self.add_spawn(event)

    def add_spawn(self, event: dict) -> dict | None:
        """Record a spawn. Duplicates and stale spawn payloads are ignored."""
        with self.transaction():
            row = self.db.execute(
                "SELECT id, payload FROM spawns WHERE event_key = ?", (event["key"],)
            ).fetchone()
            if row is not None:
                # Repeated spawn ingest (duplicate edits, backfill) is a no-op,
                # and a dead projection is terminal: never resurrect it.
                return None
            projection = _defaults(_flat(event))
            projection.update({"type": "spawn", "dead": False, "killedBy": None,
                               "killedAt": None, "damagePct": None})
            spawn_id = self._insert_spawn_row(event["key"], projection)
            change = self._append_change(spawn_id, event["key"], projection)
            projection["sequence"] = change["sequence"]
            self._write_projection(spawn_id, projection)
            self._prune_spawns()
            return {**projection, "id": spawn_id}

    def add_restart(self, event: dict) -> dict | None:
        """Record a server restart, updating the projection on later edits."""
        key = event["key"]
        incoming = _flat(event)
        with self.transaction():
            row = self.db.execute(
                "SELECT id, payload FROM restarts WHERE event_key = ?", (key,)
            ).fetchone()
            if row is not None:
                restart_id, raw = row
                existing = json.loads(raw)
                if incoming == {k: v for k, v in existing.items() if k not in ("id", "sequence")}:
                    return None
                merged = {**existing, **incoming}
                merged["key"] = existing.get("key", key)
                merged["createdAt"] = existing.get("createdAt") or incoming.get("createdAt")
                change = self._append_change(restart_id, key, merged)
                merged["sequence"] = change["sequence"]
                self._write_restart_projection(restart_id, merged)
                return {**merged, "id": restart_id}

            projection = _flat(event)
            restart_id = self.db.execute(
                "INSERT INTO restarts(event_key, payload) VALUES (?,?)",
                (key, json.dumps(projection, ensure_ascii=False)),
            ).lastrowid
            change = self._append_change(restart_id, key, projection)
            projection["sequence"] = change["sequence"]
            self._write_restart_projection(restart_id, projection)
            self._prune_restarts()
            return {**projection, "id": restart_id}

    def add_death(self, event: dict) -> dict | None:
        """Mark a spawn dead in place, or project a death seen without a spawn."""
        with self.transaction():
            row = self.db.execute(
                "SELECT id, event_key, payload FROM spawns WHERE event_key = ?", (event["key"],)
            ).fetchone()
            if row is None:
                projection = _defaults(_flat(event))
                projection.update({"type": "death", "dead": True})
                spawn_id = self._insert_spawn_row(event["key"], projection)
                change = self._append_change(spawn_id, event["key"], projection)
                projection["sequence"] = change["sequence"]
                self._write_projection(spawn_id, projection)
                self._prune_spawns()
                return {**projection, "id": spawn_id}

            spawn_id, event_key, raw = row
            existing = _defaults(json.loads(raw))
            merged = self._merge_death(existing, event)
            if merged is None:
                return None
            merged["historical"] = bool(event.get("historical"))
            change = self._append_change(spawn_id, event_key, merged)
            merged["sequence"] = change["sequence"]
            self._write_projection(spawn_id, merged)
            return {**merged, "id": spawn_id}

    def _merge_death(self, existing: dict, event: dict) -> dict | None:
        incoming = _flat(event)
        if existing.get("dead"):
            # A correction may add a killer/damage, but the death time and
            # identity stay fixed. Repeated identical edits are no-ops.
            changed = False
            killer = incoming.get("killedBy")
            if killer and killer != existing.get("killedBy"):
                existing["killedBy"] = killer
                changed = True
            damage = incoming.get("damagePct")
            if damage is not None and damage != existing.get("damagePct"):
                existing["damagePct"] = damage
                changed = True
            killed_at = incoming.get("killedAt")
            if killed_at and not existing.get("killedAt"):
                existing["killedAt"] = killed_at
                changed = True
            if not changed:
                return None
            return existing
        merged = {**existing, **incoming}
        # The stable spawn identity and spawn time never move on death.
        merged["createdAt"] = existing.get("createdAt") or incoming.get("createdAt")
        merged["type"] = "death"
        merged["dead"] = True
        merged["killedBy"] = incoming.get("killedBy") or existing.get("killedBy")
        merged["killedAt"] = existing.get("killedAt") or incoming.get("killedAt")
        if incoming.get("damagePct") is not None:
            merged["damagePct"] = incoming.get("damagePct")
        else:
            merged["damagePct"] = existing.get("damagePct")
        return merged

    def add_dead_letter(self, *, channel_id: str = "", message_id: str = "",
                        created_at: str | None = None, reason: str = "unknown_format",
                        text: str = "") -> bool:
        """Store one unparseable suspected announcement (deduplicated)."""
        text = (text or "")[:2000]
        with self.transaction():
            if message_id:
                existing = self.db.execute(
                    "SELECT id FROM dead_letters WHERE message_id = ? AND reason = ?",
                    (message_id, reason),
                ).fetchone()
                if existing is not None:
                    return False
            self.db.execute(
                "INSERT INTO dead_letters(channel_id, message_id, created_at, reason, text) "
                "VALUES (?,?,?,?,?)",
                (str(channel_id or ""), str(message_id or ""),
                 created_at or _now(), reason, text),
            )
            self._prune_dead_letters()
            self.write_version += 1
        return True

    # -- reads ------------------------------------------------------------

    @property
    def cursor(self) -> int:
        return self.db.execute("SELECT COALESCE(MAX(id),0) FROM changes").fetchone()[0]

    @property
    def first_id(self) -> int:
        return self.db.execute("SELECT COALESCE(MIN(id),0) FROM changes").fetchone()[0]

    @staticmethod
    def _row_event(spawn_id: int, raw: str) -> dict:
        return {**_defaults(json.loads(raw)), "id": spawn_id}

    def latest(self, limit: int = 100, before_id: int | None = None) -> list[dict]:
        """Current projections (one row per message), oldest spawn ID first."""
        limit = max(1, int(limit))
        if before_id is not None:
            rows = self.db.execute(
                "SELECT id, payload FROM spawns WHERE id < ? ORDER BY id DESC LIMIT ?",
                (int(before_id), limit),
            ).fetchall()
        else:
            rows = self.db.execute(
                "SELECT id, payload FROM spawns ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
        return [self._row_event(spawn_id, payload) for spawn_id, payload in reversed(rows)]

    def snapshot_events(self, limit: int = 200) -> tuple[list[dict], int | None, int]:
        """Return latest-window projections plus older rows updated recently.

        The anchor is the oldest id of the regular latest window so history
        pagination stays contiguous even when a recently updated older spawn is
        included.
        """
        base = self.latest(limit)
        total = self.count()
        base_ids = {event["id"] for event in base}
        sequences = [event.get("sequence") for event in base]
        sequences = [int(value) for value in sequences if isinstance(value, (int, float))]
        extras: list[dict] = []
        if base and sequences:
            cutoff = min(sequences)
            rows = self.db.execute(
                "SELECT s.id, s.payload FROM spawns s "
                "WHERE s.id IN (SELECT spawn_id FROM changes WHERE id > ?) "
                "ORDER BY s.id DESC",
                (cutoff,),
            ).fetchall()
            extras = [
                self._row_event(spawn_id, payload)
                for spawn_id, payload in rows
                if spawn_id not in base_ids
            ]
        events = sorted(base + extras, key=lambda event: event["id"])
        anchor = base[0]["id"] if base else None
        return events, anchor, total

    def latest_restarts(self, limit: int = 100) -> list[dict]:
        """Current restart projections, newest restart first."""
        rows = self.db.execute(
            "SELECT id, payload FROM restarts "
            "ORDER BY COALESCE(json_extract(payload, '$.createdAt'), '') DESC, id DESC LIMIT ?",
            (max(1, int(limit)),),
        ).fetchall()
        return [{**json.loads(payload), "id": restart_id} for restart_id, payload in rows]

    def after(self, cursor: int) -> list[dict]:
        """Flat change records newer than the change cursor, chronologically."""
        rows = self.db.execute(
            "SELECT id, spawn_id, payload FROM changes WHERE id > ? ORDER BY id", (cursor,)
        ).fetchall()
        return [
            {**json.loads(payload), "id": spawn_id, "sequence": sequence}
            for sequence, spawn_id, payload in rows
        ]

    # -- filtering --------------------------------------------------------

    @staticmethod
    def _build_where(filters: dict | None, *, alias: str = "") -> tuple[str, list]:
        filters = filters or {}
        prefix = f"{alias}." if alias else ""
        clauses: list[str] = []
        params: list = []

        def add(clause: str, value) -> None:
            clauses.append(clause)
            params.append(value)

        q = str(filters.get("q") or "").strip()
        if q:
            like = f"%{q}%"
            clauses.append(
                f"({prefix}name LIKE ? OR {prefix}mob_name LIKE ? OR "
                f"{prefix}rarity_name LIKE ? OR {prefix}variant_name LIKE ? OR "
                f"{prefix}killed_by LIKE ? OR {prefix}mob LIKE ?)"
            )
            params.extend([like, like, like, like, like, like])
        mob = str(filters.get("mob") or "").strip()
        if mob:
            add(f"{prefix}mob = ?", mob)
        mobs_raw = filters.get("mobs")
        if mobs_raw:
            if isinstance(mobs_raw, str):
                mobs = [item.strip() for item in mobs_raw.split(",") if item.strip()]
            else:
                mobs = [str(item).strip() for item in mobs_raw if str(item).strip()]
            if mobs:
                mobs = mobs[:100]
                marks = ",".join("?" for _ in mobs)
                clauses.append(f"{prefix}mob IN ({marks})")
                params.extend(mobs)
        rarity = filters.get("rarity")
        if rarity is not None and str(rarity) != "":
            try:
                add(f"{prefix}rarity = ?", int(rarity))
            except (TypeError, ValueError):
                add(f"{prefix}rarity_name = ?", str(rarity))
        variant = str(filters.get("variant") or "").strip()
        if variant:
            add(f"{prefix}variant = ?", variant)
        type_value = str(filters.get("type") or "").strip().lower()
        if type_value == "death":
            clauses.append(f"{prefix}dead = 1")
        elif type_value == "spawn":
            clauses.append(f"{prefix}dead = 0")
        alive = filters.get("alive")
        if alive is not None and str(alive) != "":
            truthy = str(alive).lower() in ("1", "true", "yes", "alive")
            clauses.append(f"{prefix}dead = {0 if truthy else 1}")
        killer = str(filters.get("killer") or "").strip().lstrip("@＠")
        if killer:
            add(f"{prefix}killed_by = ?", killer)
        channel = str(filters.get("channel") or "").strip()
        if channel:
            add(f"{prefix}channel_id = ?", channel)
        date_from = str(filters.get("from") or "").strip()
        if date_from:
            add(f"{prefix}created_at >= ?", date_from)
        date_to = str(filters.get("to") or "").strip()
        if date_to:
            if len(date_to) == 10:
                date_to += "T23:59:59.999Z"
            add(f"{prefix}created_at <= ?", date_to)
        known = filters.get("known")
        if known is not None and str(known) != "":
            truthy = str(known).lower() in ("1", "true", "yes")
            clauses.append(f"{prefix}known = {1 if truthy else 0}")
        where = " AND ".join(clauses) if clauses else "1=1"
        return where, params

    def count(self, filters: dict | None = None) -> int:
        where, params = self._build_where(filters)
        return self.db.execute(
            f"SELECT COUNT(*) FROM spawns WHERE {where}", params
        ).fetchone()[0]

    def history(self, filters: dict | None = None, *, before_id: int | None = None,
                limit: int = 100) -> dict:
        """Paginated history / search, newest first."""
        limit = max(1, min(int(limit), 1000))
        where, params = self._build_where(filters)
        total = self.db.execute(
            f"SELECT COUNT(*) FROM spawns WHERE {where}", params
        ).fetchone()[0]
        page_where = where
        page_params = list(params)
        if before_id is not None:
            page_where = f"({where}) AND id < ?"
            page_params.append(int(before_id))
        rows = self.db.execute(
            f"SELECT id, payload FROM spawns WHERE {page_where} "
            "ORDER BY id DESC LIMIT ?",
            (*page_params, limit + 1),
        ).fetchall()
        has_more = len(rows) > limit
        rows = rows[:limit]
        events = [self._row_event(spawn_id, payload) for spawn_id, payload in rows]
        return {
            "events": events,
            "hasMore": has_more,
            "nextBefore": events[-1]["id"] if has_more and events else None,
            "total": total,
        }

    def export_rows(self, filters: dict | None = None) -> list[dict]:
        return list(self.iter_export_rows(filters))

    def iter_export_rows(self, filters: dict | None = None, chunk_size: int = 500):
        """Yield rows in pages so large exports never load the whole table."""
        where, params = self._build_where(filters)
        last_id = 0
        size = max(1, int(chunk_size))
        while True:
            rows = self.db.execute(
                f"SELECT id, payload FROM spawns WHERE ({where}) AND id > ? "
                "ORDER BY id ASC LIMIT ?",
                (*params, last_id, size),
            ).fetchall()
            if not rows:
                return
            for spawn_id, payload in rows:
                last_id = spawn_id
                yield self._row_event(spawn_id, payload)
            if len(rows) < size:
                return

    def stats(self, window: str = "all", channel: str | None = None,
              *, now: datetime | None = None) -> dict:
        current = now or datetime.now(timezone.utc)
        since = None
        if window == "24h":
            since = (current - timedelta(hours=24)).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
        elif window == "7d":
            since = (current - timedelta(days=7)).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
        clauses = []
        params: list = []
        if since:
            clauses.append("created_at >= ?")
            params.append(since)
        if channel:
            clauses.append("channel_id = ?")
            params.append(str(channel))
        where = " AND ".join(clauses) if clauses else "1=1"
        totals = self.db.execute(
            f"SELECT COUNT(*), COALESCE(SUM(dead),0) FROM spawns WHERE {where}", params
        ).fetchone()
        total_spawns, total_deaths = int(totals[0] or 0), int(totals[1] or 0)
        top_mobs = [
            {"mob": row[0] or "", "name": row[1] or row[0] or "", "count": row[2]}
            for row in self.db.execute(
                f"SELECT mob, COALESCE(NULLIF(mob_name,''), name, mob) AS label, COUNT(*) "
                f"FROM spawns WHERE {where} GROUP BY mob, label "
                "ORDER BY COUNT(*) DESC, label ASC LIMIT 10",
                params,
            ).fetchall()
        ]
        top_killers = [
            {"killer": row[0], "count": row[1],
             "avgDamage": round(row[2], 2) if row[2] is not None else None}
            for row in self.db.execute(
                f"SELECT killed_by, COUNT(*) AS kills, AVG(damage_pct) FROM spawns "
                f"WHERE {where} AND killed_by IS NOT NULL AND killed_by != '' "
                "GROUP BY killed_by ORDER BY kills DESC, killed_by ASC LIMIT 10",
                params,
            ).fetchall()
        ]
        rarities = [
            {"rarity": row[0], "name": row[1] or str(row[0]), "count": row[2]}
            for row in self.db.execute(
                f"SELECT rarity, MAX(rarity_name), COUNT(*) FROM spawns WHERE {where} "
                "GROUP BY rarity ORDER BY rarity ASC",
                params,
            ).fetchall()
        ]
        variants = [
            {"variant": row[0], "name": row[1] or row[0], "count": row[2]}
            for row in self.db.execute(
                f"SELECT variant, MAX(variant_name), COUNT(*) FROM spawns WHERE {where} "
                "GROUP BY variant ORDER BY COUNT(*) DESC, variant ASC",
                params,
            ).fetchall()
        ]
        return {
            "window": window if window in ("24h", "7d", "all") else "all",
            "since": since,
            "totalSpawns": total_spawns,
            "totalDeaths": total_deaths,
            "alive": total_spawns - total_deaths,
            "topMobs": top_mobs,
            "topKillers": top_killers,
            "rarities": rarities,
            "variants": variants,
        }

    def status_counts(self) -> dict:
        row = self.db.execute(
            "SELECT COUNT(*), COALESCE(SUM(dead),0), MIN(created_at), MAX(created_at) FROM spawns"
        ).fetchone()
        total, deaths = int(row[0] or 0), int(row[1] or 0)
        return {
            "totalSpawns": total,
            "totalDeaths": deaths,
            "alive": total - deaths,
            "earliest": row[2],
            "latest": row[3],
        }

    def dead_letters(self, limit: int = 50) -> list[dict]:
        limit = max(1, min(int(limit), 200))
        rows = self.db.execute(
            "SELECT id, channel_id, message_id, created_at, reason, text "
            "FROM dead_letters ORDER BY id DESC LIMIT ?",
            (limit,),
        ).fetchall()
        return [
            {"id": row[0], "channelId": row[1], "messageId": row[2],
             "createdAt": row[3], "reason": row[4], "text": row[5]}
            for row in rows
        ]

    def dead_letter_count(self) -> int:
        return self.db.execute("SELECT COUNT(*) FROM dead_letters").fetchone()[0]

    def get_meta(self, key: str) -> str | None:
        row = self.db.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        return row[0] if row else None

    def set_meta(self, key: str, value: str) -> None:
        with self.transaction():
            self.db.execute(
                "INSERT INTO meta(key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, str(value)),
            )

    def delete_meta(self, key: str) -> None:
        with self.transaction():
            self.db.execute("DELETE FROM meta WHERE key = ?", (key,))

    def close(self) -> None:
        self.db.close()
