// Shared time and number formatting helpers for zh/en UIs.

function pad(value) {
  return String(value).padStart(2, "0");
}

// "in 54m" / "in 1h 54m" / "in 1d 3h 54m" (en) and Chinese equivalents.
export function formatUntil(ms, lang = "en") {
  const minutes = Math.max(0, Math.ceil(ms / 60_000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (lang === "zh") {
    if (d) return `${d} 天 ${h} 小时 ${m} 分钟后`;
    if (h) return `${h} 小时 ${m} 分钟后`;
    return `${m} 分钟后`;
  }
  return `in ${d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m`}`;
}

// "53:21 left" (en) / "剩余 53:21" (zh).
export function formatRemaining(ms, lang = "en") {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = pad(Math.floor((seconds % 3600) / 60));
  const s = pad(seconds % 60);
  const clock = `${h ? `${h}:` : ""}${m}:${s}`;
  return lang === "zh" ? `剩余 ${clock}` : `${clock} left`;
}

export function formatRelative(iso, lang = "en", now = Date.now()) {
  const then = Date.parse(iso || "");
  if (!Number.isFinite(then)) return "";
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 10) return lang === "zh" ? "刚刚" : "just now";
  if (seconds < 60) return lang === "zh" ? `${seconds} 秒前` : `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (lang === "zh") {
    if (days) return `${days} 天 ${hours % 24} 小时前`;
    if (hours) return `${hours} 小时 ${minutes % 60} 分钟前`;
    return `${minutes} 分钟前`;
  }
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours % 24) parts.push(`${hours % 24}h`);
  if (minutes % 60) parts.push(`${minutes % 60}m`);
  if (!parts.length) parts.push(`${minutes}m`);
  return `${parts.join("")} ago`;
}

export function formatClock(date, lang = "en", { timeZone, seconds = true } = {}) {
  const value = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(value.getTime())) return "";
  const options = {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(seconds ? { second: "2-digit" } : {}),
    ...(timeZone ? { timeZone } : {}),
  };
  return new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-GB", options).format(value);
}

export function formatDateTime(date, lang = "en", { timeZone } = {}) {
  const value = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(value.getTime())) return "";
  const options = {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    ...(timeZone ? { timeZone } : {}),
  };
  return new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", options).format(value);
}

export function formatDay(date, lang = "en", { timeZone } = {}) {
  const value = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(value.getTime())) return "";
  const options = {
    weekday: lang === "zh" ? "short" : "short",
    month: "short",
    day: "numeric",
    ...(timeZone ? { timeZone } : {}),
  };
  return new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", options).format(value);
}

export function timeZoneLabel() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function formatNumber(value, lang = "en") {
  return new Intl.NumberFormat(lang === "zh" ? "zh-CN" : "en-US").format(Number(value) || 0);
}

export function formatPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  return `${new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(number)}%`;
}
