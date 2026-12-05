// @ts-check
import { openMacTransport } from "./macos.js";
import { openLinuxTransport, linuxDevices } from "./linux.js";

/** Open a byte transport to the printer on this platform. */
export function openTransport(options) {
  if (process.platform === "darwin") return openMacTransport(options);
  if (process.platform === "linux") return openLinuxTransport(options);
  throw new Error(`Bluetooth printing from ${process.platform} is not supported yet; use the website in Chrome`);
}

/** Paired Bluetooth devices: [{ address, name }]. */
export async function pairedDevices() {
  if (process.platform === "darwin") {
    const transport = await openMacTransport({ list: true });
    await transport.close();
    return transport.info.devices;
  }
  if (process.platform === "linux") return linuxDevices();
  return [];
}
