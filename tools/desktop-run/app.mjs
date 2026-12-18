// Starts a packaged Amble and reaches both halves of it: the window over Chromium's debugging port,
// and the main process over Node's inspector. Playwright's own Electron launcher cannot be used:
// it passes --inspect on the command line, which the packaged app reads as a command.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export async function launchApp({ executable, env, log, require, debugPort, patience = 180_000 }) {
  const { chromium } = require("playwright");
  const { WebSocket } = require("ws");
  const child = spawn(executable, [], {
    env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let inspector = null;
  let printed = "";
  const keep = (data) => {
    appendFileSync(log, data);
    printed = (printed + data).slice(-20_000);
    inspector ??= /Debugger listening on (ws:\/\/\S+)/u.exec(printed)?.[1] ?? null;
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);

  // A process the system killed has a signal and no exit code.
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  const stop = () => {
    if (ended()) return;
    // Only the process started here, and what it started.
    if (process.platform === "win32") {
      spawnSync("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"]);
    } else {
      process.kill(-child.pid, "SIGKILL");
    }
  };

  const end = Date.now() + patience;
  async function until(what, attempt) {
    for (;;) {
      if (ended()) throw new Error(`the app exited with ${child.exitCode ?? child.signalCode}`);
      const value = await attempt();
      if (value) return value;
      if (Date.now() > end) {
        stop();
        throw new Error(`timed out waiting for ${what}`);
      }
      await pause(500);
    }
  }

  const browser = await until("the app's debugging port", () =>
    chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`).catch(() => null),
  );
  const windows = () => browser.contexts().flatMap((context) => context.pages());
  await until("the app window", async () =>
    windows().find((page) => page.url().startsWith("paseo://app/")),
  );

  // Asks the running main process to open its inspector. Needs the inspect fuse.
  if (process.platform === "win32") process._debugProcess(child.pid);
  else process.kill(child.pid, "SIGUSR1");
  const address = await until("the main process inspector", async () => inspector);
  const socket = new WebSocket(address);
  await new Promise((done, fail) => {
    socket.once("open", done);
    socket.once("error", fail);
  });
  const waiting = new Map();
  let calls = 0;
  socket.on("message", (data) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });

  return {
    windows,
    /** Runs a function in the main process with Electron's modules and one argument. */
    async evaluate(fn, argument) {
      const id = ++calls;
      const answered = new Promise((done) => waiting.set(id, done));
      socket.send(
        JSON.stringify({
          id,
          method: "Runtime.evaluate",
          params: {
            expression: `(${fn})(require("electron"), ${JSON.stringify(argument ?? null)})`,
            awaitPromise: true,
            returnByValue: true,
            includeCommandLineAPI: true,
          },
        }),
      );
      const { result, error } = await answered;
      const thrown = error ?? result.exceptionDetails;
      if (thrown) throw new Error(`main process: ${JSON.stringify(thrown).slice(0, 500)}`);
      return result.result.value;
    },
    async close() {
      socket.close();
      await browser.close().catch(() => undefined);
      stop();
    },
  };
}
