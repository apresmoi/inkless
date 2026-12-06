import { describe, expect, it, vi } from "vitest";
import { getPrinter, type CanvasKit, type Design } from "inkless";
import { base64ToBytes, bytesToBase64, type BytePipe, type PairedDevice } from "../src/bluetooth/pipe";
import { createCapacitorBytePipe, type InklessBluetoothPlugin } from "../src/bluetooth/capacitorPipe";
import { createNativeConnection, matchPairedDevices } from "../src/bluetooth/connection";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(key: string) { return map.has(key) ? map.get(key)! : null; },
    key(index: number) { return [...map.keys()][index] ?? null; },
    removeItem(key: string) { map.delete(key); },
    setItem(key: string, value: string) { map.set(key, value); },
  };
}

/** Minimal 1-bit canvas kit for jsdom tests without a real 2D canvas backend. */
function fakeKit(): CanvasKit {
  return {
    createCanvas(width: number, height: number) {
      const data = new Uint8ClampedArray(width * height * 4);
      data.fill(255);
      // Paint a few black pixels so renderDesign produces non-empty ink.
      for (let i = 0; i < Math.min(width, 16); i++) {
        const at = (i * width + i) * 4;
        data[at] = 0;
        data[at + 1] = 0;
        data[at + 2] = 0;
      }
      return {
        width,
        height,
        getContext() {
          return {
            fillStyle: "#fff",
            strokeStyle: "#000",
            lineWidth: 1,
            font: "",
            textAlign: "left",
            textBaseline: "top",
            save() {},
            restore() {},
            translate() {},
            rotate() {},
            scale() {},
            beginPath() {},
            closePath() {},
            moveTo() {},
            lineTo() {},
            arcTo() {},
            rect() {},
            roundRect() {},
            ellipse() {},
            fill() {},
            stroke() {},
            fillRect() {},
            strokeRect() {},
            clearRect() {},
            fillText() {},
            drawImage() {},
            measureText: (t: string) => ({ width: t.length * 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
            getImageData: () => ({ data, width, height }),
            putImageData() {},
          };
        },
      };
    },
    async loadImage() {
      return { width: 16, height: 16 };
    },
  };
}

function sampleDesign(printer: "pm290" | "hp6"): Design {
  return {
    version: 1,
    title: "Test",
    printer,
    size: printer === "hp6" ? { widthMm: 36, heightMm: 12 } : { widthMm: 48, heightMm: 20 },
    pages: [
      {
        id: "p1",
        elements: [{ id: "e1", type: "shape", shape: "rect", x: 2, y: 2, w: 10, h: 6, fill: true }],
      },
    ],
  };
}

describe("BytePipe base64 helpers", () => {
  it("round-trips every byte value 0x00..0xFF and large buffers", () => {
    const allBytes = new Uint8Array(256);
    for (let i = 0; i < 256; i++) allBytes[i] = i;
    expect(base64ToBytes(bytesToBase64(allBytes))).toEqual(allBytes);

    const big = new Uint8Array(40_000);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 0xff;
    expect(base64ToBytes(bytesToBase64(big))).toEqual(big);
  });
});

describe("createCapacitorBytePipe", () => {
  it("bridges listDevices, open, write, data events, and close over base64", async () => {
    const dataListeners: ((e: { data: string }) => void)[] = [];
    const closeListeners: ((e: { reason?: string }) => void)[] = [];
    const written: string[] = [];

    const plugin: InklessBluetoothPlugin = {
      listDevices: vi.fn(async () => ({ devices: [{ address: "AA:BB:CC:DD:EE:FF", name: "PM290-1234" }] })),
      open: vi.fn(async ({ address }) => ({ address, name: "PM290-1234", mtu: 512 })),
      write: vi.fn(async ({ data }) => { written.push(data); }),
      close: vi.fn(async () => {}),
      addListener: vi.fn(async (eventName: "data" | "closed", listener: any) => {
        if (eventName === "data") dataListeners.push(listener);
        else closeListeners.push(listener);
        return {
          remove: async () => {
            const list = eventName === "data" ? dataListeners : closeListeners;
            const idx = list.indexOf(listener);
            if (idx >= 0) list.splice(idx, 1);
          },
        };
      }),
    };

    const pipe = createCapacitorBytePipe(plugin);
    expect(await pipe.listDevices()).toEqual([{ address: "AA:BB:CC:DD:EE:FF", name: "PM290-1234" }]);
    expect(await pipe.open({ address: "AA:BB:CC:DD:EE:FF" })).toEqual({ address: "AA:BB:CC:DD:EE:FF", name: "PM290-1234", mtu: 512 });
    expect(plugin.open).toHaveBeenCalledWith({ address: "AA:BB:CC:DD:EE:FF", channel: 1 });

    const payload = new Uint8Array([0x64, 0x12, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x9b]);
    await pipe.write(payload);
    expect(base64ToBytes(written[0])).toEqual(payload);

    const received: Uint8Array[] = [];
    const unsub = pipe.onData((bytes) => received.push(bytes));
    dataListeners.forEach((fn) => fn({ data: bytesToBase64(new Uint8Array([0x63, 0x00])) }));
    expect(received).toEqual([new Uint8Array([0x63, 0x00])]);

    unsub();
    dataListeners.forEach((fn) => fn({ data: bytesToBase64(new Uint8Array([0x63, 0x00])) }));
    expect(received).toHaveLength(1);

    const closedReasons: (string | undefined)[] = [];
    pipe.onClose?.((reason) => closedReasons.push(reason));
    closeListeners.forEach((fn) => fn({ reason: "link dropped" }));
    expect(closedReasons).toEqual(["link dropped"]);

    await pipe.close();
    expect(plugin.close).toHaveBeenCalledTimes(1);
  });
});

describe("createNativeConnection", () => {
  it("matches paired devices by bluetoothName and aliases", () => {
    const devices: PairedDevice[] = [
      { address: "00:11:22:33:44:55", name: "Headphones" },
      { address: "AA:BB:CC:DD:EE:01", name: "TYPONOS-99" },
      { address: "AA:BB:CC:DD:EE:02", name: "HP6-CWBU2510100825" },
    ];
    expect(matchPairedDevices(devices, getPrinter("pm290"))).toEqual([{ address: "AA:BB:CC:DD:EE:01", name: "TYPONOS-99" }]);
    expect(matchPairedDevices(devices, getPrinter("hp6"))).toEqual([{ address: "AA:BB:CC:DD:EE:02", name: "HP6-CWBU2510100825" }]);
  });

  it("runs a PM290 handshake and chunked TSPL print session through the byte pipe", async () => {
    const chunks: Uint8Array[] = [];
    let onDataCb: (bytes: Uint8Array) => void = () => {};
    let totalSent = 0;

    const pipe: BytePipe = {
      listDevices: async () => [{ address: "AA:BB:CC:DD:EE:01", name: "PM290" }],
      open: async ({ address }) => ({ address, name: "PM290", mtu: 512 }),
      write: async (bytes) => {
        chunks.push(bytes.slice());
        const text = new TextDecoder().decode(bytes);
        if (text === "CONFIG?\r\n") {
          queueMicrotask(() => onDataCb(new TextEncoder().encode("CONFIG 0123456789\r\n")));
          return;
        }
        totalSent += bytes.length;
        if (text.endsWith("ALLEND\r\n\r\n")) {
          queueMicrotask(() => onDataCb(new Uint8Array([0x63, 0x00])));
        }
      },
      onData: (fn) => {
        onDataCb = fn;
        return () => { onDataCb = () => {}; };
      },
      close: vi.fn(async () => {}),
    };

    const connection = createNativeConnection(pipe, { kit: fakeKit(), storage: memoryStorage() });
    await connection.print(sampleDesign("pm290"));

    expect(connection.getState().printer.status).toBe("connected");
    expect(connection.getState().printer.message).toBe("Printed");
    expect(chunks.length).toBeGreaterThan(2);
    // Every chunk sent to the byte pipe respects the 512-byte cap.
    expect(chunks.every((c) => c.length <= 512)).toBe(true);
    expect(totalSent).toBeGreaterThan(512);
  });

  it("runs an HP6-C handshake and print session through the byte pipe", async () => {
    let onDataCb: (bytes: Uint8Array) => void = () => {};
    let sentFrames = 0;

    const hp6Reply = (cmd: number, payload: number[]) =>
      new Uint8Array([0x64, cmd, 0x01, payload.length & 0xff, payload.length >> 8, ...payload, 0x00, 0x00, 0x34, 0x12, 0x9b]);

    const pipe: BytePipe = {
      listDevices: async () => [{ address: "AA:BB:CC:DD:EE:02", name: "HP6-C" }],
      open: async ({ address }) => ({ address, name: "HP6-C", mtu: 255 }),
      write: async (bytes) => {
        // Serial query handshake: 64 12 01 ...
        if (bytes.length === 10 && bytes[0] === 0x64 && bytes[1] === 0x12) {
          queueMicrotask(() => onDataCb(hp6Reply(0xf2, [0x48, 0x50, 0x36])));
          return;
        }
        sentFrames++;
        // End-of-job marker: 64 03 .. 03 00 03 01 20 03 ... 9b
        if (bytes.includes(0x03) && bytes.includes(0x20) && sentFrames > 5) {
          queueMicrotask(() => {
            onDataCb(hp6Reply(0xff, [0x00, 0x00, 0x08])); // printing
            setTimeout(() => onDataCb(hp6Reply(0xff, [0x00, 0x00, 0x00])), 5); // idle
          });
        }
      },
      onData: (fn) => {
        onDataCb = fn;
        return () => { onDataCb = () => {}; };
      },
      close: vi.fn(async () => {}),
    };

    const connection = createNativeConnection(pipe, { kit: fakeKit(), storage: memoryStorage() });
    await connection.print(sampleDesign("hp6"));

    expect(connection.getState().printer.status).toBe("connected");
    expect(connection.getState().printer.message).toBe("Printed");
  });

  it("uses pickDevice when multiple paired printers match", async () => {
    let onDataCb: (bytes: Uint8Array) => void = () => {};
    const opened: string[] = [];
    const pickDevice = vi.fn(async (devices: PairedDevice[]) => devices[1]);

    const pipe: BytePipe = {
      listDevices: async () => [
        { address: "AA:00:00:00:00:01", name: "PM290-Desk" },
        { address: "AA:00:00:00:00:02", name: "PM290-Bench" },
      ],
      open: async ({ address }) => {
        opened.push(address);
        return { address, mtu: 512 };
      },
      write: async () => {
        queueMicrotask(() => onDataCb(new TextEncoder().encode("CONFIG 0123456789\r\n")));
      },
      onData: (fn) => {
        onDataCb = fn;
        return () => {};
      },
      close: async () => {},
    };

    const storage = memoryStorage();
    const connection = createNativeConnection(pipe, { kit: fakeKit(), storage, pickDevice });
    await connection.connect("pm290");
    expect(pickDevice).toHaveBeenCalledTimes(1);
    expect(opened).toEqual(["AA:00:00:00:00:02"]);

    // Second connect remembers the chosen device without prompting again.
    await connection.connect("pm290");
    expect(pickDevice).toHaveBeenCalledTimes(1);
    expect(opened).toEqual(["AA:00:00:00:00:02", "AA:00:00:00:00:02"]);
  });
});
