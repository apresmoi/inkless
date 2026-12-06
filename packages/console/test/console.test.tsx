import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EXAMPLE_DESIGN, type Design } from "inkless";
import { InklessConsole } from "../src";
import type { Connection, ConnectionState } from "../src/connection";
import { createStore } from "../src/connections/store";

// jsdom has no canvas: the renderer is the design builder's and tested there.
vi.mock("inkless", async (load) => {
  const real = await load<typeof import("inkless")>();
  const blank = (design: Design, page: Design["pages"][number]) => {
    const { width, height } = real.pageDots(design, page);
    return { bits: new Uint8Array(width * height), width, height, ink: 0 };
  };
  return {
    ...real,
    renderPage: async (design: Design, i: number) => blank(real.normalizeDesign(design), real.normalizeDesign(design).pages[i]),
    renderDesign: async (design: Design) => real.normalizeDesign(design).pages.map((p) => blank(real.normalizeDesign(design), p)),
  };
});

function fakeConnection(extra: Partial<Connection> = {}, state: Partial<ConnectionState> = {}) {
  const store = createStore({ kind: "browser", printer: { id: "pm290", status: "disconnected" }, canPrint: true, ...state });
  const connection: Connection = {
    kind: "browser",
    getState: store.get,
    subscribe: store.subscribe,
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    print: vi.fn(async () => {}),
    ...extra,
  };
  return { connection, store };
}

// and paints nothing, quietly
HTMLCanvasElement.prototype.getContext = (() => null) as never;
// jsdom has no PointerEvent; without one, test pointer events carry no coordinates
globalThis.PointerEvent ??= MouseEvent as never;

const layers = () => within(screen.getByRole("listbox", { name: "Layers" }));
afterEach(cleanup);

describe("label designer", () => {
  it("adds text, edits it, nudges it, and undoes", async () => {
    const { container } = render(<InklessConsole connection={fakeConnection().connection} />);
    expect(layers().getAllByRole("option")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    expect(layers().getAllByRole("option")).toHaveLength(6);
    expect(layers().getByRole("option", { selected: true }).textContent).toContain("Text");

    fireEvent.change(screen.getByRole("textbox", { name: "Text" }), { target: { value: "BEANS" } });
    expect(layers().getByRole("option", { selected: true }).textContent).toContain("BEANS");

    const x = () => Number((within(container.querySelector(".side.right") as HTMLElement).getAllByRole("spinbutton")[0] as HTMLInputElement).value);
    const before = x();
    const main = container.querySelector(".label-main")!;
    fireEvent.keyDown(main, { key: "ArrowRight", shiftKey: true });
    expect(x()).toBeCloseTo(before + 5);

    fireEvent.keyDown(main, { key: "z", ctrlKey: true });
    expect(x()).toBeCloseTo(before);
    fireEvent.keyDown(main, { key: "z", ctrlKey: true });
    expect(layers().getByRole("option", { selected: true }).textContent).toContain("Text");
    fireEvent.keyDown(main, { key: "Delete" });
    expect(layers().getAllByRole("option")).toHaveLength(5);
  });

  it("moves an element by dragging and records one undo step", async () => {
    const { container } = render(<InklessConsole connection={fakeConnection().connection} />);
    const box = container.querySelector('[data-id="qr"]')!;
    fireEvent.pointerDown(box, { button: 0, clientX: 10, clientY: 10 });
    expect(screen.getByText("Selected · QR code")).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 13, clientY: 11 }));
      window.dispatchEvent(new MouseEvent("pointerup"));
    });
    // the mat is 0 px wide in jsdom, so 1 px = 1 mm
    const x = () => Number((within(container.querySelector(".side.right") as HTMLElement).getAllByRole("spinbutton")[0] as HTMLInputElement).value);
    expect(x()).toBeCloseTo(40);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(x()).toBeCloseTo(37);
  });

  it("switches printer and prints through the connection", async () => {
    const { connection } = fakeConnection();
    render(<InklessConsole connection={connection} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Printer" }), { target: { value: "hp6" } });
    expect(screen.getByRole("radio", { name: "36×12 (fixed)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    expect(connection.print).toHaveBeenCalledWith(expect.objectContaining({ printer: "hp6", size: { widthMm: 36, heightMm: 12 } }));
  });

  it("explains when this browser cannot print", () => {
    render(<InklessConsole connection={fakeConnection({}, { canPrint: false }).connection} />);
    expect((screen.getByRole("button", { name: "Print" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/npx inkless console/)).toBeTruthy();
  });
});

describe("agent session", () => {
  it("loads the agent's design, applies its pushes, sends edits and approves", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let remote!: (design: Design, rev: number) => void;
    const { connection, store } = fakeConnection({
      kind: "agent",
      loadDesign: vi.fn(async () => ({ ...EXAMPLE_DESIGN, title: "From the agent" })),
      pushDesign: vi.fn(async () => {}),
      onRemoteDesign: (fn) => { remote = fn; return () => {}; },
      sendMessage: vi.fn(async () => {}),
      approve: vi.fn(async () => {}),
    }, { kind: "agent", session: { rev: 1, status: "editing", messages: [{ id: "m1", from: "agent", text: "Made a label.", at: 1 }], agentName: "Claude Code", live: true } });
    render(<InklessConsole connection={connection} showAgentPanel />);
    expect(screen.getByText("Live with Claude Code")).toBeTruthy();
    expect(screen.getByText("Made a label.")).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Label name" }) as HTMLInputElement).value).toBe("From the agent"));

    fireEvent.click(layers().getByText("M3 SCREWS 12 MM"));
    act(() => remote({ ...EXAMPLE_DESIGN, title: "Agent changed it", pages: [{ ...EXAMPLE_DESIGN.pages[0], elements: EXAMPLE_DESIGN.pages[0].elements.map((el) => (el.id === "title" ? { ...el, x: 9 } : el)) }] }, 2));
    expect(layers().getByRole("option", { selected: true }).textContent).toContain("M3 SCREWS 12 MM");
    expect(screen.getByText("Claude Code · changed")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(connection.pushDesign).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "Text" }), { target: { value: "M4 SCREWS" } });
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(connection.pushDesign).toHaveBeenCalledTimes(1);
    expect(vi.mocked(connection.pushDesign!).mock.calls[0][0].pages[0].elements.find((el) => el.id === "title")).toMatchObject({ text: "M4 SCREWS", x: 9 });

    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Bigger date please" } });
    fireEvent.submit(screen.getByRole("textbox", { name: "Message" }));
    expect(connection.sendMessage).toHaveBeenCalledWith("Bigger date please");

    fireEvent.change(screen.getByRole("textbox", { name: "Text" }), { target: { value: "M5 SCREWS" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve & print" }));
    await waitFor(() => expect(connection.approve).toHaveBeenCalledWith({ print: true }));
    expect(vi.mocked(connection.pushDesign!).mock.lastCall![0].pages[0].elements[0]).toMatchObject({ text: "M5 SCREWS" });
    act(() => store.set({ session: { ...store.get().session!, status: "printing" } }));
    expect((screen.getByRole("button", { name: "Printing…" }) as HTMLButtonElement).disabled).toBe(true);
    vi.useRealTimers();
  });
});

describe("agent session start", () => {
  it("takes a streamed design that beats the first load as the starting point, without change tags", async () => {
    let remote!: (design: Design, rev: number) => void;
    let answer!: (design: Design) => void;
    const { connection } = fakeConnection({
      kind: "agent",
      loadDesign: () => new Promise((resolve) => { answer = resolve; }),
      pushDesign: vi.fn(async () => {}),
      onRemoteDesign: (fn) => { remote = fn; return () => {}; },
    });
    render(<InklessConsole connection={connection} showAgentPanel />);
    act(() => remote({ ...EXAMPLE_DESIGN, title: "Streamed", pages: [{ id: "p", elements: [] }] }, 4));
    await act(async () => answer({ ...EXAMPLE_DESIGN, title: "Loaded late" }));
    expect((screen.getByRole("textbox", { name: "Label name" }) as HTMLInputElement).value).toBe("Streamed");
    expect(screen.queryByText(/changed|added/)).toBeNull();
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("tools", () => {
  it("switches between the label, image and blueprint tools", async () => {
    const onToolChange = vi.fn();
    render(<InklessConsole connection={fakeConnection().connection} onToolChange={onToolChange} />);
    fireEvent.click(screen.getByRole("tab", { name: "Image" }));
    expect(onToolChange).toHaveBeenLastCalledWith("image");
    expect(screen.getByText("Drop a picture").closest("[hidden]")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Blueprint" }));
    expect(await screen.findByRole("button", { name: /^Print all \d+$/ }, { timeout: 4000 })).toBeTruthy();
    expect(screen.getAllByText("Assemble").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Edit the labels" }));
    expect(onToolChange).toHaveBeenLastCalledWith("label");
    expect(screen.getByRole("tab", { name: "Label" }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("printing some labels", () => {
  it("prints only the picked labels, then offers to print the ones a failure left", async () => {
    const three = { ...EXAMPLE_DESIGN, pages: [0, 1, 2].map((i) => ({ ...EXAMPLE_DESIGN.pages[0], id: `p${i}` })) };
    const printed: string[][] = [];
    let failNext = true;
    const { connection } = fakeConnection({
      print: vi.fn(async (design: Design) => {
        printed.push(design.pages.map((p) => p.id));
        if (failNext) { failNext = false; throw Object.assign(new Error("label 2: the printer went away"), { remaining: [1] }); }
      }),
    });
    render(<InklessConsole connection={connection} initialDesign={three} />);
    // every label shows as a ticked dot above the button, no clicking Print first
    const dots = () => within(screen.getByRole("group", { name: "Labels to print" }));
    expect(dots().getAllByRole("button").map((d) => d.getAttribute("aria-pressed"))).toEqual(["true", "true", "true"]);
    fireEvent.click(dots().getByRole("button", { name: "Label 3" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Print 2 of 3" })); });
    expect(printed[0]).toEqual(["p0", "p1"]);
    // label 2 failed: one click ticks just that one
    fireEvent.click(await screen.findByRole("button", { name: "Pick them" }));
    expect(dots().getAllByRole("button").map((d) => d.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    // the previews tick the same labels
    fireEvent.click(screen.getByRole("button", { name: "See them" }));
    const previews = await screen.findByRole("dialog", { name: "Labels to print" });
    expect((within(previews).getByRole("checkbox", { name: "Label 2" }) as HTMLInputElement).checked).toBe(true);
    expect((within(previews).getByRole("checkbox", { name: "Label 1" }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(previews).getByRole("button", { name: "Done" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Print 1 of 3" })); });
    expect(printed[1]).toEqual(["p1"]);
  });
});
