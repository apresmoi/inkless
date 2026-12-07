import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startConsoleServer } from "../src/node/console/server.js";
import { printerActions } from "../src/node/console/actions.js";
import { EXAMPLE_DESIGN } from "../src/core/design/schema.js";

// A PM290 on the far end of a fake transport: answers CONFIG? and finishes every job.
function fakeTransport(sent) {
  let listener = () => {};
  const reply = (bytes) => setImmediate(() => listener(Uint8Array.from(bytes)));
  return {
    info: { name: "PM290", address: "aa:bb" },
    mtu: 300,
    onData: (fn) => (listener = fn),
    async write(bytes) {
      sent.push(Buffer.from(bytes));
      const text = Buffer.from(bytes).toString("latin1");
      if (text === "CONFIG?\r\n") reply([...Buffer.from("CONFIG "), 0, 0, 1, 0, 0, 6, 2, 0, 0, 0, 0x0d, 0x0a]);
      else if (text.endsWith("ALLEND\r\n\r\n")) reply([0x63, 0x00]);
    },
    async close() {},
  };
}

async function boot(overrides = {}) {
  process.env.HOME = await mkdtemp(join(tmpdir(), "inkless-home-"));
  const sent = [];
  const actions = printerActions({ openTransport: async () => fakeTransport(sent) });
  const server = await startConsoleServer({ port: 0, dir: join(process.env.HOME, "state"), staticDir: null, ...actions, ...overrides });
  const api = (method, path, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const payload = body && JSON.stringify(body);
      const req = request({ host: "127.0.0.1", port: server.port, method, path, headers: { ...headers, ...(payload && { "content-type": "application/json" }) } }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : null }));
      });
      req.on("error", reject);
      req.end(payload);
    });
  return { server, api, sent };
}

test("design and messages round trip and bump the revision", async () => {
  const { server, api } = await boot();
  try {
    const first = (await api("GET", "/api/state")).body;
    assert.equal(first.design, null);
    assert.equal(first.status, "editing");
    const put = await api("PUT", "/api/design", { design: EXAMPLE_DESIGN, from: "agent", agentName: "Claude" });
    assert.equal(put.body.rev, first.rev + 1);
    const said = await api("POST", "/api/messages", { from: "human", text: "bigger title please" });
    assert.equal(said.body.rev, put.body.rev + 1);
    const edit = await api("PUT", "/api/design", { design: { ...EXAMPLE_DESIGN, title: "Edited" }, from: "human" });
    assert.equal(edit.body.rev, said.body.rev + 1);
    const state = (await api("GET", "/api/state")).body;
    assert.equal(state.design.title, "Edited");
    assert.equal(state.agentName, "Claude");
    assert.equal(state.messages[0].text, "bigger title please");
  } finally {
    await server.close();
  }
});

test("bad requests are refused", async () => {
  const { server, api } = await boot();
  try {
    assert.equal((await api("PUT", "/api/design", { design: { pages: [{ elements: [{}] }] }, from: "agent" })).status, 400);
    assert.equal((await api("PUT", "/api/design", { design: EXAMPLE_DESIGN, from: "stranger" })).status, 400);
    assert.equal((await api("POST", "/api/approve", { print: true })).status, 409);
    assert.equal((await api("GET", "/api/nope")).status, 404);
  } finally {
    await server.close();
  }
});

test("writes from another origin or host are rejected", async () => {
  const { server, api } = await boot();
  try {
    const body = { design: EXAMPLE_DESIGN, from: "human" };
    assert.equal((await api("PUT", "/api/design", body, { origin: "http://evil.example" })).status, 403);
    assert.equal((await api("PUT", "/api/design", body, { origin: `http://127.0.0.1:${server.port}` })).status, 200);
    assert.equal((await api("GET", "/api/state", undefined, { host: "evil.example" })).status, 403);
    assert.equal((await api("GET", "/api/state")).body.rev, 2);
  } finally {
    await server.close();
  }
});

test("the event stream sends the state on every change", async () => {
  const { server, api } = await boot();
  try {
    const events = [];
    const stream = request({ host: "127.0.0.1", port: server.port, path: "/api/events" }, (res) => {
      res.setEncoding("utf8");
      res.on("data", (text) => events.push(...text.matchAll(/^event: state\ndata: (.*)$/gm)));
    });
    stream.end();
    await new Promise((r) => setTimeout(r, 50));
    await api("POST", "/api/messages", { from: "agent", text: "hi" });
    await new Promise((r) => setTimeout(r, 50));
    stream.destroy();
    assert.equal(events.length, 2);
    assert.equal(JSON.parse(events[1][1]).messages[0].text, "hi");
  } finally {
    await server.close();
  }
});

test("wait resolves on approval and times out with 204", async () => {
  const { server, api } = await boot();
  try {
    await api("PUT", "/api/design", { design: EXAMPLE_DESIGN, from: "agent" });
    const rev = (await api("GET", "/api/state")).body.rev;
    assert.equal((await api("GET", `/api/wait?since=${rev}&timeout=1`)).status, 204);
    const waiting = api("GET", `/api/wait?since=${rev}&timeout=20`);
    await api("POST", "/api/messages", { from: "human", text: "not yet" });
    await api("POST", "/api/approve", { print: false });
    const answer = await waiting;
    assert.equal(answer.status, 200);
    assert.equal(answer.body.event, "approved");
    assert.equal(answer.body.status, "approved");
    const any = await api("GET", `/api/wait?since=${rev}&until=any&timeout=5`);
    assert.equal(any.body.rev > rev, true);
  } finally {
    await server.close();
  }
});

test("approve with print renders every page, prints it and reports", async () => {
  const { server, api, sent } = await boot();
  try {
    const design = { ...EXAMPLE_DESIGN, pages: [EXAMPLE_DESIGN.pages[0], { ...EXAMPLE_DESIGN.pages[0], id: "page-2" }] };
    await api("PUT", "/api/design", { design, from: "agent" });
    const rev = (await api("GET", "/api/state")).body.rev;
    await api("POST", "/api/approve", { print: true });
    const done = await api("GET", `/api/wait?since=${rev + 2}&until=any&timeout=20`);
    assert.equal(done.body.status, "printed");
    assert.equal(done.body.messages.at(-1).text, "Printed 2 labels");
    assert.equal(sent.filter((b) => b.toString("latin1").endsWith("ALLEND\r\n\r\n")).length, 2);
  } finally {
    await server.close();
  }
});

test("a printer failure becomes an error status and a chat message", async () => {
  const failing = printerActions({ openTransport: async () => { throw new Error("no paired Bluetooth device matches PM290"); } });
  const { server, api } = await boot(failing);
  try {
    await api("PUT", "/api/design", { design: EXAMPLE_DESIGN, from: "agent" });
    await api("POST", "/api/approve", { print: true });
    await new Promise((r) => setTimeout(r, 300));
    const state = (await api("GET", "/api/state")).body;
    assert.equal(state.status, "error");
    assert.match(state.messages.at(-1).text, /no paired Bluetooth device/);
    const check = await api("POST", "/api/printer/check", {});
    assert.equal(check.body.ok, false);
  } finally {
    await server.close();
  }
});

test("printer check answers through the transport", async () => {
  const { server, api } = await boot();
  try {
    const check = await api("POST", "/api/printer/check", { printer: "pm290" });
    assert.equal(check.body.ok, true);
    assert.equal((await api("GET", "/api/state")).body.printer.status, "connected");
  } finally {
    await server.close();
  }
});

test("GET /api/printers returns the catalog and paired Bluetooth devices", async () => {
  const actions = printerActions({
    pairedDevices: async () => [
      { name: "PM290-9910", address: "11:22:33:44:55:66" },
      { name: "JD-166_77E0", address: "98:52:11:00:77:E0" },
      { name: "Office Headphones", address: "AA:BB:CC:DD:EE:FF" },
    ],
  });
  const { server, api } = await boot(actions);
  try {
    const res = await api("GET", "/api/printers");
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.catalog.length, 3);
    assert.deepEqual(res.body.paired.supported.map((d) => d.id), ["pm290", "jd166"]);
    assert.equal(res.body.paired.other[0].name, "Office Headphones");
  } finally {
    await server.close();
  }
});

test("a restart resumes the design and chat", async () => {
  const { server, api } = await boot();
  const dir = join(process.env.HOME, "state");
  await api("PUT", "/api/design", { design: EXAMPLE_DESIGN, from: "agent" });
  await api("POST", "/api/messages", { from: "agent", text: "remember me" });
  await server.close();
  const again = await startConsoleServer({ port: 0, dir, staticDir: null, ...printerActions() });
  try {
    assert.equal(again.state.design.title, EXAMPLE_DESIGN.title);
    assert.equal(again.state.messages[0].text, "remember me");
  } finally {
    await again.close();
  }
});

test("without a built console the server says how to build it", async () => {
  const { server } = await boot();
  try {
    const page = await fetch(`${server.url}/`);
    assert.match(await page.text(), /npm run build -w @inkless\/console/);
  } finally {
    await server.close();
  }
});

test("the inkless website can print through the local server; other sites cannot", async () => {
  const { api, sent, server } = await boot();
  try {
    const site = { origin: "https://inkless.sh" };
    const pre = await new Promise((resolve) => {
      const req = request({ host: "127.0.0.1", port: server.port, method: "OPTIONS", path: "/api/print", headers: { ...site, "access-control-request-method": "POST", "access-control-request-private-network": "true" } }, (res) => { res.resume(); resolve(res); });
      req.end();
    });
    assert.equal(pre.statusCode, 204);
    assert.equal(pre.headers["access-control-allow-origin"], "https://inkless.sh");
    assert.equal(pre.headers["access-control-allow-private-network"], "true");

    const printed = await api("POST", "/api/print", { design: EXAMPLE_DESIGN }, site);
    assert.equal(printed.status, 200);
    assert.equal(printed.body.ok, true);
    assert.ok(sent.some((b) => b.toString("latin1").endsWith("ALLEND\r\n\r\n")), "the job reached the printer");
    assert.equal((await api("GET", "/api/state")).body.design, null, "the shared agent session is untouched");

    const evil = await api("POST", "/api/print", { design: EXAMPLE_DESIGN }, { origin: "https://example.com" });
    assert.equal(evil.status, 403);
  } finally {
    await server.close();
  }
});

test("a failed label says which printed and which are left; printing only those works", async () => {
  const { printPages } = await import("../src/node/design.js");
  const { renderPages } = await import("../src/node/design.js");
  const design = { ...EXAMPLE_DESIGN, pages: [EXAMPLE_DESIGN.pages[0], { ...EXAMPLE_DESIGN.pages[0], id: "p2" }, { ...EXAMPLE_DESIGN.pages[0], id: "p3" }] };
  const pages = await renderPages(design);
  let jobs = 0;
  const starts = [];
  const flaky = (failOn) => async () => {
    const sent = [];
    const t = fakeTransport(sent);
    const write = t.write.bind(t);
    t.write = async (bytes) => { if (Buffer.from(bytes).toString("latin1").startsWith("SIZE") && (starts.push(Date.now()), ++jobs === failOn)) throw new Error("the printer went away"); return write(bytes); };
    return t;
  };
  await assert.rejects(printPages(design, pages, { openTransport: flaky(2) }), (e) => {
    assert.deepEqual([e.printed, e.remaining], [[0], [1, 2]]);
    assert.match(e.message, /label 2: the printer went away\. Printed label 1; labels 2-3 are left/);
    return true;
  });
  jobs = 0;
  assert.equal(await printPages(design, pages, { openTransport: flaky(99), only: [1, 2] }), 2);
  assert.equal(jobs, 2, "only the two left were sent");
  // Measured on the PM290: 0.5 s after a label it drops the next job, 1 s works.
  assert.ok(starts.at(-1) - starts.at(-2) >= 1000, "the printer gets its pause before the next label");
});
