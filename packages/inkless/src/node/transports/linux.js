// @ts-check
// Linux: Python's standard socket module speaks RFCOMM natively, so a small
// script pipes bytes over stdio. Pair the printer with bluetoothctl first.
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { childTransport, pickAddress } from "./child.js";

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
  const target = address ?? pickAddress(linuxDevices(), { printer, name }, "pair it with bluetoothctl");
  const args = [SCRIPT, "--address", target, "--channel", String(channel)];
  const child = launch ? launch(args) : spawn("python3", args, { stdio: ["pipe", "pipe", "inherit"] });
  return childTransport(child, "RFCOMM helper");
}
