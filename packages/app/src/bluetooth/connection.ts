// Native mobile Connection for <InklessConsole>.
// All protocol work (handshake, job framing, paced chunks, completion) lives in
// packages/inkless/src/core. This file only wires a BytePipe into runSession.
import {
  getFormat,
  getPrinter,
  renderDesign,
  runSession,
  validateFormat,
  type CanvasKit,
  type Format,
  type Printer,
  type PrinterId,
  type Transport,
} from "inkless";
import type { Connection, ConnectionState } from "@inkless/console";
import type { BytePipe, PairedDevice } from "./pipe";

const OPEN_MS = 12000;
const WRITE_MS = 5000;
const CLEANUP_MS = 1500;
const FORMATS_KEY = "inkless.formats";
const LAST_DEVICE_PREFIX = "inkless.lastDevice.";

type PrinterMeta = Printer & { bluetoothName?: string; aliases?: string[] };

export type NativeConnectionOptions = {
  kit?: CanvasKit;
  storage?: Storage;
  /** Called when zero or multiple paired devices match the printer name. */
  pickDevice?: (devices: PairedDevice[], printerId: PrinterId) => Promise<PairedDevice | null>;
};

function defaultCanvasKit(): CanvasKit {
  const images = new Map<string, Promise<HTMLImageElement>>();
  return {
    createCanvas(width: number, height: number) {
      const canvas = Object.assign(document.createElement("canvas"), { width, height });
      const getContext = canvas.getContext.bind(canvas) as (type: string, options?: object) => RenderingContext | null;
      canvas.getContext = ((type: string, options?: object) =>
        getContext(type, { willReadFrequently: true, ...options })) as typeof canvas.getContext;
      return canvas;
    },
    loadImage(src: string) {
      let image = images.get(src);
      if (!image) {
        image = new Promise((resolve, reject) => {
          const img = new Image();
          img.crossOrigin = "anonymous";
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error("Could not load the image"));
          img.src = src;
        });
        image.catch(() => images.delete(src));
        if (images.size > 24) images.delete(images.keys().next().value!);
        images.set(src, image);
      }
      return image;
    },
  };
}

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} took too long`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function storedFormats(storage: Storage | undefined): Format[] {
  try {
    const list = JSON.parse(storage?.getItem(FORMATS_KEY) ?? "[]");
    return (Array.isArray(list) ? list : []).flatMap((f) => {
      try {
        return [validateFormat({ ...f, saved: true })];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

/** Match paired devices against a printer's bluetoothName and aliases. */
export function matchPairedDevices(devices: PairedDevice[], printer: PrinterMeta): PairedDevice[] {
  const needles = [printer.bluetoothName, ...(printer.aliases ?? [])]
    .filter((s): s is string => Boolean(s))
    .map((s) => s.toLowerCase());
  if (!needles.length) return [];
  return devices.filter((device) => {
    const name = (device.name || "").toLowerCase();
    return needles.some((needle) => name.includes(needle));
  });
}

type ActiveLink = {
  printerId: PrinterId;
  address: string;
  transport: Transport;
  unsubData: () => void;
  unsubClose: () => void;
};

export function createNativeConnection(pipe: BytePipe, options: NativeConnectionOptions = {}): Connection {
  const kit = options.kit ?? defaultCanvasKit();
  const storage = options.storage ?? defaultStorage();
  const pickDevice = options.pickDevice;

  let state: ConnectionState = {
    kind: "browser",
    printer: { id: "pm290", status: "disconnected" },
    canPrint: true,
  };
  const listeners = new Set<(next: ConnectionState) => void>();
  const setPrinter = (patch: Partial<ConnectionState["printer"]>) => {
    state = { ...state, printer: { ...state.printer, message: undefined, ...patch } };
    listeners.forEach((fn) => fn(state));
  };

  let link: ActiveLink | null = null;

  async function closeLink() {
    const current = link;
    link = null;
    if (!current) return;
    current.unsubData();
    current.unsubClose();
    await withTimeout(pipe.close(), CLEANUP_MS, "closing").catch(() => {});
  }

  async function fail(error: unknown): Promise<never> {
    await closeLink();
    setPrinter({ status: "error", message: errorText(error) });
    throw error;
  }

  async function chooseDevice(printerId: PrinterId, printer: PrinterMeta): Promise<PairedDevice> {
    const devices = await pipe.listDevices();
    if (!devices.length) {
      throw new Error(`No paired Bluetooth devices found. Pair your ${printer.name} in Android Bluetooth settings first.`);
    }

    const matches = matchPairedDevices(devices, printer);
    if (matches.length === 1) return matches[0];

    // If a remembered address is among the paired devices (and matches if there are multiple), reuse it.
    const remembered = storage?.getItem(LAST_DEVICE_PREFIX + printerId);
    if (remembered) {
      const pool = matches.length > 1 ? matches : devices;
      const found = pool.find((d) => d.address === remembered);
      if (found) return found;
    }

    if (pickDevice) {
      const chosen = await pickDevice(matches.length > 1 ? matches : devices, printerId);
      if (!chosen) throw new Error("No printer selected");
      return chosen;
    }

    if (matches.length > 1) {
      throw new Error(`Several paired devices match ${printer.name}. Unpair extras or pick one in the app.`);
    }
    throw new Error(`No paired ${printer.name} found. Pair it in Android Bluetooth settings and try again.`);
  }

  const connection: Connection = {
    kind: "browser",
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async connect(printerId) {
      await closeLink();
      const printer = getPrinter(printerId) as PrinterMeta;
      setPrinter({ id: printerId, status: "connecting", message: `Looking for ${printer.name}` });
      try {
        const device = await chooseDevice(printerId, printer);
        setPrinter({ status: "connecting", message: `Opening ${device.name || device.address}` });
        const opened = await withTimeout(pipe.open({ address: device.address, channel: 1 }), OPEN_MS, "Opening the printer");

        let dataListener: (bytes: Uint8Array) => void = () => {};
        const unsubData = pipe.onData((bytes) => dataListener(bytes));
        const transport: Transport = {
          write: (bytes) => withTimeout(pipe.write(bytes), WRITE_MS, "Sending to the printer"),
          onData: (fn) => {
            dataListener = fn;
          },
          mtu: Math.min(512, opened.mtu ?? 512),
        };
        const current: ActiveLink = {
          printerId,
          address: opened.address,
          transport,
          unsubData,
          unsubClose: () => {},
        };
        current.unsubClose = pipe.onClose
          ? pipe.onClose((reason) => {
              if (link === current) {
                link = null;
                current.unsubData();
                current.unsubClose();
                setPrinter({ status: "disconnected", message: reason || "The printer disconnected" });
              }
            })
          : () => {};
        link = current;

        await runSession({
          transport,
          printer,
          onStatus: (message) => setPrinter({ status: "connecting", message }),
        });
        try {
          storage?.setItem(LAST_DEVICE_PREFIX + printerId, device.address);
        } catch {
          // ignore storage quota errors
        }
        setPrinter({ status: "connected", message: `${printer.name} ready` });
      } catch (error) {
        await fail(error);
      }
    },
    async disconnect() {
      await closeLink();
      setPrinter({ status: "disconnected" });
    },
    async savedFormats() {
      return storedFormats(storage);
    },
    async saveFormat(input) {
      const format = validateFormat({ ...input, saved: true });
      if (getFormat(format.id)) throw new Error(`${format.id} is a built-in format; save it under another name`);
      if (!storage) throw new Error("Cannot save formats on this device");
      storage.setItem(FORMATS_KEY, JSON.stringify([...storedFormats(storage).filter((f) => f.id !== format.id), format]));
      return format;
    },
    async print(design) {
      if (link?.printerId !== design.printer) await connection.connect(design.printer);
      const printer = getPrinter(design.printer);
      setPrinter({ status: "printing", message: "Getting the labels ready" });
      try {
        const pages = await renderDesign(design, kit);
        const density = design.density ?? printer.density();
        for (const [i, page] of pages.entries()) {
          const prefix = pages.length > 1 ? `Label ${i + 1} of ${pages.length}: ` : "";
          const job = printer.buildJob({ ...page, density });
          try {
            if (i > 0) await new Promise((resolve) => setTimeout(resolve, printer.settleMs ?? 0));
            await runSession({
              transport: link!.transport,
              printer,
              job,
              hello: false,
              onStatus: (message) => setPrinter({ status: "printing", message: prefix + message }),
            });
          } catch (error) {
            throw Object.assign(new Error(prefix + errorText(error)), { remaining: pages.map((_, j) => j).slice(i) });
          }
        }
        setPrinter({ status: "connected", message: pages.length > 1 ? `Printed ${pages.length} labels` : "Printed" });
      } catch (error) {
        await fail(error);
      }
    },
  };

  return connection;
}
