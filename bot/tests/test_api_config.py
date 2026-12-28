import asyncio
import unittest

from aiohttp.test_utils import TestClient, TestServer

from notifier.api import SpawnService, create_app
from notifier.store import EventStore

TOKEN = "private-test-token"
ORIGIN = "https://zorr-hub.traesite.cn"
AUTH = {"Authorization": "Bearer " + TOKEN}


class ApiCorsTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.store = EventStore(":memory:")
        self.service = SpawnService(self.store)
        app = create_app(
            self.service, TOKEN, heartbeat=0.05, cors_origins=[ORIGIN]
        )
        self.client = TestClient(TestServer(app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        self.store.close()

    async def test_preflight_and_allowed_origin_headers(self):
        preflight = await self.client.options(
            "/spawn/api/status",
            headers={
                "Origin": ORIGIN,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Authorization",
            },
        )
        self.assertEqual(preflight.status, 204)
        self.assertEqual(preflight.headers["Access-Control-Allow-Origin"], ORIGIN)
        self.assertIn("Authorization", preflight.headers["Access-Control-Allow-Headers"])
        self.assertIn("OPTIONS", preflight.headers["Access-Control-Allow-Methods"])

        denied = await self.client.get("/spawn/api/status", headers={"Origin": ORIGIN})
        self.assertEqual(denied.status, 401)
        self.assertEqual(denied.headers["Access-Control-Allow-Origin"], ORIGIN)

        allowed = await self.client.get(
            "/spawn/api/status", headers={"Origin": ORIGIN, **AUTH}
        )
        self.assertEqual(allowed.status, 200)
        self.assertEqual(allowed.headers["Access-Control-Allow-Origin"], ORIGIN)

        other = await self.client.get(
            "/spawn/api/status", headers={"Origin": "https://evil.example", **AUTH}
        )
        self.assertEqual(other.status, 200)
        self.assertNotIn("Access-Control-Allow-Origin", other.headers)

    async def test_stream_accepts_query_token_only_on_stream_paths(self):
        wrong = await self.client.get("/spawn/api/status?token=" + TOKEN)
        self.assertEqual(wrong.status, 401)

        bad_stream = await self.client.get("/spawn/api/stream?token=wrong")
        self.assertEqual(bad_stream.status, 401)

        stream = await asyncio.wait_for(
            self.client.get(f"/spawn/api/stream?token={TOKEN}", headers={"Origin": ORIGIN}),
            timeout=3,
        )
        try:
            self.assertEqual(stream.status, 200)
            self.assertEqual(stream.headers["Access-Control-Allow-Origin"], ORIGIN)
            self.assertTrue(stream.headers["Content-Type"].startswith("text/event-stream"))
            chunk = await asyncio.wait_for(stream.content.read(64), timeout=3)
            self.assertTrue(chunk)
        finally:
            stream.close()


if __name__ == "__main__":
    unittest.main()
