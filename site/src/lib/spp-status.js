const CONFIG_PREFIX = Uint8Array.of(0x43, 0x4f, 0x4e, 0x46, 0x49, 0x47, 0x20);
const CONFIG_LENGTH = 19;

function startsWith(bytes, prefix) {
  const count = Math.min(bytes.length, prefix.length);
  for (let i = 0; i < count; i++) if (bytes[i] !== prefix[i]) return false;
  return true;
}

/** Split-safe parser for the PM290's Classic SPP status stream. */
export class SppStatusStream {
  constructor() {
    this.pending = [];
    this.events = [];
    this.sequence = 0;
    this.waiters = [];
    this.failure = null;
  }

  mark() {
    return this.sequence;
  }

  feed(input) {
    const bytes = input instanceof Uint8Array
      ? input
      : new Uint8Array(input.buffer ?? input, input.byteOffset ?? 0, input.byteLength);
    const emitted = [];
    for (const byte of bytes) {
      this.pending.push(byte);
      this.#parse(emitted);
    }
    return emitted;
  }

  #parse(emitted) {
    while (this.pending.length) {
      const first = this.pending[0];
      if (first === 0xf0) {
        if (this.pending.length < 4) return;
        const frame = this.pending.splice(0, 4);
        this.#emit({ type: "ack", byteLength: (frame[2] << 8) | frame[3] }, emitted);
        continue;
      }
      if (first === 0x63) {
        if (this.pending.length < 2) return;
        if (this.pending[1] === 0x00) {
          this.pending.splice(0, 2);
          this.#emit({ type: "complete" }, emitted);
          continue;
        }
        if (this.pending[1] === 0x20) {
          if (this.pending.length < 5) return;
          const frame = this.pending.splice(0, 5);
          this.#emit({ type: "progress", bytes: Uint8Array.from(frame) }, emitted);
          continue;
        }
        this.pending.shift();
        continue;
      }
      if (first === CONFIG_PREFIX[0]) {
        if (!startsWith(this.pending, CONFIG_PREFIX)) {
          this.pending.shift();
          continue;
        }
        if (this.pending.length < CONFIG_PREFIX.length) return;
        if (this.pending.length < CONFIG_LENGTH) return;
        if (this.pending[17] === 0x0d && this.pending[18] === 0x0a) {
          const frame = this.pending.splice(0, CONFIG_LENGTH);
          this.#emit({ type: "config", bytes: Uint8Array.from(frame) }, emitted);
        } else {
          this.pending.shift();
        }
        continue;
      }
      this.pending.shift();
    }
  }

  #emit(event, emitted) {
    const sequenced = { ...event, sequence: ++this.sequence };
    this.events.push(sequenced);
    if (this.events.length > 256) this.events.shift();
    emitted.push(sequenced);
    for (const waiter of [...this.waiters]) {
      if (sequenced.sequence > waiter.after && sequenced.type === waiter.type) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(sequenced);
      }
    }
  }

  waitFor(type, after, timeoutMs) {
    const existing = this.events.find((event) => event.sequence > after && event.type === type);
    if (existing) return Promise.resolve(existing);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const waiter = { type, after, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error(`printer: ${type} response timed out`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  fail(error) {
    if (this.failure) return;
    this.failure = error instanceof Error ? error : new Error(String(error));
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(this.failure);
    }
  }
}

export function parseStatusNotification(bytes) {
  const stream = new SppStatusStream();
  const event = stream.feed(bytes)[0];
  if (!event) return { type: "unknown", bytes };
  const { sequence: _sequence, ...status } = event;
  return status;
}
