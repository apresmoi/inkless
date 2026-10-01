import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Printer,
  SPP_SERVICE_CLASS_ID,
  WRITE_CHUNK_BYTES,
  isWebSerialSupported,
  parseStatusNotification,
} from "../src/lib/printer.js";
import { SppStatusStream } from "../src/lib/spp-status.js";

const encoder = new TextEncoder();
const CONFIG_QUERY = encoder.encode("CONFIG?\r\n");
const CONFIG_RESPONSE = Uint8Array.of(
  ...encoder.encode("CONFIG "),
  0x00, 0xcb, 0x00, 0x00, 0x01, 0x00, 0x00, 0x06, 0x02, 0x00,
  0x0d, 0x0a,
);
const COMPLETE = Uint8Array.of(0x63, 0x00);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

class MockPort {
  constructor({ onWrite = null, openGate = null, closeGate = null, abortGate = null } = {}) {
    this.connected = true;
    this.readable = null;
    this.writable = null;
    this.writes = [];
    this.openOptions = null;
    this.closeCount = 0;
    this.cancelCount = 0;
    this.abortCount = 0;
    this.readerLocks = 0;
    this.writerLocks = 0;
    this._onWrite = onWrite;
    this._openGate = openGate;
    this._closeGate = closeGate;
    this._abortGate = abortGate;
    this._reads = [];
    this._readWaiters = [];
  }

  async open(options) {
    this.openOptions = options;
    if (this._openGate) await this._openGate;
    this.connected = true;
    this._reads = [];
    this.readable = {
      getReader: () => {
        this.readerLocks++;
        let released = false;
        return {
          read: async () => {
            if (this._reads.length) return this._reads.shift();
            const item = deferred();
            this._readWaiters.push(item);
            return item.promise;
          },
          cancel: async () => {
            this.cancelCount++;
            this._finishReads();
          },
          releaseLock: () => {
            if (!released) {
              released = true;
              this.readerLocks--;
            }
          },
        };
      },
    };
    this.writable = {
      getWriter: () => {
        this.writerLocks++;
        let released = false;
        return {
          write: async (bytes) => {
            const copy = Uint8Array.from(bytes);
            this.writes.push(copy);
            await this._onWrite?.(copy, this.writes.length - 1, this);
          },
          abort: async () => {
            this.abortCount++;
            if (this._abortGate) await this._abortGate;
          },
          releaseLock: () => {
            if (!released) {
              released = true;
              this.writerLocks--;
            }
          },
        };
      },
    };
  }

  emit(bytes) {
    const item = { value: Uint8Array.from(bytes), done: false };
    const waiter = this._readWaiters.shift();
    if (waiter) waiter.resolve(item);
    else this._reads.push(item);
  }

  drop() {
    this.connected = false;
    this._finishReads();
  }

  _finishReads() {
    for (const waiter of this._readWaiters.splice(0)) waiter.resolve({ done: true });
    this._reads.push({ done: true });
  }

  async close() {
    this.closeCount++;
    this.connected = false;
    this._finishReads();
    if (this._closeGate) await this._closeGate;
    this.readable = null;
    this.writable = null;
  }
}

function isQuery(bytes) {
  return Buffer.from(bytes).equals(Buffer.from(CONFIG_QUERY));
}

function readyPort(options = {}) {
  const onJobWrite = options.onJobWrite;
  return new MockPort({
    ...options,
    onWrite: async (bytes, index, port) => {
      if (isQuery(bytes)) {
        if (options.configParts) {
          for (const part of options.configParts) port.emit(part);
        } else {
          port.emit(CONFIG_RESPONSE);
        }
        return;
      }
      await onJobWrite?.(bytes, index - 1, port);
    },
  });
}

async function withSerial(ports, run) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const requests = [];
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      serial: {
        async requestPort(options) {
          requests.push(options);
          const port = ports.shift();
          if (!port) throw new Error("no mock port");
          return await port;
        },
      },
    },
  });
  try {
    await run(requests);
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  }
}

function job(payloadLength = 1100) {
  return {
    header: Uint8Array.of(0x48, 0x00, 0x0a),
    payload: Uint8Array.from({ length: payloadLength }, (_, index) => index & 0xff),
    trailer: Uint8Array.of(0x1a, 0x0d, 0x54),
  };
}

function flatten(chunks) {
  return Uint8Array.from(chunks.flatMap((chunk) => [...chunk]));
}

test("support detection and request filter use standard Bluetooth SPP", async () => {
  assert.equal(isWebSerialSupported(), false);
  const port = readyPort();
  await withSerial([port], async (requests) => {
    assert.equal(isWebSerialSupported(), true);
    const printer = new Printer();
    await printer.connect();
    assert.deepEqual(requests, [{ filters: [{ bluetoothServiceClassId: SPP_SERVICE_CLASS_ID }] }]);
    assert.deepEqual(port.openOptions, { baudRate: 9600 });
    await printer.disconnect();
  });
});

test("status parser is split-safe and excludes completion bytes inside framed messages", async () => {
  const stream = new SppStatusStream();
  const start = stream.mark();
  const configWithCompletion = Uint8Array.from(CONFIG_RESPONSE);
  configWithCompletion[9] = 0x63;
  configWithCompletion[10] = 0x00;

  assert.deepEqual(stream.feed(Uint8Array.of(0xf0, 0x63)), []);
  assert.equal(stream.feed(Uint8Array.of(0x00, 0x10))[0].type, "ack");
  assert.deepEqual(stream.feed(Uint8Array.of(0x63, 0x20, 0x63)), []);
  assert.equal(stream.feed(Uint8Array.of(0x00, 0x09))[0].type, "progress");
  assert.deepEqual(stream.feed(configWithCompletion.subarray(0, 8)), []);
  assert.equal(stream.feed(configWithCompletion.subarray(8))[0].type, "config");
  await assert.rejects(stream.waitFor("complete", start, 5), /timed out/);

  assert.deepEqual(stream.feed(Uint8Array.of(0x63)), []);
  assert.equal(stream.feed(Uint8Array.of(0x00))[0].type, "complete");
});

test("single-notification compatibility parser recognizes status frames", () => {
  assert.deepEqual(parseStatusNotification(Uint8Array.of(0xf0, 0x00, 0x00, 0x10)), {
    type: "ack",
    byteLength: 16,
  });
  assert.deepEqual(parseStatusNotification(COMPLETE), { type: "complete" });
  assert.equal(parseStatusNotification(Uint8Array.of(0x01, 0x02)).type, "unknown");
});

test("connect is not ready until a complete split CONFIG response arrives", async () => {
  const configTail = deferred();
  const prefix = CONFIG_RESPONSE.subarray(0, 7);
  const port = new MockPort({
    onWrite: async (bytes, _index, target) => {
      if (!isQuery(bytes)) return;
      target.emit(prefix);
      await configTail.promise;
      target.emit(CONFIG_RESPONSE.subarray(7));
    },
  });
  await withSerial([port], async () => {
    const printer = new Printer();
    const connecting = printer.connect();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(printer.connected, false);
    assert.equal(printer.busy, true);
    configTail.resolve();
    await connecting;
    assert.equal(printer.connected, true);
    assert.equal(printer.busy, false);
    await printer.disconnect();
  });
});

test("failed readiness closes locks and permits a clean retry", async () => {
  const failed = new MockPort();
  const retried = readyPort();
  await withSerial([failed, retried], async () => {
    const printer = new Printer({ configTimeoutMs: 5 });
    await assert.rejects(printer.connect(), /config response timed out/);
    assert.equal(printer.connected, false);
    assert.equal(failed.readerLocks, 0);
    assert.equal(failed.writerLocks, 0);
    assert.ok(failed.closeCount >= 1);

    await printer.connect();
    assert.equal(printer.connected, true);
    await printer.disconnect();
  });
});

test("print preserves every job byte, chunks writes, and accepts early split completion", async () => {
  const input = job();
  const expected = flatten([input.header, input.payload, input.trailer]);
  let jobWrites = 0;
  const statuses = [];
  const port = readyPort({
    onJobWrite: async (_bytes, _index, target) => {
      jobWrites++;
      if (jobWrites === Math.ceil(expected.length / WRITE_CHUNK_BYTES)) {
        target.emit(Uint8Array.of(0xf0, 0x00, expected.length >> 8, expected.length & 0xff));
        target.emit(Uint8Array.of(0x63));
        target.emit(Uint8Array.of(0x00));
      }
    },
  });
  await withSerial([port], async () => {
    const printer = new Printer({ paceMs: 0 });
    await printer.connect();
    assert.equal(await printer.print(input, (message) => statuses.push(message)), true);
    const writes = port.writes.slice(1);
    assert.deepEqual(writes.map((part) => part.length), [512, 512, expected.length - 1024]);
    assert.deepEqual(flatten(writes), expected);
    assert.ok(statuses.some((message) => message.startsWith("printer ack:")));
    assert.equal(statuses.at(-1), "print complete");
    await printer.disconnect();
  });
});

test("print requires a fresh standalone completion after all writes", async () => {
  const port = readyPort({
    onJobWrite: async (_bytes, index, target) => {
      if (index === 0) {
        target.emit(Uint8Array.of(0xf0, 0x63, 0x00, 0x10));
        target.emit(Uint8Array.of(0x63, 0x20, 0x63, 0x00, 0x09));
      }
    },
  });
  await withSerial([port], async () => {
    const printer = new Printer({ completionTimeoutMs: 5, paceMs: 0 });
    await printer.connect();
    await assert.rejects(printer.print(job(8)), /complete response timed out/);
    assert.equal(printer.connected, false);
    assert.equal(port.readerLocks, 0);
    assert.equal(port.writerLocks, 0);
    assert.ok(port.closeCount >= 1);
  });
});

test("overlapping print and connect are rejected without another job write", async () => {
  const firstWrite = deferred();
  let jobWrites = 0;
  const port = readyPort({
    onJobWrite: async (_bytes, _index, target) => {
      jobWrites++;
      await firstWrite.promise;
      target.emit(COMPLETE);
    },
  });
  await withSerial([port], async () => {
    const printer = new Printer({ paceMs: 0 });
    await printer.connect();
    const printing = printer.print(job(8));
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(printer.print(job(8)), /busy \(printing\)/);
    await assert.rejects(printer.connect(), /busy \(printing\)/);
    assert.equal(jobWrites, 1);
    firstWrite.resolve();
    await printing;
    assert.equal(jobWrites, 1);
    await printer.disconnect();
  });
});

test("disconnect cancels a pending write and late settlement releases its lock", async () => {
  const writeGate = deferred();
  const writeStarted = deferred();
  const port = readyPort({
    onJobWrite: async () => {
      writeStarted.resolve();
      await writeGate.promise;
    },
  });
  await withSerial([port], async () => {
    const printer = new Printer({ cleanupTimeoutMs: 5, paceMs: 0 });
    await printer.connect();
    const printing = printer.print(job(8));
    await writeStarted.promise;
    await printer.disconnect();
    await assert.rejects(printing, /disconnected/);
    assert.equal(printer.connected, false);
    assert.equal(printer.busy, false);
    assert.equal(port.writes.length, 2, "only CONFIG and one job chunk may be written");
    writeGate.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(port.readerLocks, 0);
    assert.equal(port.writerLocks, 0);
  });
});

test("a timed-out late open is closed and cannot become ready", async () => {
  const openGate = deferred();
  const port = readyPort({ openGate: openGate.promise });
  await withSerial([port], async () => {
    const printer = new Printer({ openTimeoutMs: 5, cleanupTimeoutMs: 5 });
    await assert.rejects(printer.connect(), /serial open timed out/);
    assert.equal(printer.connected, false);
    assert.equal(printer.busy, false);
    openGate.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(printer.connected, false);
    assert.equal(port.readerLocks, 0);
    assert.equal(port.writerLocks, 0);
    assert.ok(port.closeCount >= 1);
  });
});

test("a cancelled chooser cannot open or tear down a newer connection", async () => {
  const firstChoice = deferred();
  const stalePort = readyPort();
  const currentPort = readyPort();
  await withSerial([firstChoice.promise, currentPort], async () => {
    const printer = new Printer({ cleanupTimeoutMs: 5 });
    const staleConnect = printer.connect();
    await new Promise((resolve) => setImmediate(resolve));
    await printer.disconnect();
    await assert.rejects(staleConnect, /disconnected/);
    await printer.connect();
    assert.equal(printer.connected, true);

    firstChoice.resolve(stalePort);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stalePort.openOptions, null);
    assert.ok(stalePort.closeCount >= 1);
    assert.equal(printer.connected, true);
    assert.equal(printer.port, currentPort);
    await printer.disconnect();
  });
});

test("the completion deadline includes serial writes", async () => {
  const writeGate = deferred();
  const port = readyPort({
    onJobWrite: async () => writeGate.promise,
  });
  await withSerial([port], async () => {
    const printer = new Printer({
      completionTimeoutMs: 5,
      cleanupTimeoutMs: 5,
      paceMs: 0,
    });
    await printer.connect();
    await assert.rejects(printer.print(job(8)), /print completion timed out/);
    assert.equal(printer.connected, false);
    assert.equal(printer.busy, false);
    writeGate.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(port.writerLocks, 0);
  });
});

test("serial input loss rejects an active print and releases the port", async () => {
  const writeStarted = deferred();
  const port = readyPort({
    onJobWrite: async () => writeStarted.resolve(),
  });
  await withSerial([port], async () => {
    const printer = new Printer({ completionTimeoutMs: 100, paceMs: 0 });
    await printer.connect();
    const printing = printer.print(job(8));
    await writeStarted.promise;
    port.drop();
    await assert.rejects(printing, /serial input closed|disconnected/);
    assert.equal(printer.connected, false);
    assert.equal(printer.busy, false);
    assert.equal(port.readerLocks, 0);
    assert.equal(port.writerLocks, 0);
  });
});

test("late cleanup from a dropped session cannot clear a replacement port", async () => {
  const closeGate = deferred();
  const dropped = readyPort({ closeGate: closeGate.promise });
  const replacement = readyPort();
  await withSerial([dropped, replacement], async () => {
    const printer = new Printer({ cleanupTimeoutMs: 5 });
    await printer.connect();
    dropped.drop();
    const reconnecting = printer.connect();
    await reconnecting;
    assert.equal(printer.connected, true);
    assert.equal(printer.port, replacement);
    closeGate.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(printer.connected, true);
    assert.equal(printer.port, replacement);
    await printer.disconnect();
  });
});

test("late dropped-session cleanup cannot notify or close a reused replacement port", async () => {
  const abortGate = deferred();
  const writeGate = deferred();
  const writeStarted = deferred();
  const oldStatuses = [];
  const currentStatuses = [];
  const reused = readyPort({
    abortGate: abortGate.promise,
    onJobWrite: async () => {
      writeStarted.resolve();
      await writeGate.promise;
    },
  });
  await withSerial([reused, reused], async () => {
    const printer = new Printer({ cleanupTimeoutMs: 5, paceMs: 0 });
    await printer.connect((message) => oldStatuses.push(message));
    const printing = printer.print(job(8));
    const printRejected = assert.rejects(printing, /serial input closed|disconnected/);
    await writeStarted.promise;
    reused.drop();
    await new Promise((resolve) => setImmediate(resolve));
    await printer.disconnect();
    await printer.connect((message) => currentStatuses.push(message));
    assert.equal(printer.connected, true);

    abortGate.resolve();
    writeGate.resolve();
    await printRejected;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(oldStatuses.includes("disconnected"), false);
    assert.equal(printer.connected, true);
    assert.equal(printer.port, reused);
    assert.equal(currentStatuses.at(-1), "connected");
    await printer.disconnect();
  });
});

test("disconnect is idempotent and unsupported browsers fail honestly", async () => {
  const printer = new Printer();
  await assert.rejects(printer.connect(), /Web Serial with Bluetooth Classic is not available/);
  await printer.disconnect();
  await printer.disconnect();
  assert.equal(printer.connected, false);
});
