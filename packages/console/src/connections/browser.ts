// The website prints two ways:
// - Through inkless on this computer (the bridge): `npx inkless console` runs a
//   small server on 127.0.0.1 that holds the Bluetooth link. Works in any browser
//   and is the only way on a Mac, where Chrome cannot open these printers (they
//   never answer the service lookup Chrome insists on).
// - Over Web Serial: Chrome and Edge reach a paired printer's Bluetooth serial
//   port (SPP) directly, on Windows, Linux and ChromeOS. Each label is one session.
import { getFormat, getPrinter, renderDesign, runSession, validateFormat, type CanvasKit, type Format, type PrinterId, type Transport } from "inkless";
import type { Connection } from "../shared/connection";
import { errorText } from "../shared/errors";
import { browserKit } from "../shared/kit";
import { createStore, withTimeout } from "./store";

type SerialPort = {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
};
export type Serial = { requestPort(options: { filters: { bluetoothServiceClassId: number }[] }): Promise<SerialPort> };

const SPP_SERVICE = 0x1101;
const OPEN_MS = 10000;
const WRITE_MS = 5000;
const CLEANUP_MS = 1000;

const FORMATS_KEY = "inkless.formats";
const BRIDGE_PORTS = [4380, 4381, 4382, 4383, 4384];
const BRIDGE_HINT = "Run npx inkless console in a terminal on this computer, keep it open, then press Connect again.";

const isMac = () => /Mac/i.test((globalThis.navigator as { userAgentData?: { platform?: string } } | undefined)?.userAgentData?.platform ?? globalThis.navigator?.platform ?? "");

/** The local inkless server, if one is running: its base URL. */
async function findBridge(fetcher: typeof fetch): Promise<string | null> {
  for (const port of BRIDGE_PORTS) {
    const base = `http://127.0.0.1:${port}`;
    try {
      const res = await withTimeout(fetcher(`${base}/api/state`), 800, "looking for inkless");
      if (res.ok && "rev" in (await res.json())) return base;
    } catch {
      // not there
    }
  }
  return null;
}

/** Saved formats in this browser's storage; anything unreadable is left out. */
function storedFormats(storage: Storage | undefined): Format[] {
  try {
    const list = JSON.parse(storage?.getItem(FORMATS_KEY) ?? "[]");
    return (Array.isArray(list) ? list : []).flatMap((f) => {
      try { return [validateFormat({ ...f, saved: true })]; } catch { return []; }
    });
  } catch {
    return [];
  }
}

/** Some browsers refuse storage (private windows, blocked site data). */
function browserStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

type Link = { printerId: PrinterId; port: SerialPort; reader: ReadableStreamDefaultReader<Uint8Array>; writer: WritableStreamDefaultWriter<Uint8Array>; transport: Transport };

export function createBrowserConnection(
  serial: Serial | undefined = (globalThis.navigator as { serial?: Serial } | undefined)?.serial,
  kit: CanvasKit = browserKit,
  storage: Storage | undefined = browserStorage(),
  fetcher: typeof fetch = (...args) => globalThis.fetch(...args),
): Connection {
  // Any browser can print through the bridge, so printing is never ruled out up front.
  const store = createStore({ kind: "browser", printer: { id: "pm290", status: "disconnected" }, canPrint: true });
  let link: Link | null = null;
  let bridge: { base: string; printerId: PrinterId } | null = null;

  const post = async (path: string, body: unknown) => {
    const res = await fetcher(`${bridge!.base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const reply = await res.json().catch(() => ({}));
    if (!res.ok || reply.ok === false) throw Object.assign(new Error(reply.message ?? reply.error ?? `inkless answered ${res.status}`), { remaining: reply.remaining });
    return reply;
  };

  /** Use inkless on this computer when it runs; true when connected that way. */
  async function connectBridge(printerId: PrinterId) {
    const base = await findBridge(fetcher);
    if (!base) return false;
    bridge = { base, printerId };
    store.setPrinter({ id: printerId, status: "connecting", message: "Checking the printer through inkless on this computer" });
    await post("/api/printer/check", { printer: printerId });
    store.setPrinter({ status: "connected", message: "Printing through inkless on this computer" });
    return true;
  }

  async function close() {
    const current = link;
    link = null;
    if (!current) return;
    const quietly = (promise: Promise<unknown> | undefined) => withTimeout(Promise.resolve(promise), CLEANUP_MS, "closing").catch(() => {});
    await quietly(current.reader.cancel());
    current.writer.releaseLock();
    await quietly(current.port.close());
  }

  /** Feed the printer's replies to the session until the port closes. */
  async function readLoop(current: Link, listener: { fn: (bytes: Uint8Array) => void }) {
    try {
      for (;;) {
        const { value, done } = await current.reader.read();
        if (done) break;
        if (value?.byteLength) listener.fn(value);
      }
    } catch {
      // closed or lost; handled below
    }
    if (link === current) {
      await close();
      store.setPrinter({ status: "disconnected", message: "The printer went away" });
    }
  }

  async function fail(error: unknown): Promise<never> {
    await close();
    store.setPrinter({ status: "error", message: errorText(error) });
    throw error;
  }

  /**
   * Some printers (the HP6-C) only accept the serial channel once a lower-level
   * Bluetooth link is up, which the browser cannot request. The first, failed
   * attempt usually brings that link up, so one retry fixes most hangs.
   */
  async function openPort(port: SerialPort, printerId: string, status: (message: string) => void) {
    try {
      await withTimeout(port.open({ baudRate: 9600 }), OPEN_MS, "Opening the printer");
    } catch {
      status("No answer yet, trying once more");
      await withTimeout(Promise.resolve(port.close?.()), CLEANUP_MS, "closing").catch(() => {});
      try {
        await withTimeout(port.open({ baudRate: 9600 }), OPEN_MS, "Opening the printer");
      } catch {
        throw new Error(printerId === "hp6"
          ? "The HP6-C did not answer. Turn it off and on, connect it once in your computer's Bluetooth settings, then try again."
          : `The printer did not answer. Check it is on and that its phone app is closed, or: ${BRIDGE_HINT}`);
      }
    }
  }

  const connection: Connection = {
    kind: "browser",
    getState: store.get,
    subscribe: store.subscribe,
    async connect(printerId) {
      await close();
      bridge = null;
      try {
        if (await connectBridge(printerId)) return;
      } catch (error) {
        bridge = null;
        return fail(error);
      }
      if (isMac()) return fail(new Error(`Chrome on a Mac can't open these printers over Bluetooth. ${BRIDGE_HINT}`));
      if (!serial?.requestPort) return fail(new Error(`This browser can't reach Bluetooth printers. ${BRIDGE_HINT}`));
      store.setPrinter({ id: printerId, status: "connecting", message: "Pick your paired printer" });
      try {
        const port = await serial.requestPort({ filters: [{ bluetoothServiceClassId: SPP_SERVICE }] });
        store.setPrinter({ status: "connecting", message: "Opening the Bluetooth port" });
        await openPort(port, printerId, (message) => store.setPrinter({ message }));
        if (!port.readable || !port.writable) throw new Error("The printer port did not open");
        const reader = port.readable.getReader();
        const writer = port.writable.getWriter();
        const listener = { fn: (_bytes: Uint8Array) => {} };
        const transport: Transport = {
          write: (bytes) => withTimeout(writer.write(bytes), WRITE_MS, "Sending to the printer"),
          onData: (fn) => { listener.fn = fn; },
          mtu: 512,
        };
        link = { printerId, port, reader, writer, transport };
        readLoop(link, listener);
        await runSession({ transport, printer: getPrinter(printerId), onStatus: (message) => store.setPrinter({ message }) });
        store.setPrinter({ status: "connected" });
      } catch (error) {
        await fail(error);
      }
    },
    async disconnect() {
      bridge = null;
      await close();
      store.setPrinter({ status: "disconnected" });
    },
    async listPrinters() {
      const base = bridge?.base ?? (await findBridge(fetcher));
      if (!base) return { supported: [], other: [], viaBridge: false, message: BRIDGE_HINT };
      const res = await withTimeout(fetcher(`${base}/api/printers`), 3000, "checking paired printers");
      const reply = await res.json().catch(() => ({}));
      return {
        supported: reply?.paired?.supported ?? [],
        other: reply?.paired?.other ?? [],
        viaBridge: true,
        message: reply?.message,
      };
    },
    async savedFormats() {
      return storedFormats(storage);
    },
    async saveFormat(input) {
      const format = validateFormat({ ...input, saved: true });
      if (getFormat(format.id)) throw new Error(`${format.id} is a built-in format; save it under another name`);
      if (!storage) throw new Error("This browser cannot save formats");
      storage.setItem(FORMATS_KEY, JSON.stringify([...storedFormats(storage).filter((f) => f.id !== format.id), format]));
      return format;
    },
    async print(design) {
      if (bridge?.printerId !== design.printer && link?.printerId !== design.printer) await connection.connect(design.printer);
      if (bridge) {
        store.setPrinter({ status: "printing", message: "Printing through inkless on this computer" });
        try {
          const reply = await post("/api/print", { design });
          store.setPrinter({ status: "connected", message: reply.message ?? "Printed" });
        } catch (error) {
          await fail(error);
        }
        return;
      }
      const printer = getPrinter(design.printer);
      store.setPrinter({ status: "printing", message: "Getting the labels ready" });
      try {
        const pages = await renderDesign(design, kit);
        const density = design.density ?? printer.density();
        for (const [i, page] of pages.entries()) {
          const prefix = pages.length > 1 ? `Label ${i + 1} of ${pages.length}: ` : "";
          const job = printer.buildJob({ ...page, density, feedMm: design.feedMm });
          try {
            // connect() already got the printer's hello; between labels the printer needs a pause.
            if (i > 0) await new Promise((resolve) => setTimeout(resolve, printer.settleMs ?? 0));
            await runSession({ transport: link!.transport, printer, job, hello: false, onStatus: (message) => store.setPrinter({ status: "printing", message: prefix + message }) });
          } catch (error) {
            // Which labels did not come out, so the console can print only those.
            throw Object.assign(new Error(prefix + errorText(error)), { remaining: pages.map((_, j) => j).slice(i) });
          }
        }
        store.setPrinter({ status: "connected", message: pages.length > 1 ? `Printed ${pages.length} labels` : "Printed" });
      } catch (error) {
        await fail(error);
      }
    },
  };
  return connection;
}
