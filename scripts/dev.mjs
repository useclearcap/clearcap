import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const COLORS = {
  reset: "\x1b[0m",
  server: "\x1b[38;5;166m", // Terracotta
  web: "\x1b[38;5;29m", // Forest
  dim: "\x1b[2m",
};

const children = [];
let shuttingDown = false;

function pipeWithPrefix(stream, label, color, target) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.length === 0) continue;
      target.write(`${color}[${label}]${COLORS.reset} ${line}\n`);
    }
  });
  stream.on("end", () => {
    if (buffer.length > 0) {
      target.write(`${color}[${label}]${COLORS.reset} ${buffer}\n`);
      buffer = "";
    }
  });
}

function killChildTree(child) {
  if (!child || child.killed || child.exitCode !== null) {
    return;
  }
  if (process.platform === "win32" && child.pid) {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      return;
    } catch {
      // Fallback below
    }
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // Ignore already exited
  }
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  process.stdout.write(
    `\n${COLORS.dim}[clearcap] Shutting down server and web dev processes...${COLORS.reset}\n`,
  );
  for (const child of children) {
    killChildTree(child);
  }
  setTimeout(() => process.exit(exitCode), 300);
}

function startWorkspace(label, workspace, color) {
  const child = spawn("npm", ["--workspace", workspace, "run", "dev"], {
    cwd: REPO_ROOT,
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      FORCE_COLOR: "1",
    },
  });

  children.push(child);
  pipeWithPrefix(child.stdout, label, color, process.stdout);
  pipeWithPrefix(child.stderr, label, color, process.stderr);

  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    process.stderr.write(
      `${color}[${label}]${COLORS.reset} exited unexpectedly (${signal ?? `code ${code}`}). Stopping other services.\n`,
    );
    shutdown(typeof code === "number" && code !== 0 ? code : 1);
  });

  child.on("error", (err) => {
    if (shuttingDown) return;
    process.stderr.write(
      `${color}[${label}]${COLORS.reset} failed to start: ${err.message}\n`,
    );
    shutdown(1);
  });
}

process.stdout.write(
  `${COLORS.server}[clearcap]${COLORS.reset} Starting Clearcap workspace\n` +
    `${COLORS.dim}  • API Server: http://localhost:${process.env.PORT ?? 4000}\n` +
    `  • Web App:    http://localhost:5173\n` +
    `  • Press Ctrl+C to stop both services.${COLORS.reset}\n\n`,
);

startWorkspace("server", "@clearcap/server", COLORS.server);
startWorkspace("web", "@clearcap/web", COLORS.web);

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
