const BASE_KEY = "zorr.apiBase";
const TOKEN_KEY = "zorr.apiToken";

export function resolveApiRoot(raw) {
  let value = String(raw || "").trim();
  if (!value) return "";
  if (!/^https?:\/\//i.test(value)) value = "https://" + value;
  value = value.replace(/\/+$/, "");
  if (/\/spawn\/api$/i.test(value) || /\/api$/i.test(value)) return value;
  return value + "/spawn/api";
}

export function getStoredApiBase() {
  try {
    return resolveApiRoot(localStorage.getItem(BASE_KEY) || "");
  } catch {
    return "";
  }
}

export function getStoredApiToken() {
  try {
    return String(localStorage.getItem(TOKEN_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function saveApiConfig(base, token) {
  try {
    const root = resolveApiRoot(base);
    if (root) localStorage.setItem(BASE_KEY, root);
    else localStorage.removeItem(BASE_KEY);
    const value = String(token || "").trim();
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {}
}

export function applyApiConfigFromQuery() {
  try {
    const url = new URL(location.href);
    let changed = false;
    if (url.searchParams.has("api")) {
      const root = resolveApiRoot(url.searchParams.get("api"));
      if (root) localStorage.setItem(BASE_KEY, root);
      else localStorage.removeItem(BASE_KEY);
      url.searchParams.delete("api");
      changed = true;
    }
    if (url.searchParams.has("token")) {
      const token = String(url.searchParams.get("token") || "").trim();
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
      url.searchParams.delete("token");
      changed = true;
    }
    if (changed) history.replaceState(null, "", url.pathname + url.search + url.hash);
  } catch {}
}

export function apiRoot(defaultRelative = "./spawn/api") {
  const stored = getStoredApiBase();
  if (stored) return stored;
  try {
    return new URL(defaultRelative, location.href).href.replace(/\/+$/, "");
  } catch {
    return defaultRelative;
  }
}

export function apiFetch(path, init = {}, defaultRelative = "./spawn/api") {
  const headers = new Headers(init.headers || {});
  const token = getStoredApiToken();
  if (token && !headers.has("Authorization")) headers.set("Authorization", "Bearer " + token);
  const options = { ...init, headers };
  if (options.cache === undefined) options.cache = "no-store";
  return fetch(apiRoot(defaultRelative) + path, options);
}

export function apiEventSource(path, defaultRelative = "./spawn/api") {
  const url = new URL(apiRoot(defaultRelative) + path, location.href);
  const token = getStoredApiToken();
  if (token) url.searchParams.set("token", token);
  return new EventSource(url.href);
}
