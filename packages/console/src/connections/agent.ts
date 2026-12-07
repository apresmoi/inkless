// Client of the `inkless console` server (see design/CONTRACT.md): the agent and
// the human share one design; the host prints it.
import type { Design, Format } from "inkless";
import type { ChatMessage, Connection, ConnectionState, SessionStatus } from "../shared/connection";
import { errorText } from "../shared/errors";
import { createStore } from "./store";

type ServerState = {
  rev: number;
  design: Design | null;
  messages: ChatMessage[];
  status: SessionStatus;
  printer: ConnectionState["printer"];
  agentName?: string;
};

/** baseUrl defaults to the page's own origin (relative paths): the server refuses writes from other origins. */
export function createAgentConnection(baseUrl = ""): Connection {
  const base = baseUrl.replace(/\/$/, "");
  const store = createStore({ kind: "agent", printer: { id: "pm290", status: "disconnected" }, canPrint: true });
  const remoteListeners = new Set<(design: Design, rev: number) => void>();
  let events: EventSource | null = null;
  // The design both sides last agreed on, and the revision it came with. A push
  // in flight hides older server states so they never undo the human's edit.
  let designJson = "";
  let designRev = -1;
  let pushing = 0;

  async function request(method: string, path: string, body?: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error((await res.text()) || `${method} ${path} failed (${res.status})`);
    return res.status === 204 ? null : res.json();
  }

  function apply(server: ServerState, live = store.get().session?.live ?? false) {
    store.set({
      printer: server.printer ?? store.get().printer,
      session: { rev: server.rev, status: server.status, messages: server.messages ?? [], agentName: server.agentName, live },
    });
    if (!server.design || pushing || server.rev <= designRev) return;
    designRev = server.rev;
    const json = JSON.stringify(server.design);
    if (json === designJson) return;
    designJson = json;
    remoteListeners.forEach((listener) => listener(server.design!, server.rev));
  }

  function setLive(live: boolean) {
    const session = store.get().session;
    if (session) store.set({ session: { ...session, live } });
  }

  function openEvents() {
    events = new EventSource(base + "/api/events");
    events.addEventListener("state", (event) => apply(JSON.parse((event as MessageEvent).data), true));
    events.onopen = () => setLive(true);
    events.onerror = () => setLive(false);
  }

  const connection: Connection = {
    kind: "agent",
    getState: store.get,
    subscribe(listener) {
      const stop = store.subscribe(listener);
      if (!events) openEvents();
      return () => {
        stop();
        if (store.size === 0) connection.disconnect();
      };
    },
    async connect(printerId) {
      store.setPrinter({ id: printerId, status: "connecting" });
      try {
        const { ok, message } = await request("POST", "/api/printer/check", { printer: printerId });
        store.setPrinter({ status: ok ? "connected" : "error", message });
        if (!ok) throw new Error(message);
      } catch (error) {
        store.setPrinter({ status: "error", message: errorText(error) });
        throw error;
      }
    },
    async disconnect() {
      events?.close();
      events = null;
    },
    async listPrinters() {
      const reply = await request("GET", "/api/printers");
      return {
        supported: reply?.paired?.supported ?? [],
        other: reply?.paired?.other ?? [],
        viaBridge: true,
        message: reply?.message,
      };
    },
    async loadDesign() {
      const server: ServerState = await request("GET", "/api/state");
      apply({ ...server, design: null });
      if (!server.design) return null;
      if (server.rev >= designRev) {
        designJson = JSON.stringify(server.design);
        designRev = server.rev;
      }
      return server.design;
    },
    async pushDesign(design) {
      const json = JSON.stringify(design);
      if (json === designJson) return;
      designJson = json;
      pushing++;
      try {
        const { rev } = await request("PUT", "/api/design", { design, from: "human" });
        designRev = Math.max(designRev, rev);
      } finally {
        pushing--;
      }
    },
    onRemoteDesign(listener) {
      remoteListeners.add(listener);
      return () => remoteListeners.delete(listener);
    },
    async sendMessage(text) {
      await request("POST", "/api/messages", { from: "human", text });
    },
    async approve({ print }) {
      await request("POST", "/api/approve", { print });
    },
    async savedFormats() {
      const { formats } = await request("GET", "/api/formats");
      return (formats as Format[]).filter((f) => f.saved);
    },
    async saveFormat(format) {
      return (await request("POST", "/api/formats", { format })).format;
    },
    async print(design) {
      await connection.pushDesign!(design);
      // A status left over from an earlier print must not settle this one.
      let started = false;
      const done = new Promise<void>((resolve, reject) => {
        const stop = store.subscribe(({ session, printer }) => {
          if (session?.status === "approved" || session?.status === "printing") started = true;
          if (!started) return;
          if (session?.status === "printed") resolve();
          else if (session?.status === "error") reject(new Error(printer.message || "The print failed"));
          else return;
          stop();
        });
      });
      await connection.approve!({ print: true });
      await done;
    },
  };
  return connection;
}
