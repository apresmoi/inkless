// Stands in for the Bluetooth helper in tests: connects to the CLI's socket
// (or uses stdio) and behaves like a PM290 on the far end.
import { connect } from "node:net";
import { encodeFrame, FrameDecoder } from "../src/node/frames.js";

const args = process.argv.slice(2);
const socketPath = args[args.indexOf("--socket") + 1];
const mode = process.env.FAKE_MODE ?? "ok";
const socket = connect(socketPath);
const decoder = new FrameDecoder();
let received = 0;
let tail = ""; // the last bytes seen, so an end marker split across writes still counts
const isBle = args.includes("--ble");
const mtu = isBle ? 127 : 300;
const send = (type, payload) => socket.write(encodeFrame(type, payload));
socket.on("connect", () => {
  if (args.includes("--list")) {
    send("L", JSON.stringify([{ name: "PM290", address: "aa:bb:cc:dd:ee:ff", connected: false }]));
    return socket.end();
  }
  if (isBle && (args.includes("--require-paired") || args.includes("--open-baseband"))) {
    return send("E", "BLE mode must not pass Classic pairing/baseband flags");
  }
  if (mode === "no-device") return send("E", "no paired Bluetooth device matches PM290");
  send("O", JSON.stringify({ mtu, name: "PM290", address: "aa:bb:cc:dd:ee:ff" }));
});
socket.on("data", (chunk) => {
  for (const { type, payload } of decoder.push(new Uint8Array(chunk))) {
    if (type === "Q") return socket.end();
    if (type !== "W") continue;
    if (payload.length > mtu) send("E", "write larger than the MTU");
    received += payload.length;
    send("A");
    const text = new TextDecoder().decode(payload);
    tail = (tail + text).slice(-16);
    if (text === "CONFIG?\r\n") send("D", Uint8Array.of(...new TextEncoder().encode("CONFIG "), 0, 0, 1, 0, 0, 6, 2, 0, 0, 0, 0x0d, 0x0a));
    else if (tail.endsWith("ALLEND\r\n\r\n") && mode === "ok") send("D", Uint8Array.of(0x63, 0x00));
  }
});
socket.on("close", () => process.exit(0));
