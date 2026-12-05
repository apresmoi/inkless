import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_DESIGN, type Design } from "inkless";
import { createAgentConnection } from "../src/connections/agent";

class FakeEventSource {
  static last: FakeEventSource;
  listeners: Record<string, ((event: { data: string }) => void)[]> = {};
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { FakeEventSource.last = this; }
  addEventListener(type: string, fn: (event: { data: string }) => void) { (this.listeners[type] ??= []).push(fn); }
  close() { this.closed = true; }
  emit(state: object) { this.listeners.state?.forEach((fn) => fn({ data: JSON.stringify(state) })); }
}

const printer = { id: "pm290", status: "disconnected" };
const server = (rev: number, design: Design | null, extra = {}) => ({ rev, design, messages: [], status: "editing", printer, agentName: "Claude Code", ...extra });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const titled = (title: string) => ({ ...EXAMPLE_DESIGN, title });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(() => vi.unstubAllGlobals());

describe("agent connection", () => {
  it("loads the design and opens the event stream with relative paths", async () => {
    fetchMock.mockResolvedValueOnce(json(server(3, titled("from agent"))));
    const c = createAgentConnection();
    const stop = c.subscribe(() => {});
    expect(FakeEventSource.last.url).toBe("/api/events");
    expect((await c.loadDesign!())?.title).toBe("from agent");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/state");
    FakeEventSource.last.onopen!();
    expect(c.getState().session).toMatchObject({ rev: 3, agentName: "Claude Code", live: true });
    stop();
    expect(FakeEventSource.last.closed).toBe(true);
  });

  it("pushes human edits and only reports designs the agent changed", async () => {
    const c = createAgentConnection("http://127.0.0.1:4380/");
    c.subscribe(() => {});
    const remote = vi.fn();
    c.onRemoteDesign!(remote);
    fetchMock.mockResolvedValueOnce(json({ rev: 5 }));
    await c.pushDesign!(titled("mine"));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:4380/api/design");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toMatchObject({ from: "human", design: { title: "mine" } });

    FakeEventSource.last.emit(server(4, titled("older")));
    FakeEventSource.last.emit(server(5, titled("mine")));
    FakeEventSource.last.emit(server(6, titled("mine"), { messages: [{ id: "1", from: "agent", text: "hi", at: 1 }] }));
    expect(remote).not.toHaveBeenCalled();
    expect(c.getState().session?.messages).toHaveLength(1);

    FakeEventSource.last.emit(server(7, titled("agent edit")));
    expect(remote).toHaveBeenCalledWith(expect.objectContaining({ title: "agent edit" }), 7);
  });

  it("ignores server states that arrive while a push is in flight", async () => {
    const c = createAgentConnection("");
    c.subscribe(() => {});
    const remote = vi.fn();
    c.onRemoteDesign!(remote);
    let answer!: (res: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const push = c.pushDesign!(titled("typing"));
    FakeEventSource.last.emit(server(8, titled("before my push")));
    answer(json({ rev: 9 }));
    await push;
    expect(remote).not.toHaveBeenCalled();
  });

  it("prints by approving and waits for the host to finish", async () => {
    const c = createAgentConnection("");
    c.subscribe(() => {});
    fetchMock.mockImplementation(async () => json({ rev: 1 }));
    let done = false;
    const printing = c.print(titled("print me")).then(() => { done = true; });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1][0]).toBe("/api/approve");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ print: true });
    FakeEventSource.last.emit(server(2, titled("print me"), { status: "printed" })); // left over: not this print
    await Promise.resolve();
    expect(done).toBe(false);
    FakeEventSource.last.emit(server(3, titled("print me"), { status: "printing" }));
    FakeEventSource.last.emit(server(4, titled("print me"), { status: "printed" }));
    await printing;
    expect(done).toBe(true);
  });

  it("reports a failed printer check", async () => {
    fetchMock.mockResolvedValueOnce(json({ ok: false, message: "PM290 is not paired" }));
    const c = createAgentConnection("");
    await expect(c.connect("pm290")).rejects.toThrow("PM290 is not paired");
    expect(c.getState().printer).toMatchObject({ status: "error", message: "PM290 is not paired" });
  });
});
