// @ts-check
// The console server: one shared design, a chat, and a way to print it.
// Agents and the browser console both talk to it over localhost.
import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeDesign } from "../../core/design/schema.js";
import { listFormats } from "../../core/formats/index.js";
import { PRINTER_CATALOG } from "../../core/printers/catalog.js";
import { formatsDir as defaultFormatsDir, saveFormat, savedFormats } from "../formats.js";
import { infoFile, stateDir } from "./paths.js";

export const DEFAULT_PORT = 4380;
const MAX_BODY = 64 * 1024 * 1024;
const MAX_WAIT_S = 3600;
/** Web pages allowed to print through this server (the inkless website). */
const TRUSTED_ORIGINS = new Set(["https://inkless.sh", ...(process.env.INKLESS_TRUSTED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean)]);
const DONE = new Set(["approved", "printing", "printed", "error"]);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".json": "application/json", ".woff2": "font/woff2", ".ico": "image/x-icon", ".webp": "image/webp" };
const MISSING_PAGE = `<!doctype html><meta charset="utf-8"><title>inkless console</title>
<body style="font:16px system-ui;background:#111;color:#eee;padding:3rem">
<h1>The console is not built yet</h1><p>Run <code>npm run build -w @inkless/console</code>, then reload.</p>`;

/** Built console: in the repo, or shipped inside the published package. */
export function consoleDist() {
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, "../../../../console/dist"), join(here, "../../../console-dist")].find((d) => existsSync(join(d, "index.html")));
}

/** What a waiter is told happened. */
export const eventOf = (status) => (status === "editing" ? "changed" : status);

/**
 * @param {{
 *   port?: number, printerId?: string, dir?: string, staticDir?: string | null,
 *   print: (design: any) => Promise<string>,
 *   check: (options: { printer?: string, address?: string }) => Promise<string>,
 *   listPrinters?: () => Promise<{ supported: { id: string, name: string, address: string }[], other: { name: string, address: string }[] }>,
 *   agentName?: string, formatsDir?: string,
 * }} options  print resolves to the message to post; both reject with the printer's error.
 */
export async function startConsoleServer({ port, printerId = "pm290", dir = stateDir(), staticDir = consoleDist(), print, check, listPrinters, agentName = "Agent", formatsDir = defaultFormatsDir() }) {
  const state = {
    rev: 1,
    design: /** @type {any} */ (null),
    messages: /** @type {any[]} */ ([]),
    status: "editing",
    printer: /** @type {any} */ ({ id: printerId, status: "disconnected" }),
    agentName,
  };
  try {
    state.design = JSON.parse(await readFile(join(dir, "design.json"), "utf8"));
    state.messages = JSON.parse(await readFile(join(dir, "messages.json"), "utf8"));
    if (state.design) state.printer.id = state.design.printer;
  } catch {
    // first run, or nothing worth resuming
  }

  const bus = new EventEmitter().setMaxListeners(0);
  let saveTimer = null;
  const save = async () => {
    saveTimer = null;
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "design.json"), JSON.stringify(state.design));
    await writeFile(join(dir, "messages.json"), JSON.stringify(state.messages));
  };
  const commit = () => {
    state.rev++;
    saveTimer ??= setTimeout(() => save().catch(() => {}), 150);
    bus.emit("state");
  };
  const say = (from, text) => state.messages.push({ id: `m${state.messages.length + 1}`, from, text: String(text), at: Date.now() });

  let bridgeBusy = false;
  const doPrint = async () => {
    const design = state.design;
    state.status = "printing";
    state.printer = { id: design.printer, status: "printing" };
    commit();
    try {
      const message = await print(design);
      state.status = "printed";
      state.printer = { id: design.printer, status: "connected" };
      say("system", message);
    } catch (error) {
      state.status = "error";
      state.printer = { id: design.printer, status: "error", message: error.message };
      say("system", `Printing failed: ${error.message}`);
    }
    commit();
  };

  /** Run one API call. Returns [status, body]. */
  const handle = async (method, path, query, body) => {
    if (method === "GET" && path === "/api/state") return [200, state];
    if (method === "PUT" && path === "/api/design") {
      if (body.from !== "human" && body.from !== "agent") throw httpError(400, 'from must be "human" or "agent"');
      let design;
      try {
        design = normalizeDesign(body.design);
      } catch (e) {
        throw httpError(400, e.message);
      }
      if (state.status === "printing") throw httpError(409, "a print is running; wait for it to finish");
      state.design = design;
      state.printer = { ...state.printer, id: design.printer };
      state.status = "editing";
      if (body.from === "agent" && body.agentName) state.agentName = String(body.agentName);
      commit();
      return [200, { rev: state.rev }];
    }
    if (method === "POST" && path === "/api/messages") {
      if (!["agent", "human", "system"].includes(body.from) || !String(body.text ?? "").trim()) throw httpError(400, "a message needs from and text");
      if (body.from === "agent" && body.agentName) state.agentName = String(body.agentName);
      say(body.from, body.text);
      commit();
      return [200, { rev: state.rev }];
    }
    if (method === "POST" && path === "/api/approve") {
      if (!state.design) throw httpError(409, "there is no design to approve");
      if (state.status === "printing") throw httpError(409, "a print is already running");
      state.status = "approved";
      commit();
      const rev = state.rev;
      if (body.print) setImmediate(doPrint);
      return [200, { rev }];
    }
    // The website bridge: print a design right away, outside the shared session.
    if (method === "POST" && path === "/api/print") {
      let design;
      try {
        design = normalizeDesign(body.design);
      } catch (e) {
        throw httpError(400, e.message);
      }
      if (bridgeBusy || state.status === "printing") throw httpError(409, "a print is already running");
      bridgeBusy = true;
      try {
        return [200, { ok: true, message: await print(design) }];
      } catch (error) {
        return [200, { ok: false, message: error.message, remaining: error.remaining }];
      } finally {
        bridgeBusy = false;
      }
    }
    if (method === "POST" && path === "/api/printer/check") {
      const id = body.printer ?? state.printer.id;
      state.printer = { id, status: "connecting" };
      commit();
      try {
        const message = await check({ printer: id, address: body.address });
        state.printer = { id, status: "connected" };
        commit();
        return [200, { ok: true, message }];
      } catch (error) {
        state.printer = { id, status: "error", message: error.message };
        commit();
        return [200, { ok: false, message: error.message }];
      }
    }
    if (method === "GET" && path === "/api/printers") {
      try {
        const paired = listPrinters ? await listPrinters() : { supported: [], other: [] };
        return [200, { ok: true, catalog: PRINTER_CATALOG, paired }];
      } catch (error) {
        return [200, { ok: false, catalog: PRINTER_CATALOG, paired: { supported: [], other: [] }, message: error.message }];
      }
    }
    if (method === "GET" && path === "/api/formats") return [200, { formats: [...listFormats(), ...(await savedFormats(formatsDir))] }];
    if (method === "POST" && path === "/api/formats") {
      let format;
      try {
        format = await saveFormat(body.format, formatsDir);
      } catch (e) {
        throw httpError(400, e.message);
      }
      say("system", `Saved the format "${format.name}" (${format.id}). Fill it with: inkless print --format ${format.id} --set key=value`);
      commit();
      return [200, { format, rev: state.rev }];
    }
    throw httpError(404, "no such call");
  };

  const wait = (req, res, query) => {
    const since = Number(query.get("since") ?? 0);
    const until = query.get("until") === "any" ? "any" : "approved";
    const seconds = Math.min(MAX_WAIT_S, Math.max(1, Number(query.get("timeout")) || 600));
    const ready = () => state.rev > since && (until === "any" || DONE.has(state.status));
    const finish = (/** @type {boolean} */ answered) => {
      clearTimeout(timer);
      bus.off("state", onState);
      req.off("close", abandon);
      if (answered) send(res, 200, { event: eventOf(state.status), ...state });
      else if (!res.destroyed) res.writeHead(204).end();
    };
    const onState = () => ready() && finish(true);
    const abandon = () => {
      clearTimeout(timer);
      bus.off("state", onState);
    };
    const timer = setTimeout(() => finish(false), seconds * 1000);
    req.on("close", abandon);
    if (ready()) return finish(true);
    bus.on("state", onState);
  };

  const events = (req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const push = () => res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
    const beat = setInterval(() => res.write(": ping\n\n"), 25000);
    bus.on("state", push);
    req.on("close", () => {
      clearInterval(beat);
      bus.off("state", push);
    });
    push();
  };

  const serveFile = async (res, path) => {
    if (!staticDir) return res.writeHead(200, { "content-type": TYPES[".html"] }).end(MISSING_PAGE);
    const root = resolve(staticDir);
    const file = normalize(join(root, path === "/" ? "index.html" : path));
    if (file !== root && !file.startsWith(root + sep)) return res.writeHead(403).end();
    try {
      const bytes = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(bytes);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    }
  };

  let allowed = new Set();
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const method = req.method ?? "GET";
      const origin = req.headers.origin;
      // A web page must not be able to drive a local printer: only our own host
      // and origin, plus the inkless website (the bridge), may write.
      if (!allowed.has(req.headers.host ?? "")) return send(res, 403, { error: "bad host" });
      const trusted = origin && TRUSTED_ORIGINS.has(origin);
      if (trusted) {
        res.setHeader("access-control-allow-origin", origin);
        res.setHeader("vary", "origin");
      }
      if (method === "OPTIONS") {
        if (!trusted) return res.writeHead(403).end();
        return res.writeHead(204, {
          "access-control-allow-methods": "GET, POST, PUT",
          "access-control-allow-headers": "content-type",
          "access-control-allow-private-network": "true",
          "access-control-max-age": "600",
        }).end();
      }
      if (origin && method !== "GET" && !trusted && !allowed.has(origin.replace(/^http:\/\//, ""))) {
        return send(res, 403, { error: "cross-origin writes are not allowed" });
      }
      if (method === "GET" && url.pathname === "/api/events") return events(req, res);
      if (method === "GET" && url.pathname === "/api/wait") return wait(req, res, url.searchParams);
      if (url.pathname.startsWith("/api/")) {
        const body = method === "GET" ? {} : await readBody(req);
        const [status, payload] = await handle(method, url.pathname, url.searchParams, body);
        return send(res, status, payload);
      }
      if (method !== "GET") return send(res, 405, { error: "method not allowed" });
      await serveFile(res, decodeURIComponent(url.pathname));
    } catch (error) {
      send(res, error.status ?? 500, { error: error.message });
    }
  });

  const tryListen = (p) => new Promise((ok, no) => {
    server.once("error", no);
    server.listen(p, "127.0.0.1", () => {
      server.off("error", no);
      ok(undefined);
    });
  });
  let actual = port ?? DEFAULT_PORT;
  for (let i = 0; ; i++) {
    try {
      await tryListen(actual);
      break;
    } catch (error) {
      if (error.code !== "EADDRINUSE" || port !== undefined || i >= 50) throw error;
      actual++;
    }
  }
  actual = /** @type {any} */ (server.address()).port;
  allowed = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);
  const info = { port: actual, pid: process.pid, startedAt: new Date().toISOString() };
  await mkdir(dirname(infoFile()), { recursive: true });
  await writeFile(infoFile(), JSON.stringify(info));

  return {
    port: actual,
    url: `http://127.0.0.1:${actual}`,
    state,
    async close() {
      if (saveTimer) clearTimeout(saveTimer);
      await save().catch(() => {});
      const mine = await readFile(infoFile(), "utf8").then((t) => JSON.parse(t).pid === process.pid, () => false);
      if (mine) await rm(infoFile(), { force: true });
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
    },
  };
}

const httpError = (status, message) => Object.assign(new Error(message), { status });

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw httpError(413, "request too large");
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw httpError(400, "body is not JSON");
  }
}
