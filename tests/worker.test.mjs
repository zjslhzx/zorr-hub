import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

test("unified Worker proxies public spawn routes and preserves query parameters", async () => {
  const original = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(url.href);
    return Response.json({ ok: true });
  };
  const env = {
    BOT_API_URL: "https://bot.example.com",
    BOT_API_TOKEN: "x",
  };
  const call = (path, init) =>
    worker.fetch(new Request("https://zorr.example.com" + path, init), env);
  try {
    assert.equal((await call("/spawn/api/history?q=rock&limit=50&before=123")).status, 200);
    assert.equal((await call("/spawn/api/stats?window=7d")).status, 200);
    assert.equal((await call("/spawn/api/dead-letters?limit=20")).status, 200);
    assert.deepEqual(requested, [
      "https://bot.example.com/api/history?q=rock&limit=50&before=123",
      "https://bot.example.com/api/stats?window=7d",
      "https://bot.example.com/api/dead-letters?limit=20",
    ]);
  } finally {
    globalThis.fetch = original;
  }
});

test("admin write routes and arbitrary paths are not exposed through the Worker", async () => {
  const original = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return Response.json({});
  };
  const env = { BOT_API_URL: "https://bot.example.com", BOT_API_TOKEN: "x" };
  const call = (path, init) =>
    worker.fetch(new Request("https://zorr.example.com" + path, init), env);
  try {
    assert.equal((await call("/spawn/api/admin/reconcile", { method: "POST" })).status, 404);
    assert.equal((await call("/spawn/api/admin/backfill", { method: "POST" })).status, 404);
    assert.equal((await call("/spawn/api/unknown")).status, 404);
    assert.equal((await call("/api/status")).status, 404);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = original;
  }
});

test("CSV export passthrough keeps content type and disposition", async () => {
  const original = globalThis.fetch;
  let accept;
  globalThis.fetch = async (url, options) => {
    accept = options.headers.Accept;
    return new Response("mob,name\nrock,Rock\n", {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="spawns.csv"',
      },
    });
  };
  try {
    const response = await worker.fetch(
      new Request("https://zorr.example.com/spawn/api/export?format=csv&q=rock"),
      { BOT_API_URL: "https://bot.example.com", BOT_API_TOKEN: "x" },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "text/csv; charset=utf-8");
    assert.match(response.headers.get("Content-Disposition"), /spawns\.csv/);
    assert.equal(accept, "*/*");
    assert.match(await response.text(), /rock,Rock/);
  } finally {
    globalThis.fetch = original;
  }
});
