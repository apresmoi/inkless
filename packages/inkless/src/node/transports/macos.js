// @ts-check
// macOS: IOBluetooth only works from a LaunchServices-launched app with a run
// loop, so a tiny background app holds the RFCOMM channel and pipes bytes to
// us over a private Unix socket. It exits when the socket closes.
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { framedTransport } from "../frames.js";

const CONNECT_TIMEOUT_MS = 60000; // the first run waits on the Bluetooth permission prompt
const OPEN_TIMEOUT_MS = 20000;

export function helperApp() {
  const app = process.env.INKLESS_MACOS_HELPER ??
    fileURLToPath(new URL("../../../native/macos/build/InklessBluetooth.app", import.meta.url));
  if (!existsSync(app)) throw new Error(`Bluetooth helper is missing at ${app}; run npm run build:macos`);
  return app;
}

/** Launch through LaunchServices; tests replace this with a plain process. */
function launchApp(args) {
  const child = spawn("/usr/bin/open", ["-W", "-n", "-g", helperApp(), "--args", ...args], { stdio: "ignore" });
  return child;
}

const withTimeout = (promise, ms, message) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms).unref())]);

/**
 * @param {{ printer?: any, address?: string, name?: string, list?: boolean, ble?: boolean, launch?: (args: string[]) => import("node:child_process").ChildProcess }} options
 */
export async function openMacTransport({ printer, address, name, list = false, ble = false, launch = launchApp }) {
  if (launch === launchApp) helperApp(); // fail before opening anything when the helper is missing
  // Unix socket paths are limited to ~104 bytes; /tmp keeps it short.
  const dir = await mkdtemp("/tmp/inkless-");
  const socketPath = join(dir, "bt.sock");
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(socketPath, () => resolve(undefined)));
  const args = ["--socket", socketPath, "--parent", String(process.pid)];
  if (ble) args.push("--ble");
  if (list) args.push("--list");
  else {
    args.push(...(address ? ["--address", address] : ["--name", name ?? printer.bluetoothName]));
    if (!ble) {
      if (printer.connect.requirePaired) args.push("--require-paired");
      if (printer.connect.openBasebandFirst) args.push("--open-baseband");
    }
  }
  const cleanup = async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  };
  let child;
  try {
    child = launch(args);
  } catch (error) {
    await cleanup();
    throw error;
  }
  let socket;
  try {
    socket = await withTimeout(
      new Promise((resolve) => server.once("connection", resolve)),
      CONNECT_TIMEOUT_MS,
      "the Bluetooth helper did not start; allow its Bluetooth permission and try again",
    );
  } catch (error) {
    child.kill();
    await cleanup();
    throw error;
  }
  const transport = framedTransport(socket, { label: "Bluetooth helper" });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const close = async () => {
    transport.quit();
    socket.end();
    await withTimeout(exited, 5000, "helper exit").catch(() => child.kill());
    await cleanup();
  };
  try {
    const info = await withTimeout(transport.ready, OPEN_TIMEOUT_MS, "the printer's Bluetooth channel did not open");
    if (info.mtu) transport.mtu = info.mtu;
    return { ...transport, info, close, mtu: transport.mtu };
  } catch (error) {
    await close();
    throw error;
  }
}
