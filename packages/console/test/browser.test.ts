import { describe, expect, it, vi } from "vitest";
import { normalizeDesign } from "inkless";
import { createBrowserConnection, type Serial } from "../src/connections/browser";

const CONFIG_REPLY = new TextEncoder().encode("CONFIG 0123456789\r\n");

/** A paired PM290 behind Web Serial: answers CONFIG? and reports each job done. */
function fakePrinter() {
  const written: Uint8Array[] = [];
  let reply!: ReadableStreamDefaultController<Uint8Array>;
  const port = {
    opened: null as null | { baudRate: number },
    closed: false,
    readable: new ReadableStream<Uint8Array>({ start: (c) => { reply = c; } }),
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        written.push(chunk);
        const text = new TextDecoder().decode(chunk);
        if (text === "CONFIG?\r\n") reply.enqueue(CONFIG_REPLY);
        else if (text.endsWith("ALLEND\r\n\r\n")) setTimeout(() => reply.enqueue(new Uint8Array([0x63, 0x00])), 5);
      },
    }),
    async open(options: { baudRate: number }) { this.opened = options; },
    async close() { this.closed = true; },
  };
  const requests: unknown[] = [];
  const serial: Serial = { requestPort: async (options) => { requests.push(options); return port; } };
  return { port, serial, written, requests };
}

const noBridge = (async () => { throw new Error("refused"); }) as typeof fetch;
const noCanvas = { createCanvas: () => { throw new Error("no canvas in this test"); }, loadImage: async () => { throw new Error("no images"); } };
const qrDesign = normalizeDesign({
  version: 1, printer: "pm290", size: { widthMm: 48, heightMm: 10 },
  pages: [{ id: "p1", elements: [{ id: "q", type: "qr", x: 1, y: 1, w: 8, h: 8, value: "hi" }] }, { id: "p2", elements: [] }],
});

describe("browser connection", () => {
  it("without Web Serial or local inkless, explains how to print", async () => {
    const c = createBrowserConnection(undefined, noCanvas, undefined, noBridge);
    expect(c.getState().canPrint).toBe(true);
    await expect(c.connect("pm290")).rejects.toThrow(/npx inkless console/);
  });

  it("prints through inkless on this computer when it runs, before any Bluetooth", async () => {
    const calls: { url: string; body?: unknown }[] = [];
    const bridge = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (!url.startsWith("http://127.0.0.1:4381")) throw new Error("refused");
      if (url.endsWith("/api/state")) return new Response(JSON.stringify({ rev: 1 }));
      return new Response(JSON.stringify({ ok: true, message: url.endsWith("/api/print") ? "Printed 2 labels" : "ready" }));
    }) as typeof fetch;
    const fake = fakePrinter();
    const c = createBrowserConnection(fake.serial, noCanvas, undefined, bridge);
    await c.print(qrDesign);
    expect(fake.requests).toEqual([]); // no Web Serial at all
    expect(calls.filter((x) => x.url === "http://127.0.0.1:4381/api/print").map((x) => (x.body as { design: unknown }).design)).toEqual([qrDesign]);
    expect(calls.some((x) => x.url === "http://127.0.0.1:4381/api/printer/check")).toBe(true);
    expect(c.getState().printer).toMatchObject({ status: "connected", message: "Printed 2 labels" });
  });

  it("reports a failed bridge print", async () => {
    const bridge = (async (url: string) => {
      if (!url.startsWith("http://127.0.0.1:4380")) throw new Error("refused");
      if (url.endsWith("/api/state")) return new Response(JSON.stringify({ rev: 1 }));
      return new Response(JSON.stringify({ ok: false, message: "the printer's serial channel did not open" }));
    }) as typeof fetch;
    const c = createBrowserConnection(undefined, noCanvas, undefined, bridge);
    await expect(c.connect("pm290")).rejects.toThrow(/serial channel did not open/);
    expect(c.getState().printer.status).toBe("error");
  });

  it("asks for the Bluetooth serial port, opens it at 9600 and checks the printer", async () => {
    const fake = fakePrinter();
    const c = createBrowserConnection(fake.serial, noCanvas, undefined, noBridge);
    await c.connect("pm290");
    expect(fake.requests).toEqual([{ filters: [{ bluetoothServiceClassId: 0x1101 }] }]);
    expect(fake.port.opened).toEqual({ baudRate: 9600 });
    expect(c.getState().printer.status).toBe("connected");
    await c.disconnect();
    expect(fake.port.closed).toBe(true);
    expect(c.getState().printer.status).toBe("disconnected");
  });

  it("retries a hung open once, then explains what to do", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakePrinter();
      let opens = 0;
      fake.port.open = async function (options) { opens += 1; if (opens === 1) return new Promise<void>(() => {}); this.opened = options; };
      const c = createBrowserConnection(fake.serial, noCanvas, undefined, noBridge);
      const connecting = c.connect("hp6").catch(() => {});
      await vi.advanceTimersByTimeAsync(11000);
      expect(opens).toBe(2);
      await vi.advanceTimersByTimeAsync(30000);
      await connecting;

      const stuck = fakePrinter();
      stuck.port.open = () => new Promise<void>(() => {});
      const d = createBrowserConnection(stuck.serial, noCanvas, undefined, noBridge);
      const failed = expect(d.connect("hp6")).rejects.toThrow(/HP6-C did not answer/);
      await vi.advanceTimersByTimeAsync(25000);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  it("prints every page as its own job and waits for each to finish", async () => {
    const fake = fakePrinter();
    const c = createBrowserConnection(fake.serial, noCanvas, undefined, noBridge);
    const started = Date.now();
    await c.print(qrDesign);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1500); // the PM290's pause between labels
    const configs = fake.written.filter((w) => new TextDecoder().decode(w) === "CONFIG?\r\n");
    expect(configs).toHaveLength(1); // one hello when connecting; labels go straight out after it
    const jobs = fake.written.map((w) => new TextDecoder().decode(w)).join("").match(/SIZE 54.0 mm,10.0 mm/g);
    expect(jobs).toHaveLength(2);
    expect(fake.written.every((w) => w.length <= 512)).toBe(true);
    expect(c.getState().printer).toMatchObject({ status: "connected", message: "Printed 2 labels" });
  });

  it("reports a printer that never answers", async () => {
    const fake = fakePrinter();
    fake.port.writable = new WritableStream(); // swallows CONFIG?, never replies
    const c = createBrowserConnection(fake.serial, noCanvas, undefined, noBridge);
    const failing = c.connect("pm290");
    await expect(failing).rejects.toThrow(/timed out/);
    expect(c.getState().printer.status).toBe("error");
    expect(fake.port.closed).toBe(true);
  }, 10000);
});
