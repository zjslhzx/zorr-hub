// Start the local demo API and the static preview server together.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const candidates = [
  process.env.PYTHON,
  path.join(root, ".venv", "Scripts", "python.exe"),
  path.join(root, ".venv", "bin", "python"),
].filter(Boolean);
const python = candidates.find((candidate) => existsSync(candidate)) || "python";
const port = String(process.env.PORT || 4173);

const backendPort = process.env.BOT_PORT || "8090";
const backend = spawn(
  python,
  ["bot/main.py", "--local", "--demo"],
  {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, BOT_HOST: "127.0.0.1", BOT_PORT: backendPort },
  },
);
const preview = spawn(
  process.execPath,
  [path.join(root, "scripts/serve.mjs")],
  {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, PORT: port, BOT_API_URL: `http://127.0.0.1:${backendPort}` },
  },
);

const stop = () => {
  backend.kill();
  preview.kill();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
backend.on("exit", (code) => {
  if (code && code !== 0) {
    console.error(`Demo backend exited with code ${code}`);
    stop();
    process.exit(code);
  }
});
preview.on("exit", (code) => {
  stop();
  process.exit(code || 0);
});
