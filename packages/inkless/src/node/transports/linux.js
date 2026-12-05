// @ts-check
// Linux: Python's standard socket module speaks RFCOMM natively, so a small
// script pipes bytes over stdio. Pair the printer with bluetoothctl first.
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { framedTransport } from "../frames.js";

const SCRIPT = fileURLToPath(new URL("../../../native/linux/rfcomm.py", import.meta.url));

/** Paired devices from bluetoothctl, as [{ address, name }]. */
export function linuxDevices() {
  let out = "";
  try {
    out = execFileSync("bluetoothctl", ["devices", "Paired"], { encoding: "utf8", timeout: 5000 });
  } catch {
    throw new Error("bluetoothctl is not available; install BlueZ and pair the printer first");
  }
  return out.split("\n").map((line) => /^Device ([0-9A-F:]{17}) (.*)$/i.exec(line.trim()))
    .filter(Boolean).map((m) => ({ address: m[1], name: m[2] }));
}

/** @param {{ printer: any, address?: string, name?: string, channel?: number, launch?: (args: string[]) => any }} options */
export async function openLinuxTransport({ printer, address, name, channel = 1, launch }) {
  if (!address) {
    const wanted = (name ?? printer.bluetoothName).toLowerCase();
    const matches = linuxDevices().filter((d) => d.name.toLowerCase().includes(wanted));
    if (matches.length !== 1) {
      throw new Error(matches.length ? `several paired devices match ${wanted}; pass --address` : `no paired device matches ${wanted}; pair it with bluetoothctl or pass --address`);
    }
    address = matches[0].address;
  }
  const args = [SCRIPT, "--address", address, "--channel", String(channel)];
  const child = launch ? launch(args) : spawn("python3", args, { stdio: ["pipe", "pipe", "inherit"] });
  const stream = {
    write: (bytes) => child.stdin.write(bytes),
    on: (event, fn) => (event === "data" ? child.stdout.on("data", fn) : child.stdout.on(event, fn)),
  };
  const transport = framedTransport(stream, { label: "RFCOMM helper" });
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
