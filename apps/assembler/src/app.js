import {
  formatRemaining,
  formatUntil,
  formatClock,
  formatDay,
  formatDateTime,
  timeZoneLabel,
} from "./format.mjs";
import { t, getLang, setLang, bindLangSwitches, onLangChange } from "./i18n.mjs";
import { recipeAtSlot, slotAt } from "./schedule.mjs";
import { drawQuantity } from "./quantity.mjs";
import {
  escapeHtml as escape,
  arrowSvg as arrow,
  prefersReducedMotion,
} from "../../shared/dom.mjs";
import {
  filterEntries,
  countMatches,
  lookupPetal,
  toggleFavorite,
  isFavorite,
  isSnapshot,
  favoriteStatus,
  notificationPlan,
  formatOutputNames,
} from "./recipes.mjs";

const $ = (id) => document.getElementById(id);
const list = $("list");
const status = $("status");
const dataURL = new URL("__DATA_URL__", import.meta.url);

let data;
let entries = [];
let renderedSlot;
let currentSlot = 0;
let assembles = 1;
let favorites = [];
let filter = "all";
let query = "";
let tzMode = "local";
let lookupSlug = null;
let notifyEnabled = false;
const labels = new Map();
const maxAssembles = 9999;
let searchTimer = null;
let assemblesTimer = null;
let lastAnnouncedRecipe = null;

function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

function showLoadError() {
  if (!status) return;
  status.hidden = false;
  status.setAttribute("role", "alert");
  const text = $("status-text");
  if (text) text.textContent = t("assembler.failed");
  const retry = $("retry-load");
  if (retry) retry.hidden = false;
}

function storageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

function loadFavorites() {
  try {
    const parsed = JSON.parse(storageGet("assembler.favorites") || "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}
function saveFavorites() {
  storageSet("assembler.favorites", JSON.stringify(favorites));
}
function loadNotified() {
  try {
    const parsed = JSON.parse(storageGet("assembler.notified") || "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}
function saveNotified(list) {
  storageSet("assembler.notified", JSON.stringify(list.slice(-200)));
}

function timeZone() {
  return tzMode === "utc" ? "UTC" : undefined;
}
function fmtTime(ms, seconds = false) {
  return formatClock(new Date(ms), getLang(), {
    timeZone: timeZone(),
    seconds,
  });
}
function fmtDay(ms) {
  return formatDay(new Date(ms), getLang(), { timeZone: timeZone() });
}

// Quantity label layer, drawn by the game's own label pass with the build-time
// slot geometry, so tile PNG + label equals the original single-canvas rendering.
function label(count) {
  if (!labels.has(count)) {
    const { pixelSize, tileSize, padding } = data.rendering;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = pixelSize;
    const ctx = canvas.getContext("2d");
    const scale = pixelSize / (tileSize + 2 * padding);
    ctx.scale(scale, scale);
    drawQuantity(ctx, {
      offsetLeft: padding,
      offsetTop: padding,
      offsetWidth: tileSize,
      [data.slot.count]: count,
    });
    if (labels.size >= 400) labels.delete(labels.keys().next().value);
    labels.set(count, canvas.toDataURL());
  }
  return labels.get(count);
}

function petalHtml(slug, total, interactive = true) {
  const p = data.petals[slug];
  if (!p) return "";
  const size = data.rendering.pixelSize;
  const src = new URL(p.image, dataURL).href;
  const title = escape(`${p.name} ×${total}`);
  const inner = `<img src="${escape(src)}" width="${size}" height="${size}" alt="${title}"><img class="q" src="${label(total)}" width="${size}" height="${size}" alt="">`;
  if (interactive)
    return `<button type="button" class="p" data-slug="${escape(slug)}" title="${title}" aria-label="${title}">${inner}</button>`;
  return `<span class="p" title="${title}">${inner}</span>`;
}

function petals(items, { interactive = true } = {}) {
  return items
    .map(({ slug, count }) => petalHtml(slug, count * assembles, interactive))
    .join("");
}

function starButton(recipeId) {
  const fav = isFavorite(favorites, recipeId);
  const label = t(fav ? "assembler.unfavorite" : "assembler.favorite");
  return `<button type="button" class="star-button" data-fav="${escape(recipeId)}" aria-pressed="${fav}" title="${escape(label)}" aria-label="${escape(label)}">${fav ? "★" : "☆"}</button>`;
}

function renderHero() {
  const entry = entries[0];
  if (!entry) return;
  const now = Date.now();
  const next = entries[1];
  $("hero").innerHTML = `
    <div class="hero-head">
      <h2>${escape(t("assembler.current"))}</h2>
      <span class="hero-remaining" id="hero-remaining" data-index="0">${escape(formatRemaining(entry.end - now, getLang()))}</span>
      <span class="hero-time">${escape(fmtTime(entry.start))}–${escape(fmtTime(entry.end))}</span>
      ${starButton(entry.recipe.id)}
    </div>
    <div class="hero-recipe">${petals(entry.recipe.inputs)}${arrow()}${petals(entry.recipe.outputs)}</div>
    ${
      next
        ? `<p class="hero-next">${escape(t("assembler.next"))}: ${escape(fmtTime(next.start))} · ${escape(formatUntil(next.start - now, getLang()))}</p>`
        : ""
    }`;
}

function renderList() {
  const filtered = filterEntries(entries, {
    query,
    filter,
    favorites,
    data,
  });
  if (!filtered.length) {
    list.innerHTML = `<p class="empty-state">${escape(t("assembler.noMatches"))}</p>`;
    return;
  }
  let html = "";
  let lastDay;
  for (const entry of filtered) {
    const index = entry.index;
    const day = fmtDay(entry.start);
    if (day !== lastDay) html += `<h2>${escape(day)}</h2>`;
    lastDay = day;
    const fav = isFavorite(favorites, entry.recipe.id);
    const classes = [
      "row",
      index === 0 ? "now" : "",
      fav ? "favorite" : "",
    ]
      .filter(Boolean)
      .join(" ");
    html += `<section class="${classes}" data-index="${index}" data-recipe="${escape(entry.recipe.id)}">
      ${starButton(entry.recipe.id)}
      <div class="row-main">
        <p class="row-time">${escape(fmtTime(entry.start))}–${escape(fmtTime(entry.end))} <b data-remaining data-index="${index}"></b></p>
        <div class="row-petals">${petals(entry.recipe.inputs)}${arrow()}${petals(entry.recipe.outputs)}</div>
      </div>
    </section>`;
  }
  list.innerHTML = html;
  updateCountdowns();
}

function renderSearchSummary() {
  const el = $("search-summary");
  if (!query) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  const counts = countMatches(entries, data, query);
  el.hidden = false;
  el.textContent = `${t("assembler.matchesCurrent", { count: counts.current })} · ${t("assembler.matchesUpcoming", { count: counts.upcoming })}`;
}

function renderLookup() {
  const panel = $("lookup");
  if (!lookupSlug || !data || !data.petals[lookupSlug]) {
    panel.hidden = true;
    panel.innerHTML = "";
    return;
  }
  const petal = data.petals[lookupSlug];
  const { produces, consumes } = lookupPetal(data.recipes, lookupSlug);
  const currentRecipeIndex = data.recipes.indexOf(entries[0].recipe);
  const rowFor = (recipeIndex) => {
    const offset =
      ((recipeIndex - currentRecipeIndex) % data.recipes.length +
        data.recipes.length) %
      data.recipes.length;
    const entry = entries[offset];
    return `<button type="button" class="lookup-row" data-jump="${offset}">
      <time>${escape(fmtTime(entry.start))}</time>
      <span class="lookup-petals">${petals(entry.recipe.inputs, { interactive: false })}${arrow()}${petals(entry.recipe.outputs, { interactive: false })}</span>
    </button>`;
  };
  const section = (title, indices) =>
    `<div class="lookup-section"><h4>${escape(title)} (${indices.length})</h4>${
      indices.length
        ? indices.map(rowFor).join("")
        : `<p class="zh-muted">${escape(t("assembler.noRecipes"))}</p>`
    }</div>`;
  panel.hidden = false;
  panel.innerHTML = `
    <div class="lookup-head">
      ${petalHtml(lookupSlug, 1 * assembles, false)}
      <h3>${escape(t("assembler.lookup"))}: ${escape(petal.name)}</h3>
      <button type="button" class="zh-button close-lookup" data-close-lookup>× ${escape(t("common.close"))}</button>
    </div>
    ${section(t("assembler.producedBy"), produces)}
    ${section(t("assembler.consumedBy"), consumes)}`;
}

function renderBanner() {
  const banner = $("favorite-banner");
  const status = favoriteStatus(entries, favorites, Date.now());
  if (status.current) {
    banner.hidden = false;
    setText(banner, `${t("assembler.favoriteCurrent")} · ${formatOutputNames(status.current.recipe, data)}`);
    return;
  }
  if (status.soon.length) {
    const soon = status.soon[0];
    banner.hidden = false;
    setText(banner, `${t("assembler.favoriteSoon")} · ${formatOutputNames(soon.entry.recipe, data)} · ${formatUntil(soon.remaining, getLang())}`);
    return;
  }
  banner.hidden = true;
  setText(banner, "");
}

function renderSnapshot() {
  const badge = $("snapshot-badge");
  const warning = $("snapshot-warning");
  if (!isSnapshot(data)) {
    badge.hidden = true;
    warning.hidden = true;
    return;
  }
  const source = data.source || {};
  const captured = formatDateTime(source.snapshotCapturedAt, getLang());
  badge.hidden = false;
  badge.textContent = t("assembler.snapshotBadge");
  warning.hidden = false;
  warning.textContent = `${t("assembler.snapshotBadge")} — ${t("assembler.snapshotDetail", { time: captured })}${source.snapshotSource ? ` · ${source.snapshotSource}` : ""}`;
}

function renderFooter() {
  const s = data.source || {};
  const lines = [];
  lines.push(
    `<div>${escape(t("assembler.source"))}: <a href="${escape(s.homepage || "")}" target="_blank" rel="noopener noreferrer">${escape(s.homepage || "")}</a></div>`,
  );
  lines.push(
    `<div>${escape(t("assembler.script"))}: <code>${escape(s.script || "")}</code></div>`,
  );
  lines.push(
    `<div>${escape(t("assembler.fetchedAt"))}: ${escape(formatDateTime(s.fetchedAt, getLang()))} · ${escape(t("assembler.sha"))}: <code>${escape((s.sha256 || "").slice(0, 12))}</code></div>`,
  );
  if (isSnapshot(data)) {
    lines.push(
      `<div>${escape(t("assembler.snapshotSource"))}: ${escape(s.snapshotSource || "")} · ${escape(formatDateTime(s.snapshotCapturedAt, getLang()))}</div>`,
    );
  }
  lines.push(`<div>${escape(t("assembler.footerNote"))}</div>`);
  $("source-footer").innerHTML = lines.join("");
}

function updateCountdowns() {
  const now = Date.now();
  const lang = getLang();
  if (document.hidden) return;
  const heroRemaining = $("hero-remaining");
  if (heroRemaining && entries[0]) {
    setText(heroRemaining, formatRemaining(entries[0].end - now, lang));
  }
  for (const node of document.querySelectorAll("[data-remaining]")) {
    const index = Number(node.dataset.index);
    const entry = entries[index];
    if (!entry) continue;
    setText(
      node,
      index === 0
        ? formatRemaining(entry.end - now, lang)
        : formatUntil(entry.start - now, lang),
    );
  }
}

function fireNotifications(now) {
  if (!notifyEnabled || !("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  const plan = notificationPlan(entries, favorites, now);
  if (!plan.length) return;
  const notified = loadNotified();
  let changed = false;
  for (const item of plan) {
    if (notified.includes(item.key)) continue;
    notified.push(item.key);
    changed = true;
    const name = formatOutputNames(item.entry.recipe, data);
    try {
      if (item.type === "start") {
        new Notification(t("assembler.notifyStartTitle", { name }), {
          body: t("assembler.notifyStartBody", { output: name }),
          tag: `assembler-${item.key}`,
        });
      } else {
        new Notification(t("assembler.notifySoonTitle", { name }), {
          body: t("assembler.notifySoonBody", {
            output: name,
            time: formatUntil(item.remaining, getLang()),
          }),
          tag: `assembler-${item.key}`,
        });
      }
    } catch {}
  }
  if (changed) saveNotified(notified);
}

function renderAll(slot) {
  currentSlot = slot;
  renderedSlot = slot;
  entries = data.recipes.map((_, i) => ({
    ...recipeAtSlot(slot + i, data.recipes, data.intervalMs),
    index: i,
  }));
  renderHero();
  renderList();
  renderSearchSummary();
  renderLookup();
  renderBanner();
  const currentId = entries[0]?.recipe?.id;
  if (currentId && currentId !== lastAnnouncedRecipe) {
    lastAnnouncedRecipe = currentId;
    const announcer = $("recipe-announcer");
    if (announcer)
      announcer.textContent = `${t("assembler.current")}: ${formatOutputNames(entries[0].recipe, data)}`;
  }
}

function update() {
  const now = Date.now();
  const slot = slotAt(now, data.intervalMs);
  if (slot !== renderedSlot) renderAll(slot);
  updateCountdowns();
  renderBanner();
  fireNotifications(now);
}

function setAssembles(value, rewrite = true) {
  const n = Math.min(maxAssembles, Math.max(1, Math.round(value) || 1));
  if (rewrite) {
    const input = $("assembles");
    if (input) input.value = n;
  }
  if (n === assembles) return;
  assembles = n;
  storageSet("assembles", n);
  renderAll(currentSlot);
}

function renderNotifyButton() {
  const button = $("notify-button");
  if (!button) return;
  const supported = "Notification" in window;
  const permission = supported ? Notification.permission : "unsupported";
  let text;
  if (!supported) {
    text = t("assembler.notificationsUnsupported");
    button.disabled = true;
  } else if (permission === "denied") {
    text = t("assembler.notificationsBlocked");
    button.disabled = false;
  } else if (permission === "granted" && notifyEnabled) {
    text = t("assembler.notificationsOn");
    button.disabled = false;
  } else {
    text = t("assembler.enableNotifications");
    button.disabled = false;
  }
  button.textContent = text;
  button.classList.toggle("primary", permission === "granted" && notifyEnabled);
  button.setAttribute("aria-pressed", String(permission === "granted" && notifyEnabled));
}

async function onNotifyClick() {
  if (!("Notification" in window)) return;
  if (Notification.permission === "denied") {
    renderNotifyButton();
    return;
  }
  if (Notification.permission === "granted") {
    notifyEnabled = !notifyEnabled;
    storageSet("assembler.notify", notifyEnabled ? "1" : "0");
    renderNotifyButton();
    return;
  }
  try {
    const result = await Notification.requestPermission();
    if (result === "granted") {
      notifyEnabled = true;
      storageSet("assembler.notify", "1");
    }
  } catch {}
  renderNotifyButton();
}

function updateFilterButtons() {
  for (const button of document.querySelectorAll("[data-filter]")) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
  }
}

function jumpTo(offset) {
  filter = "all";
  query = "";
  $("search").value = "";
  updateFilterButtons();
  renderAll(currentSlot);
  const row = list.querySelector(`.row[data-index="${offset}"]`);
  if (!row) return;
  row.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  row.classList.add("flash");
  setTimeout(() => row.classList.remove("flash"), 1400);
}

function syncFavoriteButtons(recipeId) {
  const fav = favorites.includes(recipeId);
  const text = fav ? "★" : "☆";
  const label = t(fav ? "assembler.unfavorite" : "assembler.favorite");
  for (const button of document.querySelectorAll("[data-fav]")) {
    if (button.dataset.fav !== recipeId) continue;
    button.textContent = text;
    button.setAttribute("aria-pressed", String(fav));
    button.title = label;
    button.setAttribute("aria-label", label);
  }
  for (const row of list.querySelectorAll(`[data-recipe="${recipeId}"]`)) {
    row.classList.toggle("favorite", fav);
  }
}

function bindEvents() {
  document.addEventListener("click", (event) => {
    const fav = event.target.closest("[data-fav]");
    if (fav) {
      const recipeId = fav.dataset.fav;
      favorites = toggleFavorite(favorites, recipeId);
      saveFavorites();
      if (filter === "favorites") {
        renderHero();
        renderList();
        renderLookup();
        const next = [...document.querySelectorAll("[data-fav]")].find(
          (button) => button.dataset.fav === recipeId,
        );
        (next || document.querySelector('[data-filter="favorites"]'))?.focus();
      } else {
        syncFavoriteButtons(recipeId);
      }
      renderBanner();
      return;
    }
    const petal = event.target.closest("[data-slug]");
    if (petal) {
      lookupSlug = petal.dataset.slug;
      renderLookup();
      $("lookup").scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
      return;
    }
    if (event.target.closest("[data-close-lookup]")) {
      lookupSlug = null;
      renderLookup();
      return;
    }
    const jump = event.target.closest("[data-jump]");
    if (jump) {
      jumpTo(Number(jump.dataset.jump));
      return;
    }
    const filterButton = event.target.closest("[data-filter]");
    if (filterButton) {
      filter = filterButton.dataset.filter;
      updateFilterButtons();
      renderList();
    }
  });

  $("search").addEventListener("input", () => {
    query = $("search").value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = null;
      renderList();
      renderSearchSummary();
    }, 120);
  });

  $("timezone").addEventListener("change", () => {
    tzMode = $("timezone").value === "utc" ? "utc" : "local";
    storageSet("assembler.tz", tzMode);
    renderAll(currentSlot);
  });

  $("notify-button").addEventListener("click", onNotifyClick);

  $("counter").addEventListener("click", (event) => {
    const step = event.target.closest("button")?.dataset.step;
    if (step) setAssembles(assembles + Number(step));
  });
  $("assembles").addEventListener("input", () => {
    const input = $("assembles");
    if (!input.validity.valid || !input.value) return;
    clearTimeout(assemblesTimer);
    assemblesTimer = setTimeout(() => {
      assemblesTimer = null;
      setAssembles(input.valueAsNumber, false);
    }, 250);
  });
  $("assembles").addEventListener("change", () => {
    clearTimeout(assemblesTimer);
    setAssembles($("assembles").valueAsNumber);
  });

  onLangChange(() => {
    document.title = t("assembler.title");
    renderNotifyButton();
    renderSnapshot();
    renderHero();
    renderList();
    renderSearchSummary();
    renderLookup();
    renderBanner();
    renderFooter();
  });
}

async function init() {
  $("retry-load")?.addEventListener("click", () => location.reload());
  const response = await fetch(dataURL);
  if (!response.ok) throw new Error(`Data HTTP ${response.status}`);
  data = await response.json();
  if (data.schemaVersion !== 3 || !data.recipes.length || !data.intervalMs)
    throw new Error("Invalid recipe data");
  // Labels are canvas text: wait for the icon font so they never use a fallback.
  await document.fonts.load(`28px "${data.rendering.font}"`).catch(console.error);
  try {
    assembles = Number(localStorage.getItem("assembles")) || 1;
  } catch {}
  assembles = Math.min(maxAssembles, Math.max(1, Math.round(assembles) || 1));
  favorites = loadFavorites();
  tzMode = storageGet("assembler.tz") === "utc" ? "utc" : "local";
  $("timezone").value = tzMode;
  notifyEnabled = storageGet("assembler.notify") === "1";
  bindLangSwitches();
  document.title = t("assembler.title");
  bindEvents();
  renderNotifyButton();
  renderFooter();
  renderSnapshot();
  $("timezone-label").textContent = `· ${timeZoneLabel()}`;
  $("assembles").value = assembles;
  renderAll(slotAt(Date.now(), data.intervalMs));
  if (status) status.hidden = true;
  setInterval(update, 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) update();
  });
  update();
}

init().catch((error) => {
  showLoadError();
  console.error(error);
});
