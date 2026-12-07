// @ts-check
// One print session over any byte transport (macOS helper, Linux helper, Web
// Serial): handshake, then the job in paced chunks, then the printer's own
// completion. A job is never retried automatically.

export const CHUNK_BYTES = 512;
export const PACE_MS = 3;
export const TIMEOUTS = { handshakeMs: 6000, completionMs: 30000 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @typedef {{ write(bytes: Uint8Array): Promise<void>, onData(listener: (bytes: Uint8Array) => void): void, mtu?: number }} Transport
 * @param {{ transport: Transport, printer: any, job?: Uint8Array, hello?: boolean, timeouts?: Partial<typeof TIMEOUTS>, onStatus?: (message: string) => void }} options
 *   hello: false skips the handshake, for the next label on a link that already
 *   answered. Right after a print the PM290 can be too busy to answer CONFIG?.
 */
export async function runSession({ transport, printer, job, hello = true, timeouts = {}, onStatus = () => {} }) {
  const limits = { ...TIMEOUTS, ...timeouts };
  const replies = printer.createReplies();
  let wake = () => {};
  transport.onData((bytes) => {
    replies.feed(bytes);
    wake();
  });
  const until = (predicate, ms, what) =>
    new Promise((resolve, reject) => {
      if (predicate()) return resolve(undefined);
      const timer = setTimeout(() => reject(new Error(`${printer.name}: ${what} timed out; nothing was retried`)), ms);
      wake = () => {
        if (!predicate()) return;
        clearTimeout(timer);
        wake = () => {};
        resolve(undefined);
      };
    });

  if (hello) {
    onStatus(`asking for the ${printer.handshakeName}`);
    await transport.write(printer.handshake);
    await until(() => replies.handshake, limits.handshakeMs, printer.handshakeName);
  }
  if (!job) return { handshake: true, bytesWritten: 0, completed: false };

  replies.arm();
  const chunk = Math.max(1, Math.min(CHUNK_BYTES, transport.mtu ?? CHUNK_BYTES));
  let written = 0;
  const finished = until(() => replies.done, limits.completionMs, "print completion");
  finished.catch(() => {}); // observed below; avoid an unhandled rejection while writing
  while (written < job.length) {
    const count = Math.min(chunk, job.length - written);
    await transport.write(job.subarray(written, written + count));
    written += count;
    onStatus(`sent ${written}/${job.length} bytes`);
    if (written < job.length) await sleep(PACE_MS);
  }
  onStatus("waiting for the printer to finish");
  await finished;
  return { handshake: true, bytesWritten: written, completed: true };
}
