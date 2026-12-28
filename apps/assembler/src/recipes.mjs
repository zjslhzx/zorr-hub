// Pure recipe search, ingredient lookup and favorite helpers.

export function normalizeQuery(value) {
  return String(value ?? "").trim().toLowerCase();
}

export function recipeMatchesQuery(recipe, data, query) {
  const needle = normalizeQuery(query);
  if (!needle) return true;
  for (const item of [...recipe.inputs, ...recipe.outputs]) {
    const petal = data.petals[item.slug];
    if (petal && String(petal.name).toLowerCase().includes(needle)) return true;
    if (String(item.slug).toLowerCase().includes(needle)) return true;
  }
  return false;
}

export function filterEntries(entries, { query = "", filter = "all", favorites = [], data = null } = {}) {
  const favoriteIds = new Set([...favorites].map(String));
  return entries.filter((entry, index) => {
    if (filter === "current" && index !== 0) return false;
    if (filter === "upcoming" && index === 0) return false;
    if (filter === "favorites" && !favoriteIds.has(String(entry.recipe.id))) return false;
    return recipeMatchesQuery(entry.recipe, data, query);
  });
}

export function countMatches(entries, data, query) {
  const needle = normalizeQuery(query);
  if (!needle) return { current: 1, upcoming: Math.max(0, entries.length - 1) };
  let current = 0;
  let upcoming = 0;
  for (const [index, entry] of entries.entries()) {
    if (!recipeMatchesQuery(entry.recipe, data, needle)) continue;
    if (index === 0) current++;
    else upcoming++;
  }
  return { current, upcoming };
}

export function lookupPetal(recipes, slug) {
  const produces = [];
  const consumes = [];
  for (const [index, recipe] of recipes.entries()) {
    if (recipe.outputs.some((item) => item.slug === slug)) produces.push(index);
    if (recipe.inputs.some((item) => item.slug === slug)) consumes.push(index);
  }
  return { produces, consumes };
}

export function toggleFavorite(favorites, id) {
  const key = String(id);
  const next = new Set([...favorites].map(String));
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return [...next];
}

export function isFavorite(favorites, id) {
  return [...favorites].map(String).includes(String(id));
}

export function isSnapshot(data) {
  return data?.source?.mode === "snapshot";
}

export function favoriteStatus(entries, favorites, now, soonMs = 600_000) {
  const favoriteIds = new Set([...favorites].map(String));
  if (!entries.length) return { current: null, soon: [] };
  const current = favoriteIds.has(String(entries[0].recipe.id)) ? entries[0] : null;
  const soon = entries
    .filter(
      (entry, index) =>
        index > 0 &&
        favoriteIds.has(String(entry.recipe.id)) &&
        entry.start > now &&
        entry.start - now <= soonMs,
    )
    .map((entry) => ({ entry, remaining: entry.start - now }));
  return { current, soon };
}

// Notification candidates for favorites: "soon" within soonMs before start,
// and "start" once the favorite is the current recipe. Each has a stable
// dedupe key tied to the absolute slot so it fires once per rotation.
export function notificationPlan(entries, favorites, now, soonMs = 600_000) {
  const favoriteIds = new Set([...favorites].map(String));
  const plan = [];
  for (const [index, entry] of entries.entries()) {
    const id = String(entry.recipe.id);
    if (!favoriteIds.has(id)) continue;
    if (index === 0) {
      plan.push({
        type: "start",
        entry,
        key: `start:${entry.slot}:${id}`,
      });
      continue;
    }
    const remaining = entry.start - now;
    if (remaining > 0 && remaining <= soonMs) {
      plan.push({
        type: "soon",
        entry,
        remaining,
        key: `soon:${entry.slot}:${id}`,
      });
    }
  }
  return plan;
}

export function formatOutputNames(recipe, data) {
  return recipe.outputs
    .map((item) => data.petals[item.slug]?.name || item.slug)
    .join(" + ");
}
