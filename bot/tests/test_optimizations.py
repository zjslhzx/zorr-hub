import asyncio
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from aiohttp.test_utils import TestClient, TestServer

from notifier.api import SpawnService, create_app, history_payload
from notifier.parser import SpawnParser
from notifier.store import EventStore

UTC = timezone.utc
BASE = datetime(2026, 10, 21, 12, 0, tzinfo=UTC)


class OptimizationTests(unittest.TestCase):
    def setUp(self):
        self.parser = SpawnParser()

    def message(self, message_id, text, *, offset_minutes=0, edited_minutes=None):
        created = BASE + timedelta(minutes=offset_minutes)
        edited = BASE + timedelta(minutes=edited_minutes) if edited_minutes is not None else None
        return SimpleNamespace(
            id=int(message_id),
            channel=SimpleNamespace(id=111),
            guild=SimpleNamespace(id=123),
            content=text,
            embeds=[], attachments=[], stickers=[], mentions=[],
            created_at=created, edited_at=edited,
            jump_url=f"https://discord.com/channels/123/111/{message_id}",
            author=SimpleNamespace(id=1, name="announcer"),
        )

    def event(self, message_id, *, offset_minutes=0, text="A Normal Rock has spawned!"):
        return self.parser.parse(
            [text], message_id=str(message_id),
            created_at=BASE + timedelta(minutes=offset_minutes),
            historical=False, channel_id="111",
        )[0]

    def test_snapshot_includes_recent_death_of_old_spawn(self):
        store = EventStore(":memory:")
        service = SpawnService(store)
        for i in range(1, 202):
            service.ingest(self.message(i, "A Normal Rock has spawned!", offset_minutes=i),
                           historical=True)
        service.ingest(
            self.message(1, "A Normal Rock was defeated by @Alice!", offset_minutes=10,
                         edited_minutes=40),
            historical=True,
        )
        old_key = self.event(1)["key"]
        payload = history_payload(service, 0, 200)
        keys = {event["key"] for event in payload["events"]}
        self.assertIn(old_key, keys)
        self.assertFalse(payload["hasMore"])
        self.assertEqual(payload["oldestId"], store.latest(200)[0]["id"])

    def test_historical_events_are_not_broadcast_live(self):
        store = EventStore(":memory:")
        service = SpawnService(store)
        queue = asyncio.Queue()
        service.listeners.add(queue)
        service.ingest(self.message(1, "A Normal Rock has spawned!"), historical=True)
        service.ingest(self.message(2, "A Normal Rock has spawned!"), historical=False)
        self.assertEqual(queue.get_nowait()["key"], self.event(2)["key"])
        self.assertTrue(queue.empty())

    def test_last_timestamps_are_monotonic(self):
        store = EventStore(":memory:")
        service = SpawnService(store)
        service.ingest(self.message(1, "A Normal Rock has spawned!", offset_minutes=60))
        newest_spawn = service.last_spawn_at
        service.ingest(self.message(2, "A Normal Rock has spawned!", offset_minutes=5),
                       historical=True)
        self.assertEqual(service.last_spawn_at, newest_spawn)
        service.ingest(
            self.message(1, "A Normal Rock was defeated by @Alice!", offset_minutes=10,
                         edited_minutes=120),
        )
        newest_death = service.last_death_at
        service.ingest(
            self.message(2, "A Normal Rock was defeated by @Alice!", offset_minutes=10,
                         edited_minutes=30),
            historical=True,
        )
        self.assertEqual(service.last_death_at, newest_death)

    def test_counters_and_unknown_mobs_persist_across_restart(self):
        store = EventStore(":memory:")
        service = SpawnService(store)
        service.ingest(self.message(1, "An Omega Brand New Mob has spawned!"), historical=True)
        service.ingest(
            self.message(2, "An Omega Rock has spawned but this sentence is truncated"),
            historical=True,
        )
        restarted = SpawnService(store)
        self.assertEqual(restarted.unparsed_spawns, 1)
        self.assertEqual(restarted.unknown_mobs, {"Brand New Mob"})

    def test_batch_writes_commit_together_and_filter_by_mobs(self):
        store = EventStore(":memory:")
        with store.batch():
            store.add_spawn(self.event(1, text="A Normal Rock has spawned!"))
            store.add_spawn(self.event(2, text="A Normal Tumbleweed has spawned!"))
        self.assertEqual(store.count(), 2)
        result = store.history({"mobs": "rock,tumbleweed"})
        self.assertEqual(result["total"], 2)
        rock = store.history({"mobs": "rock"})
        self.assertEqual(rock["total"], 1)
        self.assertEqual(rock["events"][0]["mob"], "rock")

    def test_transaction_rolls_back_on_error(self):
        store = EventStore(":memory:")
        with self.assertRaises(RuntimeError):
            with store.batch():
                store.add_spawn(self.event(1))
                raise RuntimeError("boom")
        self.assertEqual(store.count(), 0)

    def test_admin_routes_disabled_and_local_requires_header(self):
        store = EventStore(":memory:")
        service = SpawnService(store)
        app = create_app(service, "secret", enable_admin=False)

        async def disabled():
            async with TestClient(TestServer(app)) as client:
                response = await client.post(
                    "/spawn/api/admin/backfill",
                    headers={"Authorization": "Bearer secret"},
                )
                self.assertEqual(response.status, 404)
                status = await client.get("/api/status")
                self.assertIn("Content-Security-Policy", status.headers)
                self.assertEqual(status.headers["X-Frame-Options"], "DENY")

        asyncio.run(disabled())

        local_app = create_app(service, "", local=True, enable_admin=True)

        async def local_csrf():
            async with TestClient(TestServer(local_app)) as client:
                denied = await client.post("/api/admin/backfill")
                self.assertEqual(denied.status, 403)
                allowed = await client.post(
                    "/api/admin/backfill", headers={"X-Zorr-Admin": "1"},
                )
                self.assertNotEqual(allowed.status, 403)

        asyncio.run(local_csrf())


if __name__ == "__main__":
    unittest.main()
