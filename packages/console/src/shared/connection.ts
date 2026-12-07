// How the console reaches a printer, and (in the CLI) an agent.
// Two implementations, chosen by whoever mounts <InklessConsole>:
//   - agent:   the `inkless console` server on localhost (CLI). Prints through
//              the host's Bluetooth helper; syncs the design with the agent.
//   - browser: the public website. Prints over Web Serial Bluetooth; no agent.
// OWNER: console builder. The shape of these types is the contract; the site and
// the CLI server rely on it.
import type { Design, Format } from "inkless";

export type ChatMessage = { id: string; from: "agent" | "human" | "system"; text: string; at: number };

export type SessionStatus = "editing" | "approved" | "printing" | "printed" | "error";

export type ConnectionState = {
  kind: "agent" | "browser";
  /** printer link: browser = Web Serial port state; agent = host helper state */
  printer: { id: "pm290" | "hp6"; status: "disconnected" | "connecting" | "connected" | "printing" | "error"; message?: string };
  /** agent sessions only */
  session?: { rev: number; status: SessionStatus; messages: ChatMessage[]; agentName?: string; /** the event stream is open */ live?: boolean };
  /** browser only: false when Web Serial is missing (Safari, Firefox) */
  canPrint: boolean;
};

export type PairedPrinters = {
  supported: { id: "pm290" | "hp6"; name: string; address: string }[];
  other: { name: string; address: string }[];
  viaBridge?: boolean;
  message?: string;
};

export interface Connection {
  readonly kind: "agent" | "browser";
  getState(): ConnectionState;
  subscribe(listener: (state: ConnectionState) => void): () => void;
  /** Browser: asks for the paired printer (Web Serial port picker). Agent: asks the host to check it. */
  connect(printerId: "pm290" | "hp6"): Promise<void>;
  disconnect(): Promise<void>;
  /** Ask the host (or local inkless bridge) which Bluetooth printers are paired right now. */
  listPrinters?(): Promise<PairedPrinters>;
  /** Print every page of the design (already normalized). Resolves when the printer reports done. */
  print(design: Design): Promise<void>;
  /** Agent sessions: initial design pushed by the agent, if any. */
  loadDesign?(): Promise<Design | null>;
  /** Agent sessions: every human edit is pushed (debounced by the caller). */
  pushDesign?(design: Design): Promise<void>;
  /** Agent sessions: designs the agent pushes arrive here. */
  onRemoteDesign?(listener: (design: Design, rev: number) => void): () => void;
  sendMessage?(text: string): Promise<void>;
  /** Agent sessions: the human approves; with print=true the host prints it. */
  approve?(options: { print: boolean }): Promise<void>;
  /** Formats the person saved: the CLI keeps them in ~/.inkless/formats, the website in browser storage. */
  savedFormats?(): Promise<Format[]>;
  /** Save a format (from formatFromDesign); resolves with what was stored. */
  saveFormat?(format: Format): Promise<Format>;
}
