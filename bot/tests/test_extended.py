import asyncio
import json
import sqlite3
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from aiohttp.test_utils import TestClient, TestServer

import main
from main import ChannelReader
from notifier.api import SpawnService, _safe_static_path, create_app
from notifier.parser import SpawnParser
from notifier.store import EventStore

UTC = timezone.utc


def spawn_event(parser, message_id="1", text="A Demonic Omega Tumbleweed has spawned!",
                *, created_at=None, historical=False, channel="111"):
    return parser.parse(
        [text], message_id=message_id,
        created_at=created_at or datetime(2026, 10, 21, 12, 0, tzinfo=UTC),
        historical=historical, channel_id=channel,
    )[0]


def death_event(parser, message_id="1",
                text="A Demonic Omega Tumbleweed was defeated by @Alice with 10% damage!",
                *, created_at=None, edited_at=None, historical=False, channel="111"):
    return parser.parse_death(
        [text], message_id=message_id,
        created_at=created_at or datetime(2026, 10, 21, 12, 0, tzinfo=UTC),
        edited_at=edited_at or datetime(2026, 10, 21, 12, 10, tzinfo=UTC),
        historical=historical, channel_id=channel,
    )[0]


def fake_message(message_id, text, *, channel_id=111, guild_id=123,
                 created_at=None, edited_at=None):
    return SimpleNamespace(
        id=int(message_id),
        channel=SimpleNamespace(id=channel_id),
        guild=SimpleNamespace(id=guild_id),
        content=text,
        embeds=[], attachments=[], stickers=[], mentions=[],
        created_at=created_at or datetime(2026, 10, 21, 12, 0, tzinfo=UTC),
        edited_at=edited_at,
        jump_url=f"https://discord.com/channels/{guild_id}/{channel_id}/{message_id}",
        author=SimpleNamespace(id=1, name="announcer"),
    )


class ParserExtendedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.parser = SpawnParser()

    def test_damage_percent_is_parsed_and_absent_is_none(self):
        got = death_event(self.parser, text="An Omega Rock was defeated by @Alice with 10% damage!")
        self.assertEqual(got["damagePct"], 10.0)
        got = death_event(self.parser, text="An Omega Rock was defeated by @Bob with 12.5% damage!")
        self.assertEqual(got["damagePct"], 12.5)
        got = death_event(self.parser, text="An Omega Rock was defeated by @_DNA_!")
        self.assertIsNone(got["damagePct"])
        self.assertEqual(got["killedBy"], "_DNA_")

    def test_unknown_identity_fields_are_stable(self):
        got = spawn_event(self.parser, text="An Omega Brand New Mob has spawned!")
        self.assertEqual(got["mob"], "brand_new_mob")
        self.assertEqual(got["mobName"], "Brand New Mob")
        self.assertFalse(got["known"])
        self.assertTrue(got["knownRarity"])
        self.assertEqual(got["rarityName"], "Omega")
        self.assertEqual(got["variantName"], "Normal")
        got = spawn_event(self.parser, text="A WeirdVariant Omega Rock has spawned!")
        self.assertEqual(got["mob"], "rock")
        self.assertEqual(got["variant"], "weirdvariant")
        self.assertFalse(got["knownVariant"])
        self.assertTrue(got["known"])
        got = spawn_event(self.parser, text="A MegaUltra Rock has spawned!")
        self.assertEqual(got["rarity"], -1)
        self.assertEqual(got["rarityName"], "MegaUltra")
        self.assertFalse(got["knownRarity"])


class StoreMigrationTests(unittest.TestCase):
    def test_legacy_v1_database_is_migrated_without_moving_ids_or_cursor(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "legacy.db"
            legacy = sqlite3.connect(path)
            legacy.execute(
                "CREATE TABLE spawns (id INTEGER PRIMARY KEY AUTOINCREMENT, "
                "event_key TEXT NOT NULL UNIQUE, payload TEXT NOT NULL)"
            )
            for spawn_id, message_id in [(5, "old-a"), (9, "old-b")]:
                payload = {
                    "key": f"{message_id}:0", "messageId": message_id,
                    "mob": "rock", "rarity": 8, "variant": "normal",
                    "name": "Omega Rock", "createdAt": "2026-10-21T12:00:00Z",
                    "historical": True, "source": "discord", "sourceUrl": "",
                }
                legacy.execute(
                    "INSERT INTO spawns(id, event_key, payload) VALUES (?,?,?)",
                    (spawn_id, payload["key"], json.dumps(payload)),
                )
            legacy.commit()
            legacy.close()

            store = EventStore(path)
            self.assertEqual(store.get_meta("schema_version"), "2")
            self.assertEqual(store.cursor, 9)
            self.assertEqual(store.first_id, 5)
            rows = store.latest(10)
            self.assertEqual([row["id"] for row in rows], [5, 9])
            self.assertEqual([row["sequence"] for row in rows], [5, 9])
            self.assertEqual(rows[0]["type"], "spawn")
            self.assertFalse(rows[0]["dead"])
            self.assertTrue(rows[0]["known"])
            self.assertEqual(len(store.after(0)), 2)
            self.assertEqual(store.history({"q": "rock"})["total"], 2)

            added = store.add_spawn(spawn_event(self.parser(), "new"))
            self.assertEqual(added["id"], 10)
            self.assertEqual(added["sequence"], 10)
            store.close()

    @classmethod
    def parser(cls):
        return SpawnParser()


class StoreRetentionAndQueryTests(unittest.TestCase):
    def setUp(self):
        self.store = EventStore(":memory:")
        self.parser = SpawnParser()

    def tearDown(self):
        self.store.close()

    def test_unlimited_default_keeps_full_archive_and_explicit_limits_apply(self):
        for i in range(30):
            self.store.add_spawn(spawn_event(self.parser, str(i)))
        self.assertEqual(self.store.count(), 30)
        self.assertEqual(len(self.store.after(0)), 30)
        self.store.close()

        self.store = EventStore(":memory:", retention=5, change_retention=8)
        for i in range(30):
            self.store.add_spawn(spawn_event(self.parser, str(i)))
        self.assertEqual(self.store.count(), 5)
        self.assertEqual(len(self.store.after(0)), 8)
        self.assertGreater(self.store.first_id, 1)

    def test_history_filters_pagination_and_export_order(self):
        base = datetime(2026, 10, 21, 12, 0, tzinfo=UTC)
        self.store.add_spawn(spawn_event(self.parser, "1", channel="111"))
        self.store.add_spawn(spawn_event(
            self.parser, "2", text="An Omega Brand New Mob has spawned!",
            created_at=base + timedelta(minutes=1), channel="222",
        ))
        self.store.add_death(death_event(
            self.parser, "1", created_at=base,
            edited_at=base + timedelta(minutes=5), channel="111",
        ))
        self.store.add_death(death_event(
            self.parser, "1", text="A Demonic Omega Tumbleweed was defeated by @Alice with 25% damage!",
            created_at=base, edited_at=base + timedelta(minutes=6), channel="111",
        ))
        self.assertEqual(self.store.count(), 2)
        self.assertEqual(self.store.count({"type": "death"}), 1)
        self.assertEqual(self.store.count({"type": "spawn"}), 1)
        self.assertEqual(self.store.count({"alive": "true"}), 1)
        self.assertEqual(self.store.count({"known": "false"}), 1)
        self.assertEqual(self.store.count({"channel": "222"}), 1)
        self.assertEqual(self.store.count({"killer": "@Alice"}), 1)
        self.assertEqual(self.store.count({"mob": "tumbleweed"}), 1)
        self.assertEqual(self.store.count({"rarity": "8"}), 2)
        self.assertEqual(self.store.count({"rarity": "Omega"}), 2)
        self.assertEqual(self.store.count({"variant": "demonic"}), 1)
        self.assertEqual(self.store.count({"q": "Brand New"}), 1)
        self.assertEqual(self.store.count({"from": "2026-10-21", "to": "2026-10-21"}), 2)

        page = self.store.history(limit=1)
        self.assertTrue(page["hasMore"])
        self.assertEqual(page["total"], 2)
        self.assertEqual(page["events"][0]["messageId"], "2")
        rest = self.store.history(limit=1, before_id=page["nextBefore"])
        self.assertFalse(rest["hasMore"])
        self.assertEqual(rest["events"][0]["messageId"], "1")
        self.assertEqual(rest["events"][0]["killedBy"], "Alice")
        self.assertEqual(rest["events"][0]["damagePct"], 25.0)

        rows = self.store.export_rows()
        self.assertEqual([row["messageId"] for row in rows], ["1", "2"])

    def test_stats_aggregates_totals_mobs_killers_and_rarities(self):
        base = datetime(2026, 10, 21, 12, 0, tzinfo=UTC)
        self.store.add_spawn(spawn_event(self.parser, "1", channel="111"))
        self.store.add_death(death_event(self.parser, "1", created_at=base,
                                         edited_at=base + timedelta(minutes=1)))
        self.store.add_spawn(spawn_event(self.parser, "2", created_at=base + timedelta(minutes=2),
                                         channel="222"))
        stats = self.store.stats("all")
        self.assertEqual(stats["totalSpawns"], 2)
        self.assertEqual(stats["totalDeaths"], 1)
        self.assertEqual(stats["alive"], 1)
        self.assertEqual(stats["topMobs"][0]["mob"], "tumbleweed")
        self.assertEqual(stats["topMobs"][0]["count"], 2)
        self.assertEqual(stats["topKillers"][0]["killer"], "Alice")
        self.assertEqual(stats["topKillers"][0]["avgDamage"], 10.0)
        self.assertEqual({row["rarity"] for row in stats["rarities"]}, {8})
        self.assertEqual(stats["variants"][0]["variant"], "demonic")

        stats = self.store.stats("all", channel="222")
        self.assertEqual(stats["totalSpawns"], 1)
        self.assertEqual(stats["totalDeaths"], 0)
        future = datetime.now(UTC) + timedelta(days=1)
        self.assertEqual(self.store.stats("24h", now=future)["totalSpawns"], 0)

    def test_dead_letters_are_deduplicated(self):
        self.assertTrue(self.store.add_dead_letter(
            channel_id="111", message_id="9", reason="unparsed_spawn", text="Mob Spawned!"))
        self.assertFalse(self.store.add_dead_letter(
            channel_id="111", message_id="9", reason="unparsed_spawn", text="Mob Spawned!"))
        self.assertTrue(self.store.add_dead_letter(
            channel_id="111", message_id="9", reason="unparsed_defeat", text="x"))
        self.assertEqual(self.store.dead_letter_count(), 2)
        letters = self.store.dead_letters()
        self.assertEqual(len(letters), 2)
        self.assertEqual(letters[0]["reason"], "unparsed_defeat")


class ServiceAndApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.store = EventStore(":memory:")
        self.service = SpawnService(self.store)
        self.service.connected = True
        self.client = TestClient(TestServer(
            create_app(self.service, "private-test-token", heartbeat=0.05)
        ))
        await self.client.start_server()
        self.headers = {"Authorization": "Bearer private-test-token"}

    async def asyncTearDown(self):
        await self.client.close()
        self.store.close()

    async def test_history_stats_export_and_dead_letters_routes(self):
        base = datetime.now(UTC) - timedelta(minutes=10)
        message = fake_message("1", "A Demonic Omega Tumbleweed has spawned!", created_at=base)
        self.service.ingest(message, historical=True)
        death = fake_message("1", "A Demonic Omega Tumbleweed was defeated by @Alice with 10% damage!",
                             created_at=base, edited_at=base + timedelta(minutes=5))
        self.service.ingest(death)

        response = await self.client.get(
            "/api/history?q=tumbleweed&limit=10", headers=self.headers)
        history = await response.json()
        self.assertEqual(history["total"], 1)
        self.assertEqual(history["events"][0]["killedBy"], "Alice")
        self.assertEqual(history["filters"]["q"], "tumbleweed")

        alias = await self.client.get("/spawn/api/history", headers=self.headers)
        self.assertEqual(alias.status, 200)

        stats = await (await self.client.get(
            "/api/stats?window=24h", headers=self.headers)).json()
        self.assertEqual(stats["window"], "24h")
        self.assertEqual(stats["topKillers"][0]["killer"], "Alice")

        csv_response = await self.client.get(
            "/api/export?format=csv&q=tumbleweed", headers=self.headers)
        self.assertEqual(csv_response.status, 200)
        self.assertIn("text/csv", csv_response.headers["Content-Type"])
        self.assertIn("attachment", csv_response.headers["Content-Disposition"])
        body = await csv_response.read()
        self.assertTrue(body.startswith(b"\xef\xbb\xbf"))
        text = body.decode("utf-8-sig")
        self.assertIn("killedBy", text.splitlines()[0])
        self.assertIn("Alice", text)

        json_response = await self.client.get(
            "/api/export?format=json", headers=self.headers)
        rows = await json_response.json()
        self.assertEqual(rows[0]["damagePct"], 10.0)

        bad = await self.client.get("/api/export?format=xml", headers=self.headers)
        self.assertEqual(bad.status, 400)
        bad_before = await self.client.get("/api/history?before=abc", headers=self.headers)
        self.assertEqual(bad_before.status, 400)

        await self.client.post("/api/admin/reconcile", headers=self.headers)
        letters = await (await self.client.get(
            "/api/dead-letters", headers=self.headers)).json()
        self.assertIn("deadLetters", letters)

    async def test_unparsed_messages_become_dead_letters_and_unknown_mobs_are_tracked(self):
        unparsed = fake_message("10", "Mob Spawned! Something went wrong", channel_id=111)
        self.service.ingest(unparsed)
        unparsed_death = fake_message("11", "Something was defeated!", channel_id=111)
        self.service.ingest(unparsed_death)
        unparsed_restart = fake_message("12", "Server Restarted! No regions listed", channel_id=111)
        self.service.ingest(unparsed_restart)
        self.assertEqual(self.service.unparsed_spawns, 1)
        self.assertEqual(self.service.unparsed_deaths, 1)
        self.assertEqual(self.service.unparsed_restarts, 1)
        self.assertEqual(self.service.store.dead_letter_count(), 3)

        unknown = fake_message("13", "An Omega Brand New Mob has spawned!", channel_id=111)
        changes = self.service.ingest(unknown)
        self.assertEqual(len(changes), 1)
        self.assertFalse(changes[0]["known"])
        status = await (await self.client.get("/api/status", headers=self.headers)).json()
        self.assertEqual(status["unknownMobs"], 1)
        self.assertEqual(status["unknownMobNames"], ["Brand New Mob"])
        self.assertEqual(status["deadLetters"], 3)
        self.assertEqual(status["totalSpawns"], 1)

    async def test_admin_actions_require_callbacks_and_report_running_state(self):
        response = await self.client.post("/api/admin/reconcile", headers=self.headers)
        self.assertEqual(response.status, 409)
        self.assertEqual((await response.json())["reason"], "unavailable")

        gate = asyncio.Event()
        called = []

        async def reconcile():
            called.append("reconcile")
            await gate.wait()

        self.service.reconcile_callback = reconcile
        response = await self.client.post("/api/admin/reconcile", headers=self.headers)
        self.assertEqual(response.status, 200)
        self.assertTrue((await response.json())["started"])
        await asyncio.sleep(0)
        self.assertEqual(called, ["reconcile"])
        second = await self.client.post("/api/admin/reconcile", headers=self.headers)
        self.assertEqual(second.status, 409)
        self.assertEqual((await second.json())["reason"], "already running")
        gate.set()
        await self.service.task
        await asyncio.sleep(0)

        backfill = await self.client.post("/api/admin/backfill", headers=self.headers)
        self.assertEqual(backfill.status, 409)
        self.assertEqual((await backfill.json())["reason"], "unavailable")

        demo = SpawnService(self.store, demo=True)
        demo.reconcile_callback = reconcile
        self.assertEqual(demo.request_reconcile()["reason"], "unavailable")

    async def test_channels_and_backfill_progress_are_reported(self):
        self.service.register_channel(111, "main")
        self.service.update_channel_backfill(111, scanned=10, complete=True, oldestId=5)
        status = await (await self.client.get("/api/status", headers=self.headers)).json()
        self.assertEqual(status["channels"][0]["id"], "111")
        self.assertEqual(status["channels"][0]["name"], "main")
        self.assertEqual(status["channels"][0]["backfill"]["scanned"], 10)
        self.assertTrue(status["channels"][0]["backfill"]["complete"])


class LocalStaticTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        (root / "index.html").write_text("<h1>hub</h1>", encoding="utf-8")
        (root / "404.html").write_text("missing page", encoding="utf-8")
        (root / "assembler").mkdir()
        (root / "assembler" / "index.html").write_text("assembler", encoding="utf-8")
        (root / "assets").mkdir()
        (root / "assets" / "app.abcdef123456.js").write_text("export {}", encoding="utf-8")
        (root / "assets" / "plain.js").write_text("export {}", encoding="utf-8")
        (root / ".env").write_text("SECRET=1", encoding="utf-8")
        self.root = root
        self.store = EventStore(":memory:")
        self.service = SpawnService(self.store, demo=True)
        self.client = TestClient(TestServer(
            create_app(self.service, "", local=True, static_dir=root)
        ))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        self.store.close()
        self.tmp.cleanup()

    async def test_local_mode_bypasses_auth_and_serves_static_files_safely(self):
        self.assertEqual((await self.client.get("/api/status")).status, 200)
        self.assertEqual((await self.client.get("/spawn/api/status")).status, 200)

        root = await self.client.get("/")
        self.assertEqual(root.status, 200)
        self.assertIn("text/html", root.headers["Content-Type"])
        self.assertIn("hub", await root.text())

        redirect = await self.client.get("/assembler", allow_redirects=False)
        self.assertEqual(redirect.status, 301)
        self.assertEqual(redirect.headers["Location"], "/assembler/")
        page = await self.client.get("/assembler/")
        self.assertEqual(page.status, 200)
        self.assertEqual(await page.text(), "assembler")

        hashed = await self.client.get("/assets/app.abcdef123456.js")
        self.assertEqual(hashed.status, 200)
        self.assertIn("immutable", hashed.headers["Cache-Control"])
        self.assertIn("javascript", hashed.headers["Content-Type"])
        plain = await self.client.get("/assets/plain.js")
        self.assertEqual(plain.headers["Cache-Control"], "no-cache")

        missing = await self.client.get("/no/such/page")
        self.assertEqual(missing.status, 404)
        self.assertEqual(await missing.text(), "missing page")

        for unsafe in ["/../secret", "/.env", "/_headers", "/assembler/../../x", "/a\\b"]:
            self.assertIsNone(_safe_static_path(self.root, unsafe), unsafe)


class FakeChannel:
    def __init__(self, channel_id, pages):
        self.id = channel_id
        self.pages = {key: list(value) for key, value in pages.items()}
        self.calls = []

    def history(self, **kwargs):
        self.calls.append(kwargs)
        before = getattr(kwargs.get("before"), "id", None)
        after = getattr(kwargs.get("after"), "id", None)
        oldest_first = kwargs.get("oldest_first")
        if after is not None:
            key = ("after", after, oldest_first)
        elif before is not None:
            key = ("before", before, oldest_first)
        else:
            key = ("none", None, oldest_first)
        messages = self.pages.get(key, self.pages.get("default", []))
        limit = kwargs.get("limit")
        if limit is not None:
            messages = messages[:limit]

        async def iterator():
            for message in messages:
                yield message

        return iterator()


class BackfillCheckpointTests(unittest.IsolatedAsyncioTestCase):
    async def test_multichannel_backfill_resumes_and_catches_up_per_channel(self):
        self.store = EventStore(":memory:")
        self.service = SpawnService(self.store)
        reader = ChannelReader(
            limit=0, backfill=False, service=self.service, channel_ids=[456, 789]
        )
        old = [
            fake_message("300", "An Omega Rock has spawned!", channel_id=456),
            fake_message("200", "An Omega Rock has spawned!", channel_id=456),
            fake_message("100", "An Omega Rock has spawned!", channel_id=456),
        ]
        channel = FakeChannel(456, {
            ("none", None, False): old,
            ("after", 300, True): [
                fake_message("400", "An Omega Rock has spawned!", channel_id=456),
            ],
            ("before", 200, False): [
                fake_message("150", "An Omega Rock has spawned!", channel_id=456),
            ],
        })
        await reader.dump_history(channel)
        self.assertEqual(self.store.get_meta("backfill:456:complete"), "1")
        self.assertEqual(self.store.get_meta("backfill:456:newest_id"), "300")
        self.assertEqual(self.store.get_meta("backfill:456:oldest_id"), "100")
        self.assertEqual(self.service.channels[456]["backfill"]["complete"], True)
        self.assertEqual(self.store.count(), 3)

        # Completed checkpoint: only messages newer than newest_id are scanned.
        await reader.dump_history(channel)
        self.assertEqual(channel.calls[-1]["oldest_first"], True)
        self.assertEqual(channel.calls[-1]["after"].id, 300)
        self.assertEqual(self.store.get_meta("backfill:456:newest_id"), "400")
        self.assertEqual(self.store.count(), 4)

        # Simulate an interrupted earlier scan on a second channel.
        self.store.set_meta("backfill:789:oldest_id", "200")
        self.store.set_meta("backfill:789:newest_id", "300")
        self.store.set_meta("backfill:789:complete", "0")
        channel2 = FakeChannel(789, {
            ("before", 200, False): [
                fake_message("180", "An Omega Sand has spawned!", channel_id=789),
                fake_message("160", "An Omega Sand has spawned!", channel_id=789),
            ],
        })
        await reader.dump_history(channel2)
        self.assertEqual(channel2.calls[-1]["before"].id, 200)
        self.assertEqual(self.store.get_meta("backfill:789:complete"), "1")
        self.assertEqual(self.store.get_meta("backfill:789:oldest_id"), "160")
        self.assertEqual(self.store.count(), 6)
        self.store.close()

    async def test_rescan_clears_checkpoints(self):
        self.store = EventStore(":memory:")
        self.service = SpawnService(self.store)
        reader = ChannelReader(
            limit=0, backfill=False, service=self.service, channel_ids=[456], rescan=True
        )
        self.store.set_meta("backfill:456:complete", "1")
        self.store.set_meta("backfill:456:newest_id", "999")
        self.store.set_meta("backfill:456:oldest_id", "1")
        channel = FakeChannel(456, {
            ("none", None, False): [
                fake_message("5", "An Omega Rock has spawned!", channel_id=456),
            ],
        })
        await reader.dump_history(channel)
        self.assertIsNone(channel.calls[-1]["before"])
        self.assertEqual(self.store.get_meta("backfill:456:newest_id"), "5")
        self.assertEqual(self.store.get_meta("backfill:456:oldest_id"), "5")
        self.assertEqual(self.store.get_meta("backfill:456:complete"), "1")
        self.store.close()


if __name__ == "__main__":
    unittest.main()
