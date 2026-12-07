// @ts-check
// The agent side of the console: find the running server and talk to it.
import { request } from "node:http";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { infoFile } from "./paths.js";

const BIN = fileURLToPath(new URL("../../../bin/inkless.js", import.meta.url));

/** One JSON call. Resolves { status, body }; a long poll can pass a long timeout. */
export function call(port, method, path, body, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: "127.0.0.1", port, method, path, timeout: timeoutMs, headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {} }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null });
      });
    });
    req.on("timeout", () => req.destroy(new Error("the console server did not answer")));
    req.on("error", reject);
    req.end(payload);
  });
}

/** The running server as { port, state }, or null. */
export async function findServer() {
  const info = await readFile(infoFile(), "utf8").then(JSON.parse, () => null);
  if (!info?.port) return null;
  const state = await call(info.port, "GET", "/api/state", undefined, 2000).then((r) => r.body, () => null);
  return state ? { ...info, state } : null;
}

export async function requireServer() {
  const server = await findServer();
  if (!server) throw new Error("no console is running; start one with: inkless console show <design.json>");
  return server;
}

/** Ask the server for something and fail with its message if it refuses. */
export async function ask(port, method, path, body) {
  const { status, body: answer } = await call(port, method, path, body);
  if (status >= 400) throw new Error(answer?.error ?? `console server answered ${status}`);
  return answer;
}

/** Start a console in the background and wait until it answers. */
export async function startBackground({ noOpen, port, printer, address, name }) {
  const args = [BIN, "console"];
  if (noOpen) args.push("--no-open");
  for (const [flag, value] of [["--port", port], ["--printer", printer], ["--address", address], ["--name", name]]) if (value) args.push(flag, String(value));
  spawn(process.execPath, args, { detached: true, stdio: "ignore" }).unref();
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const server = await findServer();
    if (server) return server;
  }
  throw new Error("the console server did not start");
}

/** Push a design to the console, starting one in the background if none runs. */
export async function showDesign(design, { noOpen, port, address, name, agentName, log = console.log } = {}) {
  let server = await findServer();
  const started = !server;
  server ??= await startBackground({ noOpen, port, printer: design.printer, address, name });
  await ask(server.port, "PUT", "/api/design", { design, from: "agent", agentName });
  log(`${started ? "console started" : "console updated"}: http://127.0.0.1:${server.port}`);
}

/** Open a page in the default browser; failures are not worth stopping for. */
export function openBrowser(url) {
  const [cmd, ...args] = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
  spawn(cmd, args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
}
