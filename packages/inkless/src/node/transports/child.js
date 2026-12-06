// @ts-check
// Linux and Windows run the Bluetooth link in a small helper process that pipes
// the printer's bytes over stdio in the shared frames; this is the CLI's side.
import { framedTransport } from "../frames.js";

/**
 * The address of the one paired device that matches the printer (or --name).
 * @param {{ address: string, name: string }[]} devices
 * @param {{ printer: any, address?: string, name?: string }} options
 * @param {string} howToPair
 */
export function pickAddress(devices, { printer, address, name }, howToPair) {
  if (address) return address;
  const wanted = (name ?? printer.bluetoothName).toLowerCase();
  const matches = devices.filter((d) => d.name.toLowerCase().includes(wanted));
  if (matches.length !== 1) {
    throw new Error(matches.length ? `several paired devices match ${wanted}; pass --address` : `no paired device matches ${wanted}; ${howToPair} or pass --address`);
  }
  return matches[0].address;
}

/**
 * Wait for the helper to open the link, then hand back the transport.
 * @param {import("node:child_process").ChildProcessWithoutNullStreams | any} child
 * @param {string} label
 */
export async function childTransport(child, label) {
  const stream = {
    write: (bytes) => child.stdin.write(bytes),
    on: (event, fn) => child.stdout.on(event, fn),
  };
  const transport = framedTransport(stream, { label });
  const close = async () => {
    transport.quit();
    child.stdin.end();
    await new Promise((resolve) => (child.exitCode !== null ? resolve(undefined) : child.once("exit", resolve)));
  };
  try {
    const info = await transport.ready;
    if (info.mtu) transport.mtu = info.mtu;
    return { ...transport, info, close, mtu: transport.mtu };
  } catch (error) {
    child.kill();
    throw error;
  }
}
