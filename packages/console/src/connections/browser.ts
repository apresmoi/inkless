// The website prints over Web Serial: Chrome and Edge on a computer reach a
// paired printer's Bluetooth serial port (SPP). Each label is one core session.
import { getFormat, getPrinter, renderDesign, runSession, validateFormat, type CanvasKit, type Format, type PrinterId, type Transport } from "inkless";
import type { Connection } from "../connection";
import { browserKit } from "../kit";
import { createStore, errorText, withTimeout } from "./store";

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
): Connection {
  const store = createStore({ kind: "browser", printer: { id: "pm290", status: "disconnected" }, canPrint: !!serial?.requestPort });
  let link: Link | null = null;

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
          : "The printer did not answer. Check it is on and that its phone app is closed, then try again.");
      }
    }
  }

  const connection: Connection = {
    kind: "browser",
    getState: store.get,
    subscribe: store.subscribe,
    async connect(printerId) {
      if (!serial?.requestPort) throw new Error("This browser cannot reach Bluetooth printers. Use Chrome or Edge on a computer.");
      await close();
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
      await close();
      store.setPrinter({ status: "disconnected" });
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
      if (link?.printerId !== design.printer) await connection.connect(design.printer);
      const printer = getPrinter(design.printer);
      store.setPrinter({ status: "printing", message: "Getting the labels ready" });
      try {
        const pages = await renderDesign(design, kit);
        const density = design.density ?? printer.density();
        for (const [i, page] of pages.entries()) {
          const prefix = pages.length > 1 ? `Label ${i + 1} of ${pages.length}: ` : "";
          const job = printer.buildJob({ ...page, density });
          await runSession({ transport: link!.transport, printer, job, onStatus: (message) => store.setPrinter({ status: "printing", message: prefix + message }) });
        }
        store.setPrinter({ status: "connected", message: pages.length > 1 ? `Printed ${pages.length} labels` : "Printed" });
      } catch (error) {
        await fail(error);
      }
    },
  };
  return connection;
}
