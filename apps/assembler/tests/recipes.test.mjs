import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeQuery,
  recipeMatchesQuery,
  filterEntries,
  countMatches,
  lookupPetal,
  toggleFavorite,
  isFavorite,
  isSnapshot,
  favoriteStatus,
  notificationPlan,
  formatOutputNames,
} from "../src/recipes.mjs";

const data = {
  source: { mode: "snapshot" },
  petals: {
    rock: { slug: "rock", name: "Rock" },
    sand: { slug: "sand", name: "Sand" },
    glass: { slug: "glass", name: "Glass" },
  },
};
const recipes = [
  { id: 0, inputs: [{ slug: "sand", count: 2 }], outputs: [{ slug: "glass", count: 1 }] },
  { id: 1, inputs: [{ slug: "rock", count: 3 }], outputs: [{ slug: "sand", count: 1 }] },
  { id: 2, inputs: [{ slug: "glass", count: 2 }], outputs: [{ slug: "rock", count: 1 }] },
];
const entries = recipes.map((recipe, index) => ({
  recipe,
  slot: 100 + index,
  start: (100 + index) * 60_000,
  end: (101 + index) * 60_000,
}));

test("query matching covers names and slugs in inputs and outputs", () => {
  assert.equal(normalizeQuery("  GlAsS "), "glass");
  assert.equal(recipeMatchesQuery(recipes[0], data, "sand"), true);
  assert.equal(recipeMatchesQuery(recipes[0], data, "glass"), true);
  assert.equal(recipeMatchesQuery(recipes[0], data, "rock"), false);
  assert.equal(recipeMatchesQuery(recipes[1], data, ""), true);
});

test("filters combine current, upcoming, favorites and query", () => {
  assert.deepEqual(
    filterEntries(entries, { data }).map((e) => e.recipe.id),
    [0, 1, 2],
  );
  assert.deepEqual(
    filterEntries(entries, { data, filter: "current" }).map((e) => e.recipe.id),
    [0],
  );
  assert.deepEqual(
    filterEntries(entries, { data, filter: "upcoming" }).map((e) => e.recipe.id),
    [1, 2],
  );
  assert.deepEqual(
    filterEntries(entries, { data, filter: "favorites", favorites: [2, "0"] }).map(
      (e) => e.recipe.id,
    ),
    [0, 2],
  );
  assert.deepEqual(
    filterEntries(entries, { data, query: "rock" }).map((e) => e.recipe.id),
    [1, 2],
  );
  assert.deepEqual(countMatches(entries, data, ""), { current: 1, upcoming: 2 });
  assert.deepEqual(countMatches(entries, data, "sand"), { current: 1, upcoming: 1 });
});

test("ingredient lookup reports producing and consuming recipes", () => {
  assert.deepEqual(lookupPetal(recipes, "sand"), {
    produces: [1],
    consumes: [0],
  });
  assert.deepEqual(lookupPetal(recipes, "missing"), { produces: [], consumes: [] });
});

test("favorites toggle immutably and status plans localized-ready alerts", () => {
  const next = toggleFavorite(["0"], 2);
  assert.deepEqual(next, ["0", "2"]);
  assert.deepEqual(toggleFavorite(next, "0"), ["2"]);
  assert.equal(isFavorite(next, 0), true);
  assert.equal(isFavorite(next, 1), false);

  const now = 101 * 60_000 - 30_000;
  assert.deepEqual(favoriteStatus(entries, [0], now).current.recipe.id, 0);
  assert.equal(favoriteStatus(entries, [2], now, 60_000).soon.length, 0);
  assert.equal(favoriteStatus(entries, [2], now).soon.length, 1);
  const soon = favoriteStatus(entries, [1], now, 60_000);
  assert.equal(soon.soon.length, 1);
  assert.equal(soon.soon[0].remaining, 30_000);

  const plan = notificationPlan(entries, [0, 1], now, 60_000);
  assert.deepEqual(plan.map((p) => p.type), ["start", "soon"]);
  assert.equal(plan[1].key, "soon:101:1");
});

test("snapshot detection and output names", () => {
  assert.equal(isSnapshot(data), true);
  assert.equal(isSnapshot({ source: { mode: "live" } }), false);
  assert.equal(formatOutputNames(recipes[0], data), "Glass");
});
