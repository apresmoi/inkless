// @ts-check
// Windows: a paired serial printer gets an outgoing COM port. A PowerShell
// script (built into Windows) finds it and pipes bytes over stdio.
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { childTransport, pickAddress } from "./child.js";

const SCRIPT = fileURLToPath(new URL("../../../native/windows/spp.ps1", import.meta.url));
const POWERSHELL = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT];

/** Paired devices that have a serial port, as [{ address, name, port }]. */
export function windowsDevices() {
  const out = execFileSync("powershell.exe", [...POWERSHELL, "-List"], { encoding: "utf8", timeout: 30000, windowsHide: true });
  return JSON.parse(out.trim() || "[]");
}

/** @param {{ printer: any, address?: string, name?: string, launch?: (args: string[]) => any }} options */
export async function openWindowsTransport({ printer, address, name, launch }) {
  const target = address ?? pickAddress(windowsDevices(), { printer, name }, "pair it in Windows Bluetooth settings");
  const args = [...POWERSHELL, "-Address", target];
  const child = launch ? launch(args) : spawn("powershell.exe", args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  return childTransport(child, "serial port helper");
}
