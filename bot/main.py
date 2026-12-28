"""Read Zorr spawn/death/restart announcements from Discord (discord.py-self).

Reads configured channels' full history with resumable checkpoints, reconciles
recent edits, then streams new messages live. Can also serve the API and the
static site (``--local``) or the authenticated API alone (``--serve``).
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import os
import re
import sys
from contextlib import suppress
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import discord
from discord.http import Route
from dotenv import dotenv_values
from aiohttp import web

from notifier.api import SpawnService, create_app
from notifier.store import EventStore

ENV_FILE = Path(__file__).resolve().parent.parent / ".env"
_env = dotenv_values(ENV_FILE)


class ConfigError(Exception):
    """Missing or malformed local settings."""


_ASCII_DECIMAL = re.compile(r"[0-9]+")


def _parse_id(raw) -> int | None:
    """Return a positive ASCII-decimal ID, or None when the value is malformed."""
    text = str(raw or "").strip()
    if not _ASCII_DECIMAL.fullmatch(text):
        return None
    try:
        value = int(text)
    except ValueError:  # Extremely long digit strings exceed int()'s limit.
        return None
    return value if value > 0 else None


def _settings_int(name: str) -> int:
    """Read an optional numeric setting for module defaults and tests."""
    return _parse_id(_env.get(name)) or 0


def _settings_channel_ids() -> list[int]:
    ids: list[int] = []
    for part in str(_env.get("CHANNEL_IDS") or "").strip().split(","):
        value = _parse_id(part)
        if value and value not in ids:
            ids.append(value)
    if not ids and CHANNEL_ID:
        ids.append(CHANNEL_ID)
    return ids


GUILD_ID = _settings_int("GUILD_ID")
CHANNEL_ID = _settings_int("CHANNEL_ID")
CHANNEL_IDS = _settings_channel_ids()

log = logging.getLogger("zorr-hub")


def parse_channel_ids(values) -> list[int]:
    raw = str(values.get("CHANNEL_IDS") or "").strip()
    if raw:
        parts = [part.strip() for part in raw.split(",")]
        if any(not part for part in parts):
            raise ConfigError(
                f"CHANNEL_IDS must contain only positive numeric Discord IDs in {ENV_FILE}. "
                "Use a comma-separated list, e.g. CHANNEL_IDS=1541811459913416764"
            )
        ids: list[int] = []
        for part in parts:
            value = _parse_id(part)
            if value is None:
                raise ConfigError(
                    f"CHANNEL_IDS must contain only positive numeric Discord IDs in {ENV_FILE}. "
                    "Use a comma-separated list, e.g. CHANNEL_IDS=1541811459913416764"
                )
            if value not in ids:
                ids.append(value)
        if ids:
            return ids
    raw_legacy = str(values.get("CHANNEL_ID") or "").strip()
    if raw_legacy:
        legacy = _parse_id(raw_legacy)
        if legacy is None:
            raise ConfigError(
                f"CHANNEL_ID must be a positive numeric Discord ID in {ENV_FILE} "
                "(or set CHANNEL_IDS to a comma-separated list)."
            )
        return [legacy]
    raise ConfigError(
        f"CHANNEL_IDS must be set to one or more positive numeric Discord IDs in {ENV_FILE}. "
        "Copy .env.example to .env and fill in CHANNEL_IDS."
    )


def resolve_live_config(values) -> tuple[str, int, list[int]]:
    """Validate the settings required to connect to Discord.

    Returns ``(token, guild_id, channel_ids)``. ``GUILD_ID`` is optional (0 when
    unset); ``CHANNEL_IDS`` accepts a comma-separated list and falls back to the
    legacy single ``CHANNEL_ID``.
    """
    token = str(values.get("DISCORD_TOKEN") or "").strip().strip("'\"")
    if not token:
        raise ConfigError(
            f"DISCORD_TOKEN is not set in {ENV_FILE}. Copy .env.example to .env and "
            "fill in the user token for the account that can read the channels."
        )
    raw_guild = str(values.get("GUILD_ID") or "").strip()
    guild_id = 0
    if raw_guild:
        parsed = _parse_id(raw_guild)
        if parsed is None:
            raise ConfigError(
                f"GUILD_ID must be a positive numeric Discord ID in {ENV_FILE}."
            )
        guild_id = parsed
    channel_ids = parse_channel_ids(values)
    return token, guild_id, channel_ids


def require_api_token(values) -> str:
    """Validate API_TOKEN for the modes that expose the authenticated API."""
    token = str(values.get("API_TOKEN") or "").strip().strip("'\"")
    if not token:
        raise ConfigError(
            f"API_TOKEN is not set in {ENV_FILE}. It is required for --serve. "
            'Generate one with: python -c "import secrets; print(secrets.token_urlsafe(48))"'
        )
    return token


def format_embed(embed: discord.Embed) -> str:
    parts: list[str] = []
    if embed.title:
        parts.append(embed.title)
    if embed.description:
        parts.append(embed.description)
    for field in embed.fields:
        parts.append(f"{field.name}: {field.value}")
    if embed.url:
        parts.append(embed.url)
    if embed.image and embed.image.url:
        parts.append(embed.image.url)
    return " / ".join(parts)


def format_message(message: discord.Message) -> str:
    stamp = message.created_at.astimezone().strftime("%Y-%m-%d %H:%M:%S")
    body = message.content or ""

    extras: list[str] = []
    if message.attachments:
        names = ", ".join(a.filename for a in message.attachments)
        extras.append(f"{len(message.attachments)} attachment(s): {names}")
    if message.stickers:
        extras.append(f"{len(message.stickers)} sticker(s)")
    if extras:
        body = f"{body} [{' | '.join(extras)}]".strip()

    embeds = [text for text in (format_embed(e) for e in message.embeds) if text]
    if embeds:
        body = " ".join(filter(None, [body, " || ".join(embeds)]))

    return f"[{stamp}] {message.author} ({message.author.id}): {body}"


def parse_search_time(value: str | None) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def search_message(data: dict, guild_id: int, channel_id: int) -> SimpleNamespace | None:
    """Adapt a Discord search result to the attributes used by SpawnService."""
    try:
        message_id = int(data["id"])
        created_at = parse_search_time(data.get("timestamp"))
    except (KeyError, TypeError, ValueError):
        return None
    if created_at is None or str(data.get("channel_id") or "") != str(channel_id):
        return None
    embeds = []
    for embed in data.get("embeds") or []:
        embeds.append(SimpleNamespace(
            title=embed.get("title"),
            description=embed.get("description"),
            fields=[
                SimpleNamespace(name=field.get("name", ""), value=field.get("value", ""))
                for field in embed.get("fields") or []
            ],
        ))
    return SimpleNamespace(
        id=message_id,
        channel=SimpleNamespace(id=channel_id),
        content=data.get("content") or "",
        embeds=embeds,
        created_at=created_at,
        edited_at=parse_search_time(data.get("edited_timestamp")),
        jump_url=f"https://discord.com/channels/{guild_id}/{channel_id}/{message_id}",
    )


class ChannelReader(discord.Client):
    def __init__(
        self, *, limit: int = 0, backfill: bool = True, service: SpawnService | None = None,
        guild_id: int = GUILD_ID, channel_id: int | None = None,
        channel_ids: list[int] | None = None,
        reconcile_limit: int = 200, backfill_limit: int = 0,
        rescan: bool = False, reconcile_on_start: bool = True,
    ) -> None:
        super().__init__()
        if channel_ids:
            ids = [int(value) for value in channel_ids]
        elif channel_id is not None:
            ids = [int(channel_id)]
        elif CHANNEL_IDS:
            ids = list(CHANNEL_IDS)
        else:
            ids = [CHANNEL_ID]
        self.channel_ids = ids
        self.channel_id = ids[0] if ids else CHANNEL_ID  # compatibility alias
        self.limit = limit
        self.backfill = backfill
        self.guild_id = guild_id
        self.reconcile_limit = reconcile_limit
        self.backfill_limit = backfill_limit
        self.rescan = rescan
        self.reconcile_on_start = reconcile_on_start
        self._channels: dict[int, object] = {}
        self._channel: discord.abc.Messageable | None = None
        self._history_done = False
        self._reconciled = False
        self._ready_once = False
        self.service = service

    # -- helpers ----------------------------------------------------------

    def _store(self):
        return getattr(self.service, "store", None)

    def _register_channel(self, cid: int, name: str | None) -> None:
        if self.service is not None and hasattr(self.service, "register_channel"):
            self.service.register_channel(cid, name)

    def _update_backfill(self, cid: int, **info) -> None:
        if self.service is not None and hasattr(self.service, "update_channel_backfill"):
            self.service.update_channel_backfill(cid, **info)

    def _ingest(self, message, *, historical: bool) -> None:
        if self.service is not None:
            self.service.ingest(message, historical=historical)

    def _ingest_batch(self, messages, *, historical: bool) -> None:
        if self.service is None or not messages:
            return
        if hasattr(self.service, "ingest_many"):
            self.service.ingest_many(messages, historical=historical)
            return
        for message in messages:
            self.service.ingest(message, historical=historical)

    def _refresh_backfill_complete(self) -> None:
        if self.service is None:
            return
        channels = getattr(self.service, "channels", {})
        self.service.backfill_complete = bool(channels) and all(
            info.get("backfill", {}).get("complete") for info in channels.values()
        )

    # -- lifecycle --------------------------------------------------------

    async def on_ready(self) -> None:
        if self.service:
            self.service.connected = True
        log.info("Logged in as %s (%s)", self.user, getattr(self.user, "id", "?"))
        if self._ready_once:
            # Reconnect: channels are already resolved, do not replay history.
            return
        self._ready_once = True

        for cid in self.channel_ids:
            channel = self.get_channel(cid)
            if channel is None:
                try:
                    channel = await self.fetch_channel(cid)
                except discord.NotFound:
                    log.error("Channel %s not found or not visible.", cid)
                    continue
                except discord.Forbidden:
                    log.error("No access to channel %s.", cid)
                    continue
                except discord.HTTPException as exc:
                    log.error("Cannot resolve channel %s: %s", cid, exc)
                    continue
            self._channels[cid] = channel
            if cid == self.channel_id or self._channel is None:
                self._channel = channel
            guild = getattr(channel, "guild", None)
            if self.guild_id and guild is not None and guild.id != self.guild_id:
                log.warning(
                    "Channel %s belongs to guild %s, not %s.",
                    cid, guild.id, self.guild_id,
                )
            self._register_channel(cid, getattr(channel, "name", None))
            log.info("Watching #%s (%s) in %s",
                     getattr(channel, "name", cid), cid, guild or "DM")

        if not self._channels:
            log.error("No readable channels. Check CHANNEL_IDS and account permissions.")
            if self.service:
                self.service.connected = False
            return

        if self.backfill and not self._history_done:
            self._history_done = True
            for cid in self.channel_ids:
                channel = self._channels.get(cid)
                if channel is not None:
                    await self.dump_history(channel)
            await self.backfill_restarts()
            self._refresh_backfill_complete()

        if self.reconcile_on_start and not self._reconciled:
            self._reconciled = True
            await self.reconcile_recent()

        log.info("Streaming new messages. Ctrl-C to stop.")
        if self.service and not self.backfill:
            self.service.backfill_complete = True

    async def dump_history(self, channel) -> None:
        """Scan channel history with a resumable checkpoint.

        A first run walks newest → oldest, saving ``oldest_id`` after every
        page and ``newest_id`` when starting. An interrupted run resumes older
        than ``oldest_id``. Once complete, later starts only scan messages
        newer than ``newest_id``.
        """
        store = self._store()
        cid = getattr(channel, "id", self.channel_id)
        oldest_key = f"backfill:{cid}:oldest_id"
        newest_key = f"backfill:{cid}:newest_id"
        complete_key = f"backfill:{cid}:complete"
        if store is not None and self.rescan:
            store.delete_meta(oldest_key)
            store.delete_meta(newest_key)
            store.delete_meta(complete_key)
        checkpoint = store.get_meta(oldest_key) if store is not None else None
        newest = store.get_meta(newest_key) if store is not None else None
        complete = (store.get_meta(complete_key) == "1") if store is not None else False
        resumed = bool(checkpoint and not complete)
        info = {
            "scanned": 0,
            "oldestId": int(checkpoint) if checkpoint and checkpoint.isdigit() else None,
            "complete": complete,
            "resumed": resumed,
        }
        self._update_backfill(cid, **info)
        limit = self.backfill_limit if self.backfill_limit > 0 else None
        scanned = 0
        try:
            if complete and newest and newest.isdigit():
                # Catch up messages newer than the completed scan.
                last_id = int(newest)
                async for message in channel.history(
                    limit=limit, oldest_first=True, after=discord.Object(id=last_id)
                ):
                    self._ingest(message, historical=True)
                    scanned += 1
                    last_id = message.id
                    if scanned % 100 == 0:
                        if store is not None:
                            store.set_meta(newest_key, str(last_id))
                        self._update_backfill(cid, scanned=scanned, newestId=last_id,
                                              complete=True, resumed=False)
                if store is not None:
                    store.set_meta(newest_key, str(last_id))
                    store.set_meta(complete_key, "1")
                info["complete"] = True
            else:
                before_obj = (
                    discord.Object(id=int(checkpoint))
                    if checkpoint and checkpoint.isdigit() and not complete
                    else None
                )
                hit_limit = False
                batch: list = []
                async for message in channel.history(
                    limit=limit, oldest_first=False, before=before_obj
                ):
                    if newest is None or not newest.isdigit():
                        newest = str(message.id)
                        if store is not None:
                            store.set_meta(newest_key, newest)
                    batch.append(message)
                    if len(batch) >= 100:
                        self._ingest_batch(list(reversed(batch)), historical=True)
                        scanned += len(batch)
                        info["oldestId"] = batch[-1].id
                        batch.clear()
                        if store is not None:
                            store.set_meta(oldest_key, str(info["oldestId"]))
                        self._update_backfill(
                            cid, scanned=scanned, oldestId=info["oldestId"],
                            complete=False, resumed=resumed,
                        )
                        if limit is not None and scanned >= limit:
                            hit_limit = True
                            break
                if batch and not hit_limit:
                    self._ingest_batch(list(reversed(batch)), historical=True)
                    scanned += len(batch)
                    info["oldestId"] = batch[-1].id
                done = not hit_limit and (limit is None or scanned < limit)
                info["complete"] = done
                if store is not None:
                    if info["oldestId"] is not None:
                        store.set_meta(oldest_key, str(info["oldestId"]))
                    store.set_meta(complete_key, "1" if done else "0")
                    if newest and newest.isdigit():
                        store.set_meta(newest_key, newest)
        except Exception as exc:  # network interruption: keep checkpoint for resume
            log.warning("Backfill for channel %s interrupted: %s", cid, exc)
            info["complete"] = False
        info["scanned"] = scanned
        self._update_backfill(cid, **info)
        log.info("Channel %s history: %d message(s), complete=%s",
                 cid, scanned, info["complete"])

    async def rebackfill_all(self) -> None:
        """Admin action: clear checkpoints and scan complete history again."""
        if not self._channels:
            log.warning("Backfill requested before channels were resolved.")
            return
        if self.service:
            self.service.backfill_complete = False
        store = self._store()
        if store is not None:
            for cid in self.channel_ids:
                store.delete_meta(f"backfill:{cid}:oldest_id")
                store.delete_meta(f"backfill:{cid}:newest_id")
                store.delete_meta(f"backfill:{cid}:complete")
        previous = self.rescan
        self.rescan = True
        try:
            for cid in self.channel_ids:
                channel = self._channels.get(cid)
                if channel is not None:
                    await self.dump_history(channel)
        finally:
            self.rescan = previous
        self._refresh_backfill_complete()

    async def reconcile_recent(self) -> int:
        """Re-read recent messages to catch offline deaths/edits/restarts."""
        limit = self.reconcile_limit
        if limit <= 0:
            return 0
        total = 0
        for cid in self.channel_ids:
            channel = self._channels.get(cid) or self.get_channel(cid)
            if channel is None:
                continue
            try:
                messages = [m async for m in channel.history(limit=limit, oldest_first=False)]
            except Exception as exc:
                log.warning("Cannot reconcile channel %s: %s", cid, exc)
                continue
            for message in reversed(messages):
                self._ingest(message, historical=True)
                total += 1
        await self.backfill_restarts()
        log.info("Reconciled %d recent message(s)", total)
        return total

    async def backfill_restarts(self) -> None:
        """Recover recent restart embeds via Discord search (per channel)."""
        if not self.service:
            return
        if not self.guild_id:
            log.warning("GUILD_ID is not configured; skipping restart search backfill.")
            return
        for cid in self.channel_ids:
            route = Route(
                "GET", "/guilds/{guild_id}/messages/search", guild_id=self.guild_id
            )
            try:
                data = await self.http.request(route, params={
                    "content": "Server Restarted", "channel_id": cid,
                    "limit": 25, "sort_by": "timestamp", "sort_order": "desc",
                })
            except discord.HTTPException as exc:
                log.warning("Cannot search recent restart announcements: %s", exc)
                continue
            if not isinstance(data, dict):
                log.warning("Cannot search recent restart announcements: unexpected response")
                continue
            groups = data.get("messages") or []
            raw = [group[0] if isinstance(group, list) else group for group in groups]
            raw.sort(key=lambda item: int(item.get("id") or 0))
            seen: set[int] = set()
            count = 0
            for item in raw:
                message = search_message(item, self.guild_id, cid)
                if message is None or message.id in seen:
                    continue
                titles = [(embed.title or "").strip().lower() for embed in message.embeds]
                if "server restarted!" not in titles:
                    continue
                seen.add(message.id)
                self.service.ingest(message, historical=True)
                count += 1
            log.info("Backfilled %d server restart message(s) for channel %s", count, cid)

    async def on_message(self, message: discord.Message) -> None:
        if self.guild_id and getattr(getattr(message, "guild", None), "id", None) != self.guild_id:
            return
        if message.channel.id not in self.channel_ids:
            return
        log.debug("Message %s: %s", getattr(message, "id", "?"), format_message(message))
        self._ingest(message, historical=False)

    async def on_message_edit(self, before: discord.Message, after: discord.Message) -> None:
        if not self.service:
            return
        if self.guild_id and getattr(getattr(after, "guild", None), "id", None) != self.guild_id:
            return
        if after.channel.id not in self.channel_ids:
            return
        changes = self.service.ingest(after)
        if changes and any(change.get("type") == "death" for change in changes):
            log.info("Recorded death for message %s", after.id)
        if changes and any(change.get("type") == "restart" for change in changes):
            log.info("Recorded restart update for message %s", after.id)

    async def on_raw_message_edit(self, payload: discord.RawMessageUpdateEvent) -> None:
        if not self.service or payload.channel_id not in self.channel_ids:
            return
        if self.guild_id and payload.guild_id is not None and payload.guild_id != self.guild_id:
            return
        if getattr(payload, "cached_message", None) is not None:
            return  # on_message_edit already handles cached messages
        channel = self._channels.get(payload.channel_id)
        if channel is None and payload.channel_id == self.channel_id:
            channel = self._channel
        if channel is None:
            channel = self.get_channel(payload.channel_id)
        if channel is None:
            try:
                channel = await self.fetch_channel(payload.channel_id)
            except (discord.NotFound, discord.Forbidden, discord.HTTPException) as exc:
                log.warning("Cannot fetch channel %s for an edited message: %s",
                            payload.channel_id, exc)
                return
            self._channels[payload.channel_id] = channel
        try:
            message = await channel.fetch_message(payload.message_id)
        except (discord.NotFound, discord.Forbidden) as exc:
            log.warning("Cannot fetch edited message %s: %s", payload.message_id, exc)
            return
        except discord.HTTPException as exc:
            log.warning("Discord rejected the edited message fetch for %s: %s",
                        payload.message_id, exc)
            return
        if getattr(getattr(message, "channel", None), "id", None) not in self.channel_ids:
            return
        changes = self.service.ingest(message)
        if changes:
            log.info("Recorded %s update for message %s",
                     changes[-1].get("type", "spawn"), message.id)

    async def on_resumed(self) -> None:
        if self.service:
            self.service.connected = True

    async def on_disconnect(self) -> None:
        if self.service:
            self.service.connected = False
        log.warning("Disconnected, reconnecting...")


DEMO_PAIRS = [
    ("A Demonic Omega Tumbleweed has spawned!",
     "A Demonic Omega Tumbleweed was defeated by @Alice with 87.72% damage!"),
    ("An Omega Rock has spawned!",
     "An Omega Rock was defeated by @Bob with 12.5% damage!"),
    ("A Magic Super Ladybug has spawned!",
     "A Magic Super Ladybug was defeated!"),
    ("An Angelic Omega Dragon has spawned!",
     "An Angelic Omega Dragon was defeated by @_DNA_ with 99% damage!"),
    ("An Omega Unknown New Mob has spawned!",
     "An Omega Unknown New Mob was defeated by @Carol with 55% damage!"),
]


def seed_demo(service: SpawnService) -> None:
    """Populate a small historical demo dataset for pagination and stats."""
    base = datetime.now(timezone.utc) - timedelta(hours=4)
    for index in range(12):
        spawn_text, death_text = DEMO_PAIRS[index % len(DEMO_PAIRS)]
        stamp = base + timedelta(minutes=18 * index)
        message_id = f"seed-{index}"
        for event in service.parser.parse(
            [spawn_text], message_id=message_id, created_at=stamp,
            source="demo", historical=True, channel_id="demo",
        ):
            service.publish(event)
        if index % 3 != 0:
            for event in service.parser.parse_death(
                [death_text], message_id=message_id, created_at=stamp,
                edited_at=stamp + timedelta(minutes=5), source="demo",
                historical=True, channel_id="demo",
            ):
                service.publish(event)


async def demo_loop(service: SpawnService) -> None:
    index = 0
    while True:
        spawn_text, death_text = DEMO_PAIRS[index % len(DEMO_PAIRS)]
        created = datetime.now(timezone.utc)
        message_id = f"demo-{created.timestamp()}-{index}"
        for event in service.parser.parse(
            [spawn_text], message_id=message_id, created_at=created,
            source="demo", channel_id="demo",
        ):
            service.publish(event)
        if index % 4 == 3:
            for event in service.parser.parse_restart(
                ["Server Restarted!", "1 server has restarted.", "AS",
                 "```\nPlains\n```"],
                message_id=f"{message_id}:restart", created_at=created,
                source="demo", channel_id="demo",
            ):
                service.publish(event)
        await asyncio.sleep(8)
        for event in service.parser.parse_death(
            [death_text], message_id=message_id, created_at=created,
            edited_at=datetime.now(timezone.utc), source="demo", channel_id="demo",
        ):
            service.publish(event)
        index += 1
        await asyncio.sleep(4)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--limit", type=int, default=0,
        help="messages to backfill per run (default 0 = full channel history)",
    )
    parser.add_argument(
        "--no-backfill", action="store_true", help="skip the history dump on start"
    )
    parser.add_argument(
        "--rescan", action="store_true",
        help="ignore saved backfill checkpoints and rescan full history",
    )
    parser.add_argument(
        "--reconcile-limit", type=int, default=_settings_int("RECONCILE_LIMIT") or 200,
        help="recent messages re-read on start to catch offline deaths (default 200)",
    )
    parser.add_argument(
        "--backfill-limit", type=int, default=_settings_int("BACKFILL_LIMIT"),
        help="max messages scanned per channel per backfill run (default 0 = all)",
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    parser.add_argument(
        "--local", action="store_true",
        help="local all-in-one mode: serve API and static site on loopback",
    )
    parser.add_argument(
        "--serve", action="store_true",
        help="serve authenticated spawn API on BOT_HOST:BOT_PORT (requires API_TOKEN)",
    )
    parser.add_argument(
        "--demo", action="store_true",
        help="serve a separate synthetic demo feed without Discord",
    )
    return parser.parse_args(argv)


def _project_path(raw: str) -> Path:
    path = Path(raw)
    if path.is_absolute():
        return path
    return ENV_FILE.parent / path


async def run(args: argparse.Namespace) -> None:
    # Validate everything before connecting to Discord or starting a listener so
    # a missing setting fails immediately with an actionable message.
    live = None if args.demo else resolve_live_config(_env)
    local = bool(args.local)
    serve = bool(args.serve) or (args.demo and not local)
    if serve:
        api_token = require_api_token(_env)
    else:
        api_token = str(_env.get("API_TOKEN") or "").strip().strip("'\"") or None
    service = None
    runner = None
    demo_task = None
    client = None
    try:
        if local or serve:
            database = "var/demo.sqlite3" if args.demo else (_env.get("DATABASE_PATH") or "var/spawns.sqlite3")
            db_path = _project_path(database)
            retention = _settings_int("SPAWN_RETENTION")
            change_retention = _settings_int("CHANGE_RETENTION")
            restart_retention = _settings_int("RESTART_RETENTION") or 500
            store = EventStore(
                db_path, retention=retention, change_retention=change_retention,
                restart_retention=restart_retention,
            )
            service = SpawnService(store, demo=args.demo)
            service.database_path = str(db_path)
            static_dir = None
            if local:
                static_dir = _project_path(_env.get("STATIC_DIR") or "dist")
            cors_raw = str(_env.get("CORS_ORIGINS") or "").strip()
            cors_origins = [part.strip() for part in cors_raw.split(",") if part.strip()]
            if not cors_origins and not local:
                cors_origins = ["*"]
            app = create_app(service, api_token or "", local=local, static_dir=static_dir,
                             enable_admin=local, cors_origins=cors_origins)
            runner = web.AppRunner(app, access_log=None, shutdown_timeout=2)
            await runner.setup()
            host = os.environ.get("BOT_HOST") or _env.get("BOT_HOST") or "127.0.0.1"
            port = int(os.environ.get("BOT_PORT") or _env.get("BOT_PORT") or "8090")
            if local and host not in ("127.0.0.1", "localhost", "::1"):
                raise ConfigError(
                    "--local binds loopback only. Use BOT_HOST=127.0.0.1 or --serve with API_TOKEN."
                )
            await web.TCPSite(runner, host, port).start()
            log.info("Zorr Hub %s listening at http://%s:%s",
                     "local site" if local else "API", host, port)

        if args.demo:
            if service is None:
                raise ConfigError("--demo requires --local or --serve (and API_TOKEN for --serve).")
            service.connected = True
            service.backfill_complete = True
            service.register_channel("demo", "demo")
            service.update_channel_backfill("demo", scanned=0, oldestId=None,
                                            complete=True, resumed=False)
            seed_demo(service)
            demo_task = asyncio.create_task(demo_loop(service))
            await demo_task
        else:
            token, guild_id, channel_ids = live
            client = ChannelReader(
                limit=max(0, args.limit), backfill=not args.no_backfill,
                service=service, guild_id=guild_id, channel_ids=channel_ids,
                reconcile_limit=max(0, args.reconcile_limit),
                backfill_limit=max(0, args.backfill_limit),
                rescan=args.rescan,
            )
            if service is not None:
                service.reconcile_callback = client.reconcile_recent
                service.backfill_callback = client.rebackfill_all
            await client.start(token)
    finally:
        if demo_task:
            demo_task.cancel()
            with suppress(asyncio.CancelledError):
                await demo_task
        if client:
            await client.close()
        if runner:
            await runner.cleanup()
        if service:
            service.store.close()


def main() -> None:
    args = parse_args()
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    logging.getLogger("discord").setLevel(
        logging.DEBUG if args.verbose else logging.WARNING
    )
    try:
        asyncio.run(run(args))
    except ConfigError as error:
        print(f"Configuration error: {error}", file=sys.stderr)
        raise SystemExit(1)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
