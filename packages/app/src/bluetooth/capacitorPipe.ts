// Capacitor plugin adapter implementing BytePipe.
// Moves base64-encoded raw bytes between JS and native (Android SPP, or future iOS).
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { base64ToBytes, bytesToBase64, type BytePipe, type PairedDevice, type PipeOpenOptions, type PipeOpenResult } from "./pipe";

export interface InklessBluetoothPlugin {
  listDevices(): Promise<{ devices: PairedDevice[] }>;
  open(options: PipeOpenOptions): Promise<PipeOpenResult>;
  write(options: { data: string }): Promise<void>;
  close(): Promise<void>;
  addListener(eventName: "data", listener: (event: { data: string }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: "closed", listener: (event: { reason?: string }) => void): Promise<PluginListenerHandle>;
}

const defaultPlugin = registerPlugin<InklessBluetoothPlugin>("InklessBluetooth");

export function createCapacitorBytePipe(plugin: InklessBluetoothPlugin = defaultPlugin): BytePipe {
  return {
    async listDevices() {
      const { devices } = await plugin.listDevices();
      return devices ?? [];
    },
    async open(options) {
      return plugin.open({ address: options.address, channel: options.channel ?? 1 });
    },
    async write(bytes) {
      await plugin.write({ data: bytesToBase64(bytes) });
    },
    onData(listener) {
      let active = true;
      const pending = plugin.addListener("data", ({ data }) => {
        if (!active) return;
        const bytes = base64ToBytes(data);
        if (bytes.byteLength) listener(bytes);
      });
      return () => {
        active = false;
        pending.then((handle) => handle.remove()).catch(() => {});
      };
    },
    onClose(listener) {
      let active = true;
      const pending = plugin.addListener("closed", ({ reason }) => {
        if (active) listener(reason);
      });
      return () => {
        active = false;
        pending.then((handle) => handle.remove()).catch(() => {});
      };
    },
    async close() {
      await plugin.close();
    },
  };
}
