// @ts-check
import { openMacTransport } from "./macos.js";
import { openLinuxTransport, linuxDevices } from "./linux.js";
import { openWindowsTransport, windowsDevices } from "./windows.js";

/** Open a byte transport to the printer on this platform. */
export function openTransport(options) {
  if (process.platform === "darwin") {
    const ble = options?.ble ?? (Boolean(options?.printer?.connect?.preferBleOnMac) && !options?.address);
    return openMacTransport({ ...options, ble });
  }
  if (options?.ble) throw new Error("--ble is only supported on macOS; drop --ble for Classic SPP");
  if (process.platform === "linux") return openLinuxTransport(options);
  if (process.platform === "win32") return openWindowsTransport(options);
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
  if (process.platform === "win32") return windowsDevices();
  return [];
}
