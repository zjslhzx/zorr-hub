import { t, getLang, bindLangSwitches, onLangChange } from "../../../shared/i18n.mjs";
import {
  formatRemaining,
  formatUntil,
  formatRelative,
  formatClock,
  formatNumber,
} from "../../../shared/format.mjs";
import { recipeAtSlot, slotAt } from "../../assembler/src/schedule.mjs";
import { escapeHtml as escape, arrowSvg } from "../../../shared/dom.mjs";
import { applyApiConfigFromQuery, apiFetch } from "../../../shared/api-config.mjs";

const $ = (id) => document.getElementById(id);
const arrow = arrowSvg("arrow");

let assembler = null; // {data, dataURL, entries, slot}
let assemblerError = false;
let assemblerPromise = null;
let lastBoundaryRefresh = 0;
let spawnStatus = null;
let spawnAvailable = false;
let spawnError = false;
let spawnPromise = null;

function favorites() {
  try {
    const parsed = JSON.parse(localStorage.getItem("assembler.favorites") || "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function petalHtml(slug, count, data, dataURL) {
  const petal = data.petals[slug];
  if (!petal) return "";
  const src = new URL(petal.image, dataURL).href;
  return `<span class="hub-petal" title="${escape(`${petal.name} ×${count}`)}"><img src="${escape(src)}" alt="${escape(petal.name)}"><span class="hub-petal-count">${count}</span></span>`;
}

function renderAssembler() {
  const body = $("assembler-body");
  const badge = $("assembler-badge");
  if (!assembler) {
    const message = assemblerError
      ? `${escape(t("hub.assemblerUnavailable"))} <button type="button" class="zh-button" data-retry="assembler">${escape(t("common.retry"))}</button>`
      : `<p class="zh-muted">${escape(t("hub.noRecipe"))}</p>`;
    body.innerHTML = assemblerError ? `<p class="zh-muted">${message}</p>` : message;
    badge.hidden = true;
    return;
  }
  const { data, dataURL, entries, slot } = assembler;
  const now = Date.now();
  const current = recipeAtSlot(slot, data.recipes, data.intervalMs);
  const next = entries[1];
  const isSnapshot = data.source?.mode === "snapshot";
  badge.hidden = false;
  badge.className = `zh-badge ${isSnapshot ? "warn" : "live"}`;
  badge.textContent = t(isSnapshot ? "assembler.snapshotBadge" : "assembler.liveBadge");
  const fav = favorites().includes(String(current.recipe.id));
  const inputs = current.recipe.inputs
    .map((item) => petalHtml(item.slug, item.count, data, dataURL))
    .join("");
  const outputs = current.recipe.outputs
    .map((item) => petalHtml(item.slug, item.count, data, dataURL))
    .join("");
  body.innerHTML = `
    <p class="hub-recipe-label">${escape(t("hub.currentRecipe"))}${fav ? ` · ★ ${escape(t("hub.favorite"))}` : ""}</p>
    <p class="hub-countdown" id="hub-countdown" data-end="${current.end}">${escape(formatRemaining(current.end - now, getLang()))}</p>
    <div class="hub-recipe">${inputs}${arrow}${outputs}</div>
    <p class="hub-next">${escape(t("assembler.next"))}: ${escape(formatClock(new Date(next.start), getLang(), { seconds: false }))} · ${escape(formatUntil(next.start - now, getLang()))}</p>
    <p class="hub-next">${escape(t("assembler.source"))}: ${escape(data.source?.homepage || "")} · ${escape(t("assembler.fetchedAt"))} ${escape(formatRelative(data.source?.fetchedAt, getLang(), now))}</p>`;
}

function renderSpawn() {
  const body = $("spawn-body");
  const badge = $("spawn-badge");
  if (!spawnAvailable) {
    badge.hidden = true;
    body.innerHTML = spawnError
      ? `<p class="zh-muted">${escape(t("hub.spawnUnavailable"))} <a class="zh-button" href="./spawn/#api-config">${escape(t("hub.configureApi"))}</a> <button type="button" class="zh-button" data-retry="spawn">${escape(t("common.retry"))}</button></p>`
      : `<p class="zh-muted">${escape(t("common.loading"))}</p>`;
    return;
  }
  const status = spawnStatus;
  const lang = getLang();
  badge.hidden = false;
  if (status.demo) {
    badge.className = "zh-badge warn";
    badge.textContent = t("hub.demoFeed");
  } else if (status.connected) {
    badge.className = "zh-badge live";
    badge.textContent = t("hub.connected");
  } else {
    badge.className = "zh-badge warn";
    badge.textContent = t("hub.disconnected");
  }
  const backfill = status.backfillComplete ? t("hub.backfillDone") : t("hub.backfillRunning");
  const lines = [
    status.lastSpawnAt ? `${t("hub.lastSpawn")}: ${formatRelative(status.lastSpawnAt, lang)}` : null,
    status.lastDeathAt ? `${t("hub.lastDeath")}: ${formatRelative(status.lastDeathAt, lang)}` : null,
    `${t("hub.backfill")}: ${backfill}`,
    status.unknownMobs ? `${t("spawn.ops.unknownMobs")}: ${formatNumber(status.unknownMobs, lang)}` : null,
    status.deadLetters ? `${t("spawn.ops.deadLetters")}: ${formatNumber(status.deadLetters, lang)}` : null,
  ].filter(Boolean);
  body.innerHTML = `
    <dl class="hub-stats">
      <div class="hub-stat"><dt>${escape(t("hub.totalSpawns"))}</dt><dd>${formatNumber(status.totalSpawns || 0, lang)}</dd></div>
      <div class="hub-stat"><dt>${escape(t("spawn.stats.totalDeaths"))}</dt><dd>${formatNumber(status.totalDeaths || 0, lang)}</dd></div>
      <div class="hub-stat"><dt>${escape(t("hub.alive"))}</dt><dd>${formatNumber(status.alive || 0, lang)}</dd></div>
    </dl>
    <ul class="hub-lines">${lines.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>`;
}

function tick() {
  if (document.hidden) return;
  const node = $("hub-countdown");
  if (!node) return;
  const remaining = Number(node.dataset.end) - Date.now();
  if (remaining <= 0) {
    const now = Date.now();
    if (now - lastBoundaryRefresh > 3000) {
      lastBoundaryRefresh = now;
      refreshAssembler();
    }
    return;
  }
  const text = formatRemaining(remaining, getLang());
  if (node.textContent !== text) node.textContent = text;
}

function refreshAssembler() {
  if (assemblerPromise) return assemblerPromise;
  assemblerPromise = (async () => {
    try {
      const manifestResponse = await fetch("./assembler/manifest.json", { cache: "no-cache" });
      if (!manifestResponse.ok) throw new Error(`manifest HTTP ${manifestResponse.status}`);
      const manifest = await manifestResponse.json();
      const dataURL = new URL(manifest.data, new URL("./assembler/", location.href));
      const dataResponse = await fetch(dataURL);
      if (!dataResponse.ok) throw new Error(`data HTTP ${dataResponse.status}`);
      const data = await dataResponse.json();
      const now = Date.now();
      const slot = slotAt(now, data.intervalMs);
      const entries = data.recipes.map((_, i) => ({
        ...recipeAtSlot(slot + i, data.recipes, data.intervalMs),
        index: i,
      }));
      assembler = { data, dataURL, entries, slot };
      assemblerError = false;
    } catch (error) {
      console.error(error);
      if (!assembler) assemblerError = true;
    }
    renderAssembler();
  })().finally(() => {
    assemblerPromise = null;
  });
  return assemblerPromise;
}

function refreshSpawn() {
  if (spawnPromise) return spawnPromise;
  spawnPromise = (async () => {
    try {
      const response = await apiFetch("/status", {}, "./spawn/api");
      if (!response.ok) throw new Error(`status HTTP ${response.status}`);
      spawnStatus = await response.json();
      spawnAvailable = true;
      spawnError = false;
    } catch (error) {
      console.error(error);
      if (!spawnStatus) {
        spawnAvailable = false;
        spawnError = true;
      }
    }
    renderSpawn();
  })().finally(() => {
    spawnPromise = null;
  });
  return spawnPromise;
}

async function init() {
  applyApiConfigFromQuery();
  bindLangSwitches();
  document.title = t("hub.title");
  onLangChange(() => {
    document.title = t("hub.title");
    renderAssembler();
    renderSpawn();
  });
  document.addEventListener("click", (event) => {
    const retry = event.target.closest("[data-retry]");
    if (!retry) return;
    if (retry.dataset.retry === "assembler") refreshAssembler();
    else refreshSpawn();
  });
  await Promise.all([refreshAssembler(), refreshSpawn()]);
  setInterval(tick, 1000);
  setInterval(() => {
    if (!document.hidden) refreshAssembler();
  }, 60_000);
  setInterval(() => {
    if (!document.hidden) refreshSpawn();
  }, 10_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refreshSpawn();
      tick();
    }
  });
}

init();
