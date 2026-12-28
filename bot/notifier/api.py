"""Spawn API: authenticated SSE/JSON feed, history, stats, export, ops, static hosting."""
from __future__ import annotations

import asyncio
import csv
import io
import json
import logging
import mimetypes
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote

from aiohttp import web

from .parser import SpawnParser, message_texts
from .store import EventStore

log = logging.getLogger("zorr-hub.api")

FILTER_KEYS = ("q", "mob", "mobs", "rarity", "variant", "type", "alive", "killer",
               "channel", "from", "to", "known")
CSV_COLUMNS = [
    "key", "messageId", "channelId", "type", "dead", "mob", "mobName", "known",
    "rarity", "rarityName", "variant", "variantName", "name", "killedBy",
    "damagePct", "createdAt", "killedAt", "sourceUrl",
]


def now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def is_death(event: dict) -> bool:
    return event.get("type") == "death" or event.get("dead") is True


def is_restart(event: dict) -> bool:
    return event.get("type") == "restart"


def event_name(event: dict) -> str:
    if is_restart(event):
        return "restart"
    return "death" if is_death(event) else "spawn"


def _later(current: str | None, candidate: str | None) -> str | None:
    if not candidate:
        return current
    if not current or str(candidate) > str(current):
        return candidate
    return current


def _meta_int(store: EventStore, key: str) -> int:
    try:
        raw = store.get_meta(key)
        return int(raw) if raw and str(raw).lstrip("-").isdigit() else 0
    except Exception:
        return 0


SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; "
        "worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
    ),
}


class SpawnService:
    def __init__(self, store: EventStore, *, demo: bool = False,
                 parser: SpawnParser | None = None) -> None:
        self.store = store
        self.parser = parser or SpawnParser()
        self.listeners: set[asyncio.Queue] = set()
        self.connected = False
        self.demo = demo
        self.started_at = now()
        self.last_message_at = None
        self.last_spawn_at = None
        self.last_death_at = None
        recent_restarts = self.store.latest_restarts(1)
        self.last_restart_at = recent_restarts[0].get("createdAt") if recent_restarts else None
        self.backfill_complete = False
        self.unparsed_spawns = _meta_int(store, "stats:unparsed_spawns")
        self.unparsed_deaths = _meta_int(store, "stats:unparsed_deaths")
        self.unparsed_restarts = _meta_int(store, "stats:unparsed_restarts")
        self.channels: dict[int, dict] = {}
        self.unknown_mobs: set[str] = set()
        try:
            persisted_unknown = json.loads(self.store.get_meta("stats:unknown_mobs") or "[]")
            if isinstance(persisted_unknown, list):
                self.unknown_mobs = {str(name) for name in persisted_unknown if name}
        except (TypeError, ValueError, json.JSONDecodeError):
            pass
        self._status_version = -1
        self._counts_cache: dict | None = None
        self._dead_letters_cache = 0
        self.database_path = ""
        self.reconcile_callback = None
        self.backfill_callback = None
        self.task: asyncio.Task | None = None

    # -- channel / backfill progress --------------------------------------

    def register_channel(self, channel_id: int | str, name: str | None = None) -> dict:
        try:
            key = int(channel_id)
        except (TypeError, ValueError):
            key = str(channel_id)
        info = self.channels.setdefault(key, {
            "id": str(channel_id),
            "name": name,
            "backfill": {"scanned": 0, "oldestId": None,
                         "complete": False, "resumed": False},
        })
        if name:
            info["name"] = name
        return info

    def update_channel_backfill(self, channel_id: int | str, **updates) -> dict:
        info = self.register_channel(channel_id)
        info["backfill"] = {**info.get("backfill", {}), **updates}
        return info

    def status(self) -> dict:
        version = getattr(self.store, "write_version", None)
        if version is None or version != self._status_version or self._counts_cache is None:
            self._counts_cache = self.store.status_counts()
            self._dead_letters_cache = self.store.dead_letter_count()
            self._status_version = version
        counts = self._counts_cache
        channels = [
            {"id": info["id"], "name": info.get("name"),
             "backfill": info.get("backfill", {})}
            for _, info in sorted(self.channels.items(), key=lambda item: str(item[0]))
        ]
        return {
            "connected": self.connected, "demo": self.demo, "startedAt": self.started_at,
            "lastMessageAt": self.last_message_at, "lastSpawnAt": self.last_spawn_at,
            "lastDeathAt": self.last_death_at, "lastRestartAt": self.last_restart_at,
            "backfillComplete": self.backfill_complete, "cursor": self.store.cursor,
            "unparsedSpawns": self.unparsed_spawns, "unparsedDeaths": self.unparsed_deaths,
            "unparsedRestarts": self.unparsed_restarts,
            "channels": channels,
            "totalSpawns": counts["totalSpawns"], "totalDeaths": counts["totalDeaths"],
            "alive": counts["alive"], "earliest": counts["earliest"], "latest": counts["latest"],
            "unknownMobs": len(self.unknown_mobs),
            "unknownMobNames": sorted(self.unknown_mobs),
            "deadLetters": self._dead_letters_cache,
            "retention": {"spawns": self.store.retention,
                          "changes": self.store.change_retention,
                          "restarts": self.store.restart_retention},
            "databasePath": self.database_path,
        }

    # -- ingestion --------------------------------------------------------

    def _dead_letter(self, *, channel_id, message_id, created_at, reason, texts) -> None:
        text = " || ".join(t for t in texts if t and t.strip())
        self.store.add_dead_letter(
            channel_id=str(channel_id or ""), message_id=str(message_id or ""),
            created_at=_iso(created_at) if isinstance(created_at, datetime) else created_at,
            reason=reason, text=text,
        )

    def _bump_unparsed(self, name: str) -> None:
        value = getattr(self, name) + 1
        setattr(self, name, value)
        self.store.set_meta(f"stats:{name}", str(value))

    def ingest(self, message, *, historical: bool = False,
               channel_id: int | str | None = None) -> list[dict]:
        self.last_message_at = now()
        texts = message_texts(message)
        message_id = str(message.id)
        source_url = getattr(message, "jump_url", "") or ""
        created_at = getattr(message, "created_at", None)
        edited_at = getattr(message, "edited_at", None)
        if channel_id is None:
            channel = getattr(message, "channel", None)
            channel_id = getattr(channel, "id", "") or ""
        channel_text = str(channel_id or "")
        lower = " ".join(texts).lower()

        restarts = self.parser.parse_restart(
            texts, message_id=message_id, created_at=created_at,
            edited_at=edited_at, source_url=source_url,
            historical=historical, channel_id=channel_text,
        )
        if restarts:
            return [event for event in (self.publish(item) for item in restarts) if event]
        if "server restarted" in lower:
            self._bump_unparsed("unparsed_restarts")
            self._dead_letter(channel_id=channel_id, message_id=message_id,
                              created_at=created_at, reason="unparsed_restart", texts=texts)

        deaths = self.parser.parse_death(
            texts, message_id=message_id, created_at=created_at,
            edited_at=edited_at, source_url=source_url,
            historical=historical, channel_id=channel_text,
        )
        if deaths:
            return [event for event in (self.publish(item) for item in deaths) if event]
        if "defeated" in lower:
            self._bump_unparsed("unparsed_deaths")
            self._dead_letter(channel_id=channel_id, message_id=message_id,
                              created_at=created_at, reason="unparsed_defeat", texts=texts)

        events = self.parser.parse(
            texts, message_id=message_id, created_at=created_at,
            source_url=source_url, historical=historical, channel_id=channel_text,
        )
        if events:
            return [event for event in (self.publish(item) for item in events) if event]
        if "has spawned" in lower or "mob spawned" in lower:
            self._bump_unparsed("unparsed_spawns")
            self._dead_letter(channel_id=channel_id, message_id=message_id,
                              created_at=created_at, reason="unparsed_spawn", texts=texts)
        return []

    def publish(self, event: dict) -> dict | None:
        if is_restart(event):
            event = self.store.add_restart(event)
        elif is_death(event):
            event = self.store.add_death(event)
        else:
            event = self.store.add_spawn(event)
        if not event:
            return None
        if event.get("known") is False:
            unknown_name = str(event.get("mobName") or event.get("mob") or "unknown")
            if unknown_name not in self.unknown_mobs:
                self.unknown_mobs.add(unknown_name)
                self.store.set_meta("stats:unknown_mobs",
                                    json.dumps(sorted(self.unknown_mobs), ensure_ascii=False))
        if is_restart(event):
            self.last_restart_at = _later(self.last_restart_at, event.get("createdAt"))
        elif is_death(event):
            self.last_death_at = _later(self.last_death_at, event.get("killedAt"))
        else:
            self.last_spawn_at = _later(self.last_spawn_at, event.get("createdAt"))
        # Historical backfill/reconcile updates are delivered through snapshots,
        # never fanned out as live stream events (which would flood open pages).
        if not event.get("historical"):
            for queue in tuple(self.listeners):
                if queue.full():
                    queue.get_nowait()
                    queue.put_nowait(None)
                    self.listeners.discard(queue)
                else:
                    queue.put_nowait(event)
        return event

    def ingest_many(self, messages, *, historical: bool = True) -> list[list[dict]]:
        """Ingest messages inside one SQLite transaction (used by backfill)."""
        results: list[list[dict]] = []
        with self.store.batch():
            for message in messages:
                results.append(self.ingest(message, historical=historical))
        return results

    # -- background admin tasks ------------------------------------------

    def request_task(self, kind: str) -> dict:
        callback = self.reconcile_callback if kind == "reconcile" else self.backfill_callback
        if callback is None or self.demo:
            return {"started": False, "reason": "unavailable"}
        if self.task is not None and not self.task.done():
            return {"started": False, "reason": "already running"}

        async def runner():
            try:
                await callback()
            except Exception:  # pragma: no cover - logged for ops
                log.exception("Background %s task failed", kind)

        task = asyncio.create_task(runner())
        self.task = task

        def clear(done):
            if self.task is done:
                self.task = None

        task.add_done_callback(clear)
        return {"started": True}

    def request_reconcile(self) -> dict:
        return self.request_task("reconcile")

    def request_backfill(self) -> dict:
        return self.request_task("backfill")


def sse(event: str, data: dict, cursor: int | None = None) -> bytes:
    prefix = f"id: {cursor}\n" if cursor is not None else ""
    return (prefix + f"event: {event}\ndata: " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n\n").encode()


def read_cursor(request: web.Request) -> int:
    raw = request.headers.get("Last-Event-ID") or request.query.get("after", "0")
    if not raw.isdecimal() or len(raw) > 16:
        raise web.HTTPBadRequest(text="Invalid cursor")
    return int(raw)


def read_limit(request: web.Request, default: int, maximum: int = 1000) -> int:
    raw = request.query.get("limit")
    if raw is None or raw == "":
        return default
    if not raw.isdecimal():
        raise web.HTTPBadRequest(text="Invalid limit")
    return max(1, min(int(raw), maximum))


def parse_filters(request: web.Request) -> dict:
    return {key: request.query[key] for key in FILTER_KEYS
            if request.query.get(key) not in (None, "")}


def history_payload(service: SpawnService, after: int, limit: int = 200) -> dict:
    current = service.store.cursor
    first = service.store.first_id
    expired = after > current or bool(after and first and after < first - 1)
    snapshot = not after or bool(expired)
    if snapshot:
        events, anchor, total = service.store.snapshot_events(limit)
        payload = {
            "snapshot": True, "reset": bool(expired), "cursor": current,
            "events": events, "hasMore": total > len(events),
            "oldestId": anchor, "total": total,
            "restarts": service.store.latest_restarts(), "status": service.status(),
        }
    else:
        payload = {
            "snapshot": False, "reset": False, "cursor": current,
            "events": service.store.after(after), "status": service.status(),
        }
    return payload


MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ttf": "font/ttf",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".webmanifest": "application/manifest+json",
}


def _safe_static_path(static_dir: Path, raw_path: str) -> Path | None:
    try:
        decoded = unquote(raw_path)
    except Exception:
        return None
    if "\x00" in decoded or "\\" in decoded:
        return None
    parts = [part for part in decoded.split("/") if part not in ("", ".")]
    for part in parts:
        if part == ".." or part.startswith(".") or part.startswith("_"):
            return None
    target = static_dir.joinpath(*parts)
    try:
        resolved = target.resolve()
        root = static_dir.resolve()
        if resolved != root and root not in resolved.parents:
            return None
    except OSError:
        return None
    return target


def create_app(service: SpawnService, token: str, *, heartbeat: float = 15,
               local: bool = False, static_dir: str | Path | None = None,
               enable_admin: bool = True,
               cors_origins: tuple[str, ...] | list[str] | None = None) -> web.Application:
    if not token and not local:
        raise ValueError("API_TOKEN is required for --serve")
    cors = tuple(str(origin).strip() for origin in (cors_origins or ()) if str(origin).strip())

    @web.middleware
    async def authenticate(request, handler):
        if request.method == "OPTIONS":
            return web.Response(status=204)
        if local or request.path == "/healthz":
            if (local and request.method not in ("GET", "HEAD", "OPTIONS")
                    and "/api/admin/" in request.path
                    and request.headers.get("X-Zorr-Admin") != "1"):
                return web.json_response({"error": "Forbidden"}, status=403,
                                         headers={"Cache-Control": "no-store"})
            return await handler(request)
        supplied = request.headers.get("Authorization", "")
        authorized = secrets.compare_digest(supplied.encode(), ("Bearer " + token).encode())
        if not authorized and request.path in ("/api/stream", "/spawn/api/stream"):
            query_token = request.query.get("token", "")
            authorized = bool(query_token) and secrets.compare_digest(
                query_token.encode(), token.encode()
            )
        if not authorized:
            return web.json_response({"error": "Unauthorized"}, status=401,
                                     headers={"Cache-Control": "no-store"})
        return await handler(request)

    app = web.Application(middlewares=[authenticate])
    no_store = {"Cache-Control": "no-store"}

    @app.on_response_prepare.append
    async def add_security_and_cors_headers(request, response):
        for name, value in SECURITY_HEADERS.items():
            response.headers.setdefault(name, value)
        origin = request.headers.get("Origin")
        if origin and cors:
            if "*" in cors:
                allow_origin = "*"
            elif origin in cors:
                allow_origin = origin
            else:
                allow_origin = None
            if allow_origin:
                response.headers.setdefault("Access-Control-Allow-Origin", allow_origin)
                response.headers.setdefault("Vary", "Origin")
                response.headers.setdefault(
                    "Access-Control-Allow-Headers",
                    "Authorization, Content-Type, X-Zorr-Admin",
                )
                response.headers.setdefault("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                response.headers.setdefault("Access-Control-Max-Age", "600")

    def ok(data, *, status: int = 200, headers: dict | None = None) -> web.Response:
        response = web.json_response(data, status=status, headers=headers)
        response.enable_compression()
        return response

    async def health(_):
        return ok({"ok": True})

    async def status(_):
        return ok(service.status(), headers=no_store)

    async def events(request):
        cursor = read_cursor(request)
        limit = read_limit(request, 200, 1000)
        return ok(history_payload(service, cursor, limit), headers=no_store)

    async def stream(request):
        after = read_cursor(request)
        if len(service.listeners) >= 1000:
            raise web.HTTPServiceUnavailable(text="Stream capacity reached")
        queue: asyncio.Queue = asyncio.Queue(maxsize=128)
        service.listeners.add(queue)
        response = web.StreamResponse(headers={
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store, no-transform",
            "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff",
        })
        try:
            await response.prepare(request)
            await response.write(b"retry: 5000\n\n")
            history = history_payload(service, after)
            if history["snapshot"]:
                await response.write(sse("snapshot", history, history["cursor"]))
                after = history["cursor"]
            else:
                for event in history["events"]:
                    await response.write(sse(event_name(event), {**event, "replay": True}, event["sequence"]))
                    after = event["sequence"]
            await response.write(sse("status", service.status()))
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=heartbeat)
                    if event is None:
                        break
                    if event["sequence"] > after:
                        await response.write(sse(event_name(event), event, event["sequence"]))
                        after = event["sequence"]
                except asyncio.TimeoutError:
                    # Lightweight keepalive comment: counts update through feed
                    # events/snapshots, so heartbeats must not reserialize status.
                    await response.write(b": keepalive\n\n")
        except (ConnectionResetError, ConnectionError):
            pass
        finally:
            service.listeners.discard(queue)
        return response

    async def history(request):
        filters = parse_filters(request)
        before_raw = request.query.get("before")
        before_id = None
        if before_raw not in (None, ""):
            if not before_raw.isdecimal():
                raise web.HTTPBadRequest(text="Invalid before cursor")
            before_id = int(before_raw)
        limit = read_limit(request, 100, 500)
        result = service.store.history(filters, before_id=before_id, limit=limit)
        return ok({**result, "filters": filters}, headers=no_store)

    async def stats(request):
        window = request.query.get("window", "all")
        if window not in ("24h", "7d", "all"):
            window = "all"
        channel = request.query.get("channel") or None
        return ok(service.store.stats(window, channel), headers=no_store)

    def export_csv(rows: list[dict]) -> bytes:
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        writer.writerow(CSV_COLUMNS)
        for event in rows:
            dead = is_death(event)
            writer.writerow([
                event.get("key", ""), event.get("messageId", ""),
                event.get("channelId", ""), "death" if dead else event.get("type", "spawn"),
                1 if dead else 0, event.get("mob", ""), event.get("mobName", ""),
                1 if event.get("known", True) else 0, event.get("rarity", ""),
                event.get("rarityName", ""), event.get("variant", ""),
                event.get("variantName", ""), event.get("name", ""),
                event.get("killedBy") or "",
                "" if event.get("damagePct") is None else event.get("damagePct"),
                event.get("createdAt") or "", event.get("killedAt") or "",
                event.get("sourceUrl") or "",
            ])
        return ("\ufeff" + buffer.getvalue()).encode("utf-8")

    async def export(request):
        fmt = request.query.get("format", "json").lower()
        if fmt not in ("csv", "json"):
            raise web.HTTPBadRequest(text="Unsupported format")
        filters = parse_filters(request)
        day = datetime.now(timezone.utc).strftime("%Y%m%d")
        if fmt == "csv":
            headers = {
                **no_store,
                "Content-Type": "text/csv; charset=utf-8",
                "Content-Disposition": f'attachment; filename="zorr-spawns-{day}.csv"',
            }
        else:
            headers = {
                **no_store,
                "Content-Type": "application/json; charset=utf-8",
                "Content-Disposition": f'attachment; filename="zorr-spawns-{day}.json"',
            }
        response = web.StreamResponse(headers=headers)
        try:
            response.enable_compression()
        except Exception:  # pragma: no cover - compression optional
            pass
        await response.prepare(request)
        if fmt == "csv":
            buffer = io.StringIO()
            writer = csv.writer(buffer)
            await response.write(b"\xef\xbb\xbf")
            writer.writerow(CSV_COLUMNS)
            await response.write(buffer.getvalue().encode("utf-8"))
            buffer.seek(0)
            buffer.truncate(0)
            for event in service.store.iter_export_rows(filters):
                dead = is_death(event)
                writer.writerow([
                    event.get("key", ""), event.get("messageId", ""),
                    event.get("channelId", ""), "death" if dead else event.get("type", "spawn"),
                    1 if dead else 0, event.get("mob", ""), event.get("mobName", ""),
                    1 if event.get("known", True) else 0, event.get("rarity", ""),
                    event.get("rarityName", ""), event.get("variant", ""),
                    event.get("variantName", ""), event.get("name", ""),
                    event.get("killedBy") or "",
                    "" if event.get("damagePct") is None else event.get("damagePct"),
                    event.get("createdAt") or "", event.get("killedAt") or "",
                    event.get("sourceUrl") or "",
                ])
                chunk = buffer.getvalue()
                if len(chunk) >= 65536:
                    await response.write(chunk.encode("utf-8"))
                    buffer.seek(0)
                    buffer.truncate(0)
            tail = buffer.getvalue()
            if tail:
                await response.write(tail.encode("utf-8"))
        else:
            await response.write(b"[")
            first = True
            for event in service.store.iter_export_rows(filters):
                payload = json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                await response.write((b"" if first else b",") + payload)
                first = False
            await response.write(b"]")
        await response.write_eof()
        return response

    async def dead_letters(request):
        limit = read_limit(request, 50, 200)
        return ok({"deadLetters": service.store.dead_letters(limit)}, headers=no_store)

    async def admin_reconcile(_):
        result = service.request_reconcile()
        return ok(result, status=200 if result.get("started") else 409, headers=no_store)

    async def admin_backfill(_):
        result = service.request_backfill()
        return ok(result, status=200 if result.get("started") else 409, headers=no_store)

    def add_api(path: str, handler, *, method: str = "GET") -> None:
        app.router.add_route(method, path, handler)
        app.router.add_route(method, f"/spawn{path}", handler)

    add_api("/healthz", health)
    add_api("/api/status", status)
    add_api("/api/events", events)
    add_api("/api/stream", stream)
    add_api("/api/history", history)
    add_api("/api/stats", stats)
    add_api("/api/export", export)
    add_api("/api/dead-letters", dead_letters)
    if enable_admin:
        add_api("/api/admin/reconcile", admin_reconcile, method="POST")
        add_api("/api/admin/backfill", admin_backfill, method="POST")

    if static_dir:
        root = Path(static_dir)

        async def serve_file(request: web.Request, target: Path, status_code: int = 200):
            if not target.is_file():
                fallback = root / "404.html"
                if fallback.is_file():
                    response = web.FileResponse(fallback, status=404, headers={
                        "Cache-Control": "no-cache",
                        "Content-Type": "text/html; charset=utf-8",
                    })
                    response.enable_compression()
                    return response
                raise web.HTTPNotFound()
            rel = target.resolve().relative_to(root.resolve()).as_posix()
            headers = {"Cache-Control": "no-cache"}
            if re.search(r"\.[0-9a-f]{12}\.", rel):
                headers["Cache-Control"] = "public, max-age=31536000, immutable"
            suffix = target.suffix.lower()
            content_type = MIME_OVERRIDES.get(suffix) or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            headers["Content-Type"] = content_type
            response = web.FileResponse(target, status=status_code, headers=headers)
            response.enable_compression()
            return response

        async def redirect_slash(request: web.Request):
            target = request.path.rstrip("/") + "/"
            if request.query_string:
                target += "?" + request.query_string
            raise web.HTTPMovedPermanently(target)

        async def static_handler(request: web.Request):
            path = request.path
            if path in ("/assembler", "/spawn"):
                return await redirect_slash(request)
            if path == "/":
                target = root / "index.html"
            else:
                target = _safe_static_path(root, path)
                if target is None:
                    raise web.HTTPNotFound()
                if target.is_dir():
                    target = target / "index.html"
            return await serve_file(request, target)

        app.router.add_get("/assembler", redirect_slash)
        app.router.add_get("/spawn", redirect_slash)
        app.router.add_get("/{tail:.*}", static_handler, allow_head=True)

    return app
