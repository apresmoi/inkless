// @ts-check
// Length-prefixed frames between the CLI and a Bluetooth helper:
// [type: 1 byte][length: uint32 big-endian][payload]. Helpers are byte pipes;
// every printer protocol decision lives in the shared core.
//   to helper:   W write bytes, Q quit
//   from helper: O opened (JSON {mtu, name, address}), A write acknowledged,
//                D bytes from the printer, L device list (JSON), E error text

export function encodeFrame(type, payload = new Uint8Array(0)) {
  const body = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  const out = new Uint8Array(5 + body.length);
  out[0] = type.charCodeAt(0);
  new DataView(out.buffer).setUint32(1, body.length);
  out.set(body, 5);
  return out;
}

/** Incremental decoder: feed chunks, get whole frames. */
export class FrameDecoder {
  constructor() {
    this.buffer = new Uint8Array(0);
  }

  /** @returns {{ type: string, payload: Uint8Array }[]} */
  push(chunk) {
    const joined = new Uint8Array(this.buffer.length + chunk.length);
    joined.set(this.buffer);
    joined.set(chunk, this.buffer.length);
    const frames = [];
    let at = 0;
    while (joined.length - at >= 5) {
      const length = new DataView(joined.buffer, joined.byteOffset + at + 1, 4).getUint32(0);
      if (joined.length - at - 5 < length) break;
      frames.push({ type: String.fromCharCode(joined[at]), payload: joined.slice(at + 5, at + 5 + length) });
      at += 5 + length;
    }
    this.buffer = joined.slice(at);
    return frames;
  }
}

/**
 * Wrap a duplex byte stream that speaks frames into a core Transport.
 * @param {{ write(bytes: Uint8Array): void, on(event: string, fn: Function): void }} stream
 */
export function framedTransport(stream, { label = "helper" } = {}) {
  const decoder = new FrameDecoder();
  let listener = (_bytes) => {};
  let failure = null;
  const acks = [];
  let opened;
  let openedReject;
  const ready = new Promise((resolve, reject) => {
    opened = resolve;
    openedReject = reject;
  });
  const fail = (error) => {
    if (failure) return;
    failure = error;
    openedReject(error);
    for (const ack of acks.splice(0)) ack.reject(error);
  };
  stream.on("data", (chunk) => {
    for (const { type, payload } of decoder.push(new Uint8Array(chunk))) {
      const text = () => new TextDecoder().decode(payload);
      if (type === "O") opened(JSON.parse(text()));
      else if (type === "L") opened({ devices: JSON.parse(text()) });
      else if (type === "A") acks.shift()?.resolve();
      else if (type === "D") listener(payload);
      else if (type === "E") fail(new Error(text()));
    }
  });
  const closed = () => fail(new Error(`${label} closed the connection`));
  stream.on("end", closed);
  stream.on("close", closed);
  stream.on("error", (error) => fail(error));

  return {
    ready,
    mtu: 512,
    onData: (fn) => (listener = fn),
    write(bytes) {
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => {
        acks.push({ resolve, reject });
        stream.write(encodeFrame("W", bytes));
      });
    },
    quit() {
      if (!failure) stream.write(encodeFrame("Q"));
    },
  };
}
