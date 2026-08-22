// Web Bluetooth transport + Jieli RcspAuth handshake orchestration.
// DOM wiring (buttons, drag/drop, status UI) stays in the page — this module
// only knows GATT services, characteristics, and the wire protocol.

import { jieliAuthResponse } from "./jl-auth.js";
import { BYTES_PER_ROW } from "./raster.js";

export const SERVICE_ADVERTISED = 0xaf30;
export const SERVICE_AE00 = 0xae00;
export const CHAR_AE01 = 0xae01;
export const CHAR_AE02 = 0xae02;
export const SERVICE_FF00 = 0xff00;
export const CHAR_FF01 = 0xff01;
export const CHAR_FF02 = 0xff02;

export const ROW_PACE_MS = 8; // faster and only the first packet prints (see docs)
const PASS = new TextEncoder().encode("pass");

export function isWebBluetoothSupported() {
  return typeof navigator !== "undefined" && "bluetooth" in navigator;
}

function concatBytes(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dataViewToBytes(view) {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

// Queues characteristicvaluechanged notifications so handshake/print code can
// `await` the next frame instead of juggling event listeners inline.
class NotifyQueue {
  constructor(characteristic) {
    this.characteristic = characteristic;
    this.queue = [];
    this.waiters = [];
    this.onValue = (event) => {
      const value = dataViewToBytes(event.target.value).slice();
      if (this.waiters.length) this.waiters.shift()(value);
      else this.queue.push(value);
    };
  }

  async start() {
    this.characteristic.addEventListener("characteristicvaluechanged", this.onValue);
    await this.characteristic.startNotifications();
  }

  async stop() {
    try {
      await this.characteristic.stopNotifications();
    } catch {
      // device may already be gone — either way there is nothing left to tear down
    }
    this.characteristic.removeEventListener("characteristicvaluechanged", this.onValue);
  }

  next(timeoutMs = 8000) {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(wrapped);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error("printer: notification timed out"));
      }, timeoutMs);
      const wrapped = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      this.waiters.push(wrapped);
    });
  }
}

async function writeNoResponse(characteristic, bytes) {
  if (characteristic.writeValueWithoutResponse) {
    await characteristic.writeValueWithoutResponse(bytes);
  } else {
    await characteristic.writeValue(bytes);
  }
}

// f0 00 <big-endian len+2> after a BITMAP write; 63 00 marks print-complete.
export function parseStatusNotification(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0xf0 && bytes[1] === 0x00) {
    return { type: "ack", byteLength: (bytes[2] << 8) | bytes[3] };
  }
  if (bytes.length >= 2 && bytes[0] === 0x63 && bytes[1] === 0x00) {
    return { type: "complete" };
  }
  return { type: "unknown", bytes };
}

export class Printer {
  constructor() {
    this.device = null;
    this.server = null;
    this.ae01 = null;
    this.ff02 = null;
    this.ae02Queue = null;
    this.ff01Queue = null;
  }

  get connected() {
    return !!this.server && this.server.connected;
  }

  /** @param {(msg: string) => void} [onStatus] */
  async connect(onStatus = () => {}) {
    if (!isWebBluetoothSupported()) {
      throw new Error("Web Bluetooth is not available in this browser");
    }

    onStatus("requesting device…");
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [SERVICE_ADVERTISED] }],
      optionalServices: [SERVICE_AE00, SERVICE_FF00],
    });
    this.device.addEventListener("gattserverdisconnected", () => {
      onStatus("disconnected");
      this.server = null;
    });

    onStatus(`connecting to ${this.device.name || this.device.id}…`);
    this.server = await this.device.gatt.connect();

    const ae00 = await this.server.getPrimaryService(SERVICE_AE00);
    this.ae01 = await ae00.getCharacteristic(CHAR_AE01);
    const ae02 = await ae00.getCharacteristic(CHAR_AE02);
    this.ae02Queue = new NotifyQueue(ae02);
    await this.ae02Queue.start();

    onStatus("authenticating…");
    await this.authenticate();

    const ff00 = await this.server.getPrimaryService(SERVICE_FF00);
    this.ff02 = await ff00.getCharacteristic(CHAR_FF02);
    const ff01 = await ff00.getCharacteristic(CHAR_FF01);
    this.ff01Queue = new NotifyQueue(ff01);
    await this.ff01Queue.start();

    onStatus("connected");
  }

  async authenticate() {
    const random = crypto.getRandomValues(new Uint8Array(16));
    await writeNoResponse(this.ae01, concatBytes(Uint8Array.of(0x00), random));

    const step1 = await this.ae02Queue.next();
    if (step1[0] !== 0x01) {
      throw new Error(`auth: expected step 0x01, got 0x${(step1[0] ?? 0).toString(16)}`);
    }

    await writeNoResponse(this.ae01, concatBytes(Uint8Array.of(0x02), PASS));

    const step2 = await this.ae02Queue.next();
    if (step2[0] !== 0x00) {
      throw new Error(`auth: expected challenge 0x00, got 0x${(step2[0] ?? 0).toString(16)}`);
    }
    const challenge = step2.slice(1, 17);
    if (challenge.length !== 16) throw new Error("auth: challenge was not 16 bytes");

    const response = jieliAuthResponse(challenge);
    if (!(response instanceof Uint8Array) || response.length !== 16) {
      throw new Error("auth: jieliAuthResponse must return a 16-byte Uint8Array");
    }
    await writeNoResponse(this.ae01, concatBytes(Uint8Array.of(0x01), response));

    const step3 = await this.ae02Queue.next();
    if (step3[0] !== 0x02 || !bytesEqual(step3.slice(1, 5), PASS)) {
      throw new Error("auth: unlock rejected");
    }
  }

  /** @param {(msg: string) => void} [onStatus] */
  async print(job, onStatus = () => {}) {
    if (!this.connected || !this.ff02) throw new Error("printer: not connected");
    const { header, payload, trailer } = job;

    onStatus("sending job header…");
    await writeNoResponse(this.ff02, header);

    const total = Math.ceil(payload.length / BYTES_PER_ROW);
    for (let row = 0; row < total; row++) {
      const start = row * BYTES_PER_ROW;
      const chunk = payload.subarray(start, start + BYTES_PER_ROW);
      await writeNoResponse(this.ff02, chunk);
      await sleep(ROW_PACE_MS);
      if (row % 20 === 0 || row === total - 1) {
        onStatus(`printing row ${row + 1}/${total}`);
      }
    }

    onStatus("sending trailer…");
    await writeNoResponse(this.ff02, trailer);

    onStatus("waiting for printer…");
    const deadline = Date.now() + 15000;
    let sawComplete = false;
    while (!sawComplete) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let frame;
      try {
        frame = await this.ff01Queue.next(remaining);
      } catch {
        break;
      }
      const status = parseStatusNotification(frame);
      if (status.type === "ack") onStatus(`printer ack: ${status.byteLength} bytes`);
      else if (status.type === "complete") {
        onStatus("print complete");
        sawComplete = true;
      }
    }
    if (!sawComplete) onStatus("no print-complete notification seen — check the printer");
    return sawComplete;
  }

  async disconnect() {
    if (this.ae02Queue) await this.ae02Queue.stop();
    if (this.ff01Queue) await this.ff01Queue.stop();
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
    this.server = null;
  }
}
