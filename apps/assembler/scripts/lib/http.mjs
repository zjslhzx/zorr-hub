// Minimal HTTPS/HTTP downloader built on node:https. Node's global fetch
// (undici) can time out on some Windows networks where node:https succeeds.
import http from "node:http";
import https from "node:https";

function requestOnce(url, redirectsLeft) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "http:" ? http : https;
    const request = client.get(
      url,
      {
        headers: {
          "User-Agent": "zorr-hub-build/1.0",
          "Cache-Control": "no-cache",
          Accept: "*/*",
        },
        timeout: 45_000,
      },
      (response) => {
        const status = response.statusCode || 0;
        if (status >= 300 && status < 400 && response.headers.location && redirectsLeft > 0) {
          response.resume();
          const next = new URL(response.headers.location, url);
          requestOnce(next, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          response.resume();
          reject(new Error(`HTTP ${status}: ${url.href}`));
          return;
        }
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            body: Buffer.concat(chunks),
            type: response.headers["content-type"] || "",
            url: url.href,
          }),
        );
        response.on("error", reject);
      },
    );
    request.on("timeout", () => request.destroy(new Error(`Timeout: ${url.href}`)));
    request.on("error", reject);
  });
}

export async function download(url, { redirects = 5, retries = 3 } = {}) {
  const target = url instanceof URL ? url : new URL(url);
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const result = await requestOnce(target, redirects);
      return {
        ...result,
        text: () => result.body.toString("utf8"),
      };
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}
