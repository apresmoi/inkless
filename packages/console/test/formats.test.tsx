import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { encodeShare, fillFormat, getFormat, type Design } from "inkless";
import { InklessConsole, createBrowserConnection } from "../src";
import { createAgentConnection } from "../src/connections/agent";
import type { Connection } from "../src/shared/connection";
import { createStore } from "../src/connections/store";
import { agentNote } from "../src/formats/handoff";

// jsdom has no canvas: pages render blank, the layout and data are what is tested here.
vi.mock("inkless", async (load) => {
  const real = await load<typeof import("inkless")>();
  const blank = (design: Design, i: number) => {
    const doc = real.normalizeDesign(design);
    const { width, height } = real.pageDots(doc, doc.pages[i]);
    return { bits: new Uint8Array(width * height), width, height, ink: 0 };
  };
  return {
    ...real,
    renderPage: async (design: Design, i: number) => blank(design, i),
    renderDesign: async (design: Design) => real.normalizeDesign(design).pages.map((_, i) => blank(design, i)),
  };
});
HTMLCanvasElement.prototype.getContext = (() => null) as never;

/** A browser connection over an in-memory storage, without Web Serial. */
function memoryStorage() {
  const items = new Map<string, string>();
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), items } as unknown as Storage & { items: Map<string, string> };
}

const layers = () => within(screen.getByRole("listbox", { name: "Layers" }));
const gallery = () => within(screen.getByRole("dialog", { name: "Label formats" }));

beforeEach(() => { location.hash = ""; });
afterEach(cleanup);

describe("label formats in the console", () => {
  it("opens the gallery, filters by printer, starts from a format and fills its fields", async () => {
    render(<InklessConsole connection={createBrowserConnection(undefined, undefined, memoryStorage())} />);
    fireEvent.click(screen.getByRole("button", { name: "Browse formats" }));
    expect(gallery().getByRole("button", { name: "Use Parts bin" })).toBeTruthy();
    fireEvent.click(gallery().getByRole("radio", { name: "HP6-C" }));
    expect(gallery().queryByRole("button", { name: "Use Parts bin" })).toBeNull();
    fireEvent.click(gallery().getByRole("button", { name: "Use Cable flag" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Printer" }).getAttribute("data-printer")).toBe("hp6");
    expect(screen.getByText("Format · Cable flag")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "SWITCH" } });
    expect(layers().getAllByRole("option").filter((o) => o.textContent?.includes("SWITCH"))).toHaveLength(2);
  });

  it("saves the label as a format in browser storage and lists it as yours", async () => {
    const storage = memoryStorage();
    render(<InklessConsole connection={createBrowserConnection(undefined, undefined, storage)} />);
    fireEvent.click(screen.getByRole("button", { name: "Browse formats" }));
    fireEvent.click(gallery().getByRole("button", { name: "Use Asset tag" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Owner" }), { target: { value: "MAKERSPACE" } });
    fireEvent.click(screen.getByRole("button", { name: "Save as format" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Format name" }), { target: { value: "Makerspace tag" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save format" })); });

    const stored = JSON.parse(storage.items.get("inkless.formats")!);
    expect(stored[0]).toMatchObject({ id: "makerspace-tag", name: "Makerspace tag", saved: true });
    expect(stored[0].fields.find((f: { key: string }) => f.key === "owner").example).toBe("MAKERSPACE");
    expect(screen.getByRole("status").textContent).toContain("Saved the format Makerspace tag");

    fireEvent.click(screen.getByRole("button", { name: "Browse formats" }));
    expect(gallery().getByText("Your formats")).toBeTruthy();
    expect(gallery().getByRole("button", { name: "Use Makerspace tag" })).toBeTruthy();
  });

  it("opens a share link and a format link from the address", async () => {
    const shared = fillFormat(getFormat("storage-box")!, { room: "ATTIC" });
    location.hash = `#d=${await encodeShare(shared)}`;
    render(<InklessConsole connection={createBrowserConnection(undefined, undefined, memoryStorage())} />);
    await waitFor(() => expect(layers().getAllByRole("option").some((o) => o.textContent?.includes("ATTIC"))).toBe(true));
    cleanup();

    location.hash = "#format=file-folder&printer=hp6";
    render(<InklessConsole connection={createBrowserConnection(undefined, undefined, memoryStorage())} />);
    await waitFor(() => expect(screen.getByText("Format · File folder")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Printer" }).getAttribute("data-printer")).toBe("hp6");
  });

  it("opens links an assistant writes by hand: plain JSON and just words", async () => {
    const design = { version: 1, printer: "pm290", size: { widthMm: 48, heightMm: 30 }, pages: [{ elements: [{ id: "t", type: "text", text: "PANTRY JAR", x: 2, y: 2, w: 44, h: 10 }] }] };
    location.hash = `#j=${encodeURIComponent(JSON.stringify(design))}`;
    render(<InklessConsole connection={createBrowserConnection(undefined, undefined, memoryStorage())} />);
    await waitFor(() => expect(layers().getAllByRole("option").some((o) => o.textContent?.includes("PANTRY JAR"))).toBe(true));
    cleanup();

    location.hash = "#text=CABLE%2004&printer=hp6";
    render(<InklessConsole connection={createBrowserConnection(undefined, undefined, memoryStorage())} />);
    await waitFor(() => expect(layers().getAllByRole("option").some((o) => o.textContent?.includes("CABLE 04"))).toBe(true));
    expect(screen.getByRole("button", { name: "Printer" }).getAttribute("data-printer")).toBe("hp6");
  });

  it("copies the design with instructions, and a link that holds it", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<InklessConsole connection={createBrowserConnection(undefined, undefined, memoryStorage())} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy for agent" })); });
    expect(writeText.mock.calls[0][0]).toContain("npx inkless preview label.json");
    expect(writeText.mock.calls[0][0]).toContain('"version": 1');
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy link" })); });
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText.mock.calls[1][0]).toMatch(/#d=[A-Za-z0-9_-]+$/);
  });

  it("sends the label to the agent: the latest design first, then a message", async () => {
    const calls: string[] = [];
    const store = createStore({ kind: "agent", printer: { id: "pm290", status: "disconnected" }, canPrint: true, session: { rev: 1, status: "editing", messages: [], agentName: "Claude" } });
    const connection: Connection = {
      kind: "agent", getState: store.get, subscribe: store.subscribe,
      connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), print: vi.fn(async () => {}),
      pushDesign: vi.fn(async () => { calls.push("design"); }),
      sendMessage: vi.fn(async (text: string) => { calls.push(text); }),
    };
    render(<InklessConsole connection={connection} showAgentPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send to agent" })); });
    expect(calls).toEqual(["design", "I am done with the label. Take it from here."]);
  });

  it("says where a filled design came from in the note for the agent", () => {
    expect(agentNote(fillFormat(getFormat("wifi-qr")!))).toContain('filled from the "wifi-qr" format');
  });
});

describe("agent connection formats", () => {
  it("lists only saved formats and posts new ones", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "POST"
      ? { format: { id: "x" }, rev: 3 }
      : { formats: [{ id: "parts-bin" }, { id: "mine", saved: true }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const connection = createAgentConnection("http://127.0.0.1:4380");
    expect((await connection.savedFormats!()).map((f) => f.id)).toEqual(["mine"]);
    expect((await connection.saveFormat!({ id: "x" } as never)).id).toBe("x");
    expect(JSON.parse(fetchMock.mock.calls[1][1]!.body as string)).toEqual({ format: { id: "x" } });
    vi.unstubAllGlobals();
  });
});
