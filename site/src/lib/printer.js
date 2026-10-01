// Binary-safe PM290 transport over Bluetooth Classic SPP through Web Serial.

import { SppStatusStream, parseStatusNotification } from "./spp-status.js";

export { parseStatusNotification };

export const SPP_SERVICE_CLASS_ID = 0x1101;
export const WRITE_CHUNK_BYTES = 512;
export const WRITE_PACE_MS = 3;

const CONFIG_QUERY = new TextEncoder().encode("CONFIG?\r\n");

export function isWebSerialSupported() {
  return typeof navigator !== "undefined" &&
    typeof navigator.serial?.requestPort === "function";
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortError(signal) {
  return signal?.reason instanceof Error ? signal.reason : new Error("printer: operation cancelled");
}

function waitBounded(promise, timeoutMs, label, signal) {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      callback(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error(`printer: ${label} timed out`)),
      Math.max(0, timeoutMs),
    );
    const onAbort = () => finish(reject, abortError(signal));
    signal?.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error),
    );
  });
}

function waitCancelable(promise, signal) {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function concatBytes(parts) {
  const normalized = parts.map((part) => part instanceof Uint8Array ? part : new Uint8Array(part));
  const output = new Uint8Array(normalized.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of normalized) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

export class Printer {
  constructor({
    openTimeoutMs = 10000,
    configTimeoutMs = 6000,
    completionTimeoutMs = 30000,
    cleanupTimeoutMs = 1000,
    paceMs = WRITE_PACE_MS,
  } = {}) {
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.readLoop = null;
    this.statusStream = null;
    this._ready = false;
    this._operation = null;
    this._sessionId = 0;
    this._openTimeoutMs = openTimeoutMs;
    this._configTimeoutMs = configTimeoutMs;
    this._completionTimeoutMs = completionTimeoutMs;
    this._cleanupTimeoutMs = cleanupTimeoutMs;
    this._paceMs = paceMs;
    this._connectionStatus = () => {};
    this._protocolStatus = () => {};
  }

  get connected() {
    return !!(
      this._ready &&
      this.port &&
      this.port.connected !== false &&
      this.port.readable &&
      this.port.writable
    );
  }

  get busy() {
    return this._operation !== null;
  }

  _beginOperation(name) {
    if (this.busy) throw new Error(`printer: busy (${this._operation.name})`);
    const operation = { name, controller: new AbortController() };
    this._operation = operation;
    return operation;
  }

  _endOperation(operation) {
    if (this._operation === operation) this._operation = null;
  }

  _assertSession(sessionId, port) {
    if (
      sessionId !== this._sessionId ||
      port !== this.port ||
      port.connected === false ||
      !port.readable ||
      !port.writable
    ) {
      throw new Error("printer: disconnected");
    }
  }

  async _read(sessionId, port, reader, stream, onDisconnect) {
    let failure = null;
    try {
      while (sessionId === this._sessionId) {
        const { value, done } = await reader.read();
        if (done) throw new Error("printer: serial input closed");
        if (value?.byteLength) {
          for (const event of stream.feed(value)) {
            if (event.type === "ack") this._protocolStatus(`printer ack: ${event.byteLength} bytes`);
            else if (event.type === "progress") this._protocolStatus("printer progress");
          }
        }
      }
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    } finally {
      try { reader.releaseLock(); } catch {}
      if (sessionId === this._sessionId) {
        const disconnectError = failure ?? new Error("printer: disconnected");
        this._operation?.controller.abort(disconnectError);
        const cleanupSessionId = ++this._sessionId;
        this._ready = false;
        this.reader = null;
        stream.fail(disconnectError);
        try {
          if (this.writer) {
            await waitBounded(
              this.writer.abort(disconnectError),
              this._cleanupTimeoutMs,
              "writer abort",
            );
          }
        } catch {}
        if (cleanupSessionId === this._sessionId) onDisconnect("disconnected");
        if (cleanupSessionId === this._sessionId || this.port !== port) {
          try { await waitBounded(port.close(), this._cleanupTimeoutMs, "port close"); } catch {}
        }
        if (cleanupSessionId === this._sessionId && this.port === port) this.port = null;
        if (cleanupSessionId === this._sessionId && this.statusStream === stream) {
          this.statusStream = null;
        }
      }
    }
  }

  async _write(bytes, sessionId, port, timeoutMs, signal) {
    this._assertSession(sessionId, port);
    const writer = port.writable.getWriter();
    this.writer = writer;
    let activeWrite = null;
    try {
      activeWrite = Promise.resolve(writer.write(bytes));
      await waitBounded(activeWrite, timeoutMs, "serial write", signal);
      activeWrite = null;
      this._assertSession(sessionId, port);
    } catch (error) {
      try {
        await waitBounded(writer.abort(error), this._cleanupTimeoutMs, "writer abort");
      } catch {}
      throw error;
    } finally {
      if (activeWrite) {
        activeWrite.catch(() => {}).then(async () => {
          try { writer.releaseLock(); } catch {}
          if (this.writer === writer) this.writer = null;
          if (this.port !== port) {
            try { await port.close(); } catch {}
          }
        });
      } else {
        if (this.writer === writer) this.writer = null;
        writer.releaseLock();
      }
    }
  }

  async _writeJob(bytes, sessionId, port, onStatus, deadline, signal) {
    this._assertSession(sessionId, port);
    const writer = port.writable.getWriter();
    this.writer = writer;
    let written = 0;
    let activeWrite = null;
    try {
      while (written < bytes.byteLength) {
        this._assertSession(sessionId, port);
        const count = Math.min(WRITE_CHUNK_BYTES, bytes.byteLength - written);
        activeWrite = Promise.resolve(
          writer.write(bytes.subarray(written, written + count)),
        );
        await waitBounded(
          activeWrite,
          deadline - Date.now(),
          "print completion",
          signal,
        );
        activeWrite = null;
        written += count;
        this._assertSession(sessionId, port);
        onStatus(`sending ${written}/${bytes.byteLength} bytes`);
        if (written < bytes.byteLength) {
          await waitBounded(
            sleep(this._paceMs),
            deadline - Date.now(),
            "print completion",
            signal,
          );
        }
      }
      return written;
    } catch (error) {
      try {
        await waitBounded(writer.abort(error), this._cleanupTimeoutMs, "writer abort");
      } catch {}
      throw error;
    } finally {
      if (activeWrite) {
        activeWrite.catch(() => {}).then(async () => {
          try { writer.releaseLock(); } catch {}
          if (this.writer === writer) this.writer = null;
          if (this.port !== port) {
            try { await port.close(); } catch {}
          }
        });
      } else {
        if (this.writer === writer) this.writer = null;
        writer.releaseLock();
      }
    }
  }

  async _teardown() {
    this._sessionId++;
    this._ready = false;
    const port = this.port;
    const reader = this.reader;
    const writer = this.writer;
    const readLoop = this.readLoop;
    const stream = this.statusStream;
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.readLoop = null;
    this.statusStream = null;
    stream?.fail(new Error("printer: disconnected"));
    try {
      if (writer) {
        await waitBounded(
          writer.abort(new Error("printer: disconnected")),
          this._cleanupTimeoutMs,
          "writer abort",
        );
      }
    } catch {}
    try {
      if (reader) await waitBounded(reader.cancel(), this._cleanupTimeoutMs, "reader cancel");
    } catch {}
    try {
      if (readLoop) await waitBounded(readLoop, this._cleanupTimeoutMs, "reader close");
    } catch {}
    try {
      if (port) await waitBounded(port.close(), this._cleanupTimeoutMs, "port close");
    } catch {}
  }

  /** @param {(msg: string) => void} [onStatus] */
  async connect(onStatus = () => {}) {
    const operation = this._beginOperation("connecting");
    let selectedPort = null;
    let sessionId = null;
    try {
      if (!isWebSerialSupported()) {
        throw new Error("Web Serial with Bluetooth Classic is not available in this browser");
      }
      await this._teardown();
      sessionId = ++this._sessionId;
      this._connectionStatus = onStatus;
      this._protocolStatus = onStatus;
      onStatus("requesting paired printer…");
      const choicePromise = navigator.serial.requestPort({
        filters: [{ bluetoothServiceClassId: SPP_SERVICE_CLASS_ID }],
      });
      try {
        selectedPort = await waitCancelable(choicePromise, operation.controller.signal);
      } catch (error) {
        choicePromise.then(async (latePort) => {
          if (this.port !== latePort) {
            try { await latePort.close(); } catch {}
          }
        }, () => {});
        throw error;
      }
      if (operation.controller.signal.aborted || sessionId !== this._sessionId) {
        throw abortError(operation.controller.signal);
      }
      this.port = selectedPort;
      onStatus("opening Bluetooth serial port…");
      const openPromise = selectedPort.open({ baudRate: 9600 });
      try {
        await waitBounded(
          openPromise,
          this._openTimeoutMs,
          "serial open",
          operation.controller.signal,
        );
      } catch (error) {
        // Web Serial has no open cancellation primitive. Close this exact stale
        // port if a late open eventually resolves.
        openPromise.then(async () => {
          if (this.port !== selectedPort) {
            try { await selectedPort.close(); } catch {}
          }
        }, () => {});
        throw error;
      }
      this._assertSession(sessionId, selectedPort);

      const stream = new SppStatusStream();
      const reader = selectedPort.readable.getReader();
      this.statusStream = stream;
      this.reader = reader;
      this.readLoop = this._read(sessionId, selectedPort, reader, stream, onStatus);

      onStatus("checking printer…");
      const mark = stream.mark();
      const configDeadline = Date.now() + this._configTimeoutMs;
      await this._write(
        CONFIG_QUERY,
        sessionId,
        selectedPort,
        configDeadline - Date.now(),
        operation.controller.signal,
      );
      await stream.waitFor("config", mark, Math.max(0, configDeadline - Date.now()));
      this._assertSession(sessionId, selectedPort);
      this._ready = true;
      onStatus("connected");
    } catch (error) {
      const ownsSession = sessionId === this._sessionId;
      const ownsPort = ownsSession && this.port === selectedPort;
      if (ownsSession) await this._teardown();
      if (selectedPort && !ownsPort && this.port !== selectedPort) {
        try {
          await waitBounded(selectedPort.close(), this._cleanupTimeoutMs, "port close");
        } catch {}
      }
      throw error;
    } finally {
      this._endOperation(operation);
    }
  }

  /** @param {(msg: string) => void} [onStatus] */
  async print(job, onStatus = () => {}) {
    const operation = this._beginOperation("printing");
    let started = false;
    let sessionId = null;
    let port = null;
    try {
      if (!this.connected) throw new Error("printer: not connected");
      this._protocolStatus = onStatus;
      const bytes = concatBytes([job?.header ?? [], job?.payload ?? [], job?.trailer ?? []]);
      if (bytes.byteLength === 0) throw new Error("printer: empty job");
      sessionId = this._sessionId;
      port = this.port;
      const stream = this.statusStream;
      const mark = stream.mark();
      const deadline = Date.now() + this._completionTimeoutMs;
      started = true;
      const written = await this._writeJob(
        bytes,
        sessionId,
        port,
        onStatus,
        deadline,
        operation.controller.signal,
      );
      if (written !== bytes.byteLength) throw new Error("printer: incomplete serial write");
      this._assertSession(sessionId, port);
      onStatus("waiting for printer…");
      await stream.waitFor("complete", mark, Math.max(0, deadline - Date.now()));
      this._assertSession(sessionId, port);
      onStatus("print complete");
      return true;
    } catch (error) {
      if (started && sessionId === this._sessionId && port === this.port) {
        await this._teardown();
      }
      throw error;
    } finally {
      this._protocolStatus = this._connectionStatus;
      this._endOperation(operation);
    }
  }

  async disconnect() {
    if (this._operation?.name === "disconnecting") return;
    this._operation?.controller.abort(new Error("printer: disconnected"));
    const operation = { name: "disconnecting", controller: new AbortController() };
    this._operation = operation;
    try {
      await this._teardown();
    } finally {
      this._endOperation(operation);
    }
  }
}
