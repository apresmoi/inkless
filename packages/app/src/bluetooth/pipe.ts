// Platform-agnostic Bluetooth byte-pipe interface.
// Android implements this over Classic Bluetooth SPP (RFCOMM channel 1).
// An iOS transport (External Accessory or BLE) can implement this same
// interface and drop straight into createNativeConnection.

export type PairedDevice = {
  address: string;
  name: string;
};

export type PipeOpenOptions = {
  /** Bluetooth MAC address (Android) or device identifier (iOS). */
  address: string;
  /** RFCOMM channel for Classic SPP, defaults to 1. */
  channel?: number;
};

export type PipeOpenResult = {
  address: string;
  name?: string;
  mtu?: number;
};

export interface BytePipe {
  /** Paired Bluetooth devices visible to the OS. */
  listDevices(): Promise<PairedDevice[]>;
  /** Open a raw byte stream to a paired device. */
  open(options: PipeOpenOptions): Promise<PipeOpenResult>;
  /** Write raw bytes to the open stream. */
  write(bytes: Uint8Array): Promise<void>;
  /** Subscribe to raw bytes arriving from the printer. Returns an unsubscribe fn. */
  onData(listener: (bytes: Uint8Array) => void): () => void;
  /** Subscribe to unexpected disconnect events. Returns an unsubscribe fn. */
  onClose?(listener: (reason?: string) => void): () => void;
  /** Close the open stream and release the printer. */
  close(): Promise<void>;
}

/** Encode arbitrary binary bytes as base64 for crossing the Capacitor bridge. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Decode base64 back to raw bytes. */
export function base64ToBytes(encoded: string): Uint8Array {
  if (!encoded) return new Uint8Array(0);
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
