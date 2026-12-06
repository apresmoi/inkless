// The inkless console: label designer, image studio and blueprints over one
// connection (the CLI's agent server or Web Serial in the browser).
import { lazy, Suspense, useEffect, useReducer, useRef, useState } from "react";
import { EXAMPLE_DESIGN, askLinks, decodeShare, designFromArtwork, designFromJson, shareLink, encodeShare, fillFormat, getFormat, listFormats, normalizeDesign, readShareHash, renderDesign, type BuildDoc, type Design, type Element, type Format, type PrinterId, formatPageList, parsePageList } from "inkless";
import type { IncomingModel } from "./blueprint/BlueprintTool";
import type { BuiltModel } from "./model/ModelStudio";
import type { Connection, ConnectionState } from "./connection";
import { errorText } from "./connections/store";
import { useCompact, useConnectionState } from "./hooks";
import { browserKit, savePng } from "./kit";
import { historyReducer, startHistory, type History, type HistoryAction } from "./state/history";
import { addElement, fitElement, pageSize, retarget } from "./state/design";
import { LabelDesigner } from "./label/LabelDesigner";
import type { Mark } from "./label/LabelCanvas";
import { ImageStudio } from "./image/ImageStudio";
import { AgentPanel } from "./ui/AgentPanel";
import { PrintBar } from "./ui/PrintBar";
import { FormatGallery } from "./formats/FormatGallery";
import { FormatPanel } from "./formats/FormatPanel";
import { agentNote } from "./formats/handoff";
import { Logo } from "./ui/controls";
import { PrinterPicker } from "./ui/PrinterPicker";

export type Tool = "label" | "image" | "model" | "blueprint";
// three.js and the CSG engine only load when someone opens the model or blueprint tools.
const ModelStudio = lazy(() => import("./model/ModelStudio").then((m) => ({ default: m.ModelStudio })));
const BlueprintTool = lazy(() => import("./blueprint/BlueprintTool").then((m) => ({ default: m.BlueprintTool })));

const TOOLS: { id: Tool; label: string }[] = [
  { id: "label", label: "Label" },
  { id: "image", label: "Image" },
  { id: "model", label: "Model" },
  { id: "blueprint", label: "Blueprint" },
];

export type ConsoleProps = {
  connection: Connection;
  initialTool?: Tool;
  initialDesign?: Design;
  showAgentPanel?: boolean;
  onToolChange?: (tool: Tool) => void;
};

export function InklessConsole({ connection, initialTool = "label", initialDesign, showAgentPanel = false, onToolChange }: ConsoleProps) {
  const state = useConnectionState(connection);
  const [tool, setTool] = useState<Tool>(initialTool);
  const [visited, setVisited] = useState<Set<Tool>>(() => new Set([initialTool]));
  const [history, dispatch] = useReducer(historyReducer, initialDesign ?? EXAMPLE_DESIGN, (d) => startHistory(normalizeDesign(d)));
  const [selection, setSelection] = useState<string[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const [notice, setNotice] = useState<{ text: string; ok?: boolean } | null>(null);
  const [gallery, setGallery] = useState(false);
  const [saved, setSaved] = useState<Format[]>([]);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [sentModel, setSentModel] = useState<IncomingModel | null>(null);
  const [modelSeed, setModelSeed] = useState<BuildDoc | null>(null);
  const design = history.present;
  const page = Math.min(pageIndex, design.pages.length - 1);
  const agentName = state.session?.agentName || "Agent";

  const flush = useAgentSync(connection, history, dispatch, (remote) => {
    setMarks(changedElements(history.present, remote).map(({ id, added }) => ({ id, text: `${agentName} · ${added ? "added" : "changed"}` })));
  });

  useEffect(() => {
    if (!marks.length) return;
    const timer = setTimeout(() => setMarks([]), 5000);
    return () => clearTimeout(timer);
  }, [marks]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  function switchTool(next: Tool) {
    setTool(next);
    setVisited((seen) => new Set(seen).add(next));
    onToolChange?.(next);
  }

  /** Errors also land in the connection state; the notice covers the rest. */
  const attempt = (work: () => Promise<unknown>) => work().catch((error) => setNotice({ text: errorText(error) }));
  const done = (text: string) => setNotice({ text, ok: true });
  // After a failed print: which labels of which design did not come out.
  const [leftover, setLeftover] = useState<{ design: Design; pages: number[] } | null>(null);
  const leftoverFor = (target: Design) => (leftover?.design === target ? formatPageList(leftover.pages) : undefined);
  // Blank paper after each PM290 label, remembered in this browser; a design can set its own.
  const [feedMm, setFeedMm] = useState(readFeed);
  const changeFeed = (mm: number) => { setFeedMm(mm); try { localStorage.setItem(FEED_KEY, String(mm)); } catch { /* private mode: keep it for this visit */ } };
  const print = (target: Design, pages?: string) => attempt(async () => {
    const chosen = pages ? parsePageList(pages, target.pages.length) : target.pages.map((_, i) => i);
    const sent = target.printer === "pm290" && target.feedMm === undefined ? { ...target, feedMm } : target;
    setLeftover(null);
    try {
      await connection.print(chosen.length === target.pages.length ? sent : { ...sent, pages: chosen.map((i) => target.pages[i]) });
    } catch (error) {
      const rest = (error as { remaining?: number[] }).remaining;
      if (rest?.length && target.pages.length > 1) setLeftover({ design: target, pages: rest.map((j) => chosen[j]) });
      throw error;
    }
  });
  const save = (target: Design) =>
    attempt(async () => {
      const pages = await renderDesign(target, browserKit);
      const name = (target.title || "inkless").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "inkless";
      pages.forEach((p, i) => savePng(p, pages.length > 1 ? `${name}-${i + 1}` : name));
    });
  const set = (next: Design) => dispatch({ type: "set", design: next });

  function addToLabel(el: Element) {
    const fitted = fitElement(el, pageSize(design, design.pages[page]));
    set(addElement(design, page, fitted));
    setSelection([fitted.id]);
    switchTool("label");
  }

  function openLabels(next: Design) {
    set(next);
    setPageIndex(0);
    setSelection([]);
    setGallery(false);
    switchTool("label");
  }

  function sendToBlueprint(built: BuiltModel) {
    setSentModel({ ...built, rev: (sentModel?.rev ?? 0) + 1 });
    switchTool("blueprint");
  }

  function openModel(doc?: BuildDoc) {
    if (doc) setModelSeed(doc);
    switchTool("model");
  }

  const loadSaved = () => connection.savedFormats?.().then(setSaved).catch(() => {});
  useEffect(() => { loadSaved(); }, [connection]);

  /** A format on the printer asked for, or the one it was drawn for. */
  const startFrom = (format: Format, printer?: PrinterId) =>
    openLabels(fillFormat(format, {}, { printer: printer && format.printers.includes(printer) ? printer : format.printers[0] }));

  // The website opens links that carry a design (#d=...) or name a format (#format=...).
  useEffect(() => {
    if (connection.kind !== "browser" || typeof location === "undefined") return;
    const asked = readShareHash(location.hash);
    const printer = asked.printer === "hp6" || asked.printer === "pm290" ? asked.printer : undefined;
    if (asked.design) {
      attempt(async () => openLabels(normalizeDesign(await decodeShare(asked.design!))));
    } else if (asked.json) {
      attempt(async () => openLabels(normalizeDesign(designFromJson(asked.json!))));
    } else if (asked.text) {
      openLabels(designFromArtwork({ kind: "text", text: asked.text.replace(/\\n/g, "\n") }, { printer }));
    } else if (asked.format) {
      attempt(async () => {
        const format = getFormat(asked.format!) ?? (await connection.savedFormats?.())?.find((f) => f.id === asked.format);
        if (!format) throw new Error(`There is no format called ${asked.format}`);
        startFrom(format, printer);
      });
    }
  }, [connection]);

  const saveFormat = connection.saveFormat && (async (format: Format) => {
    const stored = await connection.saveFormat!(format);
    await loadSaved();
    done(`Saved the format ${stored.name}`);
  });

  const copy = (text: string, message: string) => attempt(async () => {
    await navigator.clipboard.writeText(text);
    done(message);
  });
  const copyLink = () => attempt(async () => {
    const link = `${location.href.split("#")[0]}#d=${await encodeShare(design)}`;
    await copy(link, "Link copied. It opens this label in the designer.");
  });

  const copyForAgent = () => copy(agentNote(design), "Copied the label and how to use it. Paste it to your agent.");
  const ask = useAskLinks(design);
  const handOff = () => attempt(async () => {
    await flush();
    await connection.sendMessage?.(`I am done with the label${design.format ? ` (format ${design.format.name})` : ""}. Take it from here.`);
  });

  const footer = showAgentPanel ? (
    <AgentPanel
      state={state}
      onSend={(text) => connection.sendMessage?.(text) ?? Promise.resolve()}
      onApprove={() => attempt(async () => { await flush(); await connection.approve?.({ print: true }); })}
      onSave={() => save(design)}
    />
  ) : (
    <PrintBar state={state} design={design} leftover={leftoverFor(design)} onPrint={(pages) => print(design, pages)} onSave={() => save(design)}>
      <div className="actions small handoff">
        <button type="button" className="btn small" onClick={copyLink}>Copy link</button>
      </div>
    </PrintBar>
  );

  return (
    <div className="inkless-console" data-tool={tool}>
      <TopBar
        tool={tool}
        onTool={switchTool}
        state={state}
        design={design}
        showLive={showAgentPanel}
        onPrinter={(printer) => set(retarget(design, printer).design)}
        feedMm={feedMm}
        onFeed={changeFeed}
        onConnect={() => attempt(() => connection.connect(design.printer))}
        onCheckPrinter={(printer) => attempt(() => connection.connect(printer))}
        onScanPrinters={connection.listPrinters ? () => connection.listPrinters!() : undefined}
        onCopyAdapt={(prompt) => copy(prompt, "Copied the printer onboarding prompt. Paste it to your agent.")}
        onAgent={showAgentPanel ? handOff : copyForAgent}
        ask={ask}
      />
      {visited.has("label") && (
        <div className="tool-pane" hidden={tool !== "label"}>
          <LabelDesigner
            history={history}
            dispatch={dispatch}
            pageIndex={page}
            setPageIndex={setPageIndex}
            selection={selection}
            setSelection={setSelection}
            marks={marks}
            footer={footer}
            start={<FormatPanel design={design} onChange={(next, key) => dispatch({ type: "set", design: next, key })} onBrowse={() => setGallery(true)} onSave={saveFormat} />}
          />
        </div>
      )}
      {visited.has("image") && (
        <div className="tool-pane" hidden={tool !== "image"}>
          <ImageStudio printer={design.printer} state={state} onUse={addToLabel} onPrint={print} onSave={save} />
        </div>
      )}
      {visited.has("model") && (
        <div className="tool-pane" hidden={tool !== "model"}>
          <Suspense fallback={null}>
            <ModelStudio
              printer={design.printer}
              initialDoc={modelSeed}
              onSendToBlueprint={sendToBlueprint}
              onNotice={(text, ok) => setNotice({ text, ok })}
            />
          </Suspense>
        </div>
      )}
      {visited.has("blueprint") && (
        <div className="tool-pane" hidden={tool !== "blueprint"}>
          <Suspense fallback={null}>
            <BlueprintTool
              printer={design.printer}
              state={state}
              incoming={sentModel}
              onPrint={print}
              leftoverFor={leftoverFor}
              onSave={save}
              onEdit={openLabels}
              onOpenModel={openModel}
            />
          </Suspense>
        </div>
      )}
      {gallery && (
        <div className="gallery-overlay" role="dialog" aria-label="Label formats">
          <FormatGallery
            formats={[...saved, ...listFormats()]}
            printer={design.printer}
            onPick={startFrom}
            header={(
              <div className="gallery-head">
                <div>
                  <h2>Start from a format</h2>
                  <p className="hint">Pick a layout, fill in its fields on the left, then move anything you like.</p>
                </div>
                <button type="button" className="btn small" onClick={() => setGallery(false)}>Close</button>
              </div>
            )}
          />
        </div>
      )}
      {notice && <div className={`toast${notice.ok ? " ok" : ""}`} role={notice.ok ? "status" : "alert"} onClick={() => setNotice(null)}>{notice.text}</div>}
    </div>
  );
}

/** ChatGPT and Claude links that hand over this label (as an inkless.sh link) and point at the skill. */
function useAskLinks(design: Design) {
  const [links, setLinks] = useState<{ chatgpt: string; claude: string } | null>(null);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      shareLink(design).then((link) => {
        if (alive) setLinks(askLinks(`Here is a label I made in inkless: ${link}\nRead https://inkless.sh/skill.md, then help me with it: changes, which printer to buy if I have none, and how to print it.`));
      }, () => {});
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [design]);
  return links;
}

const FEED_KEY = "inkless.feedMm";
/** The PM290's blank paper after each label: what this browser last chose, or 12 mm. */
function readFeed(): number {
  try {
    const mm = Number(localStorage.getItem(FEED_KEY) ?? "");
    if (localStorage.getItem(FEED_KEY) !== null && mm >= 0 && mm <= 50) return mm;
  } catch { /* storage blocked */ }
  return 12;
}

function TopBar({
  tool, onTool, state, design, showLive, onPrinter, feedMm, onFeed, onConnect, onCheckPrinter, onScanPrinters, onCopyAdapt, onAgent, ask,
}: {
  tool: Tool;
  onTool: (tool: Tool) => void;
  state: ConnectionState;
  design: Design;
  showLive: boolean;
  onPrinter: (printer: PrinterId) => void;
  feedMm: number;
  onFeed: (mm: number) => void;
  onConnect: () => void;
  onCheckPrinter: (printer: PrinterId) => void;
  onScanPrinters?: () => Promise<import("./connection").PairedPrinters>;
  onCopyAdapt: (prompt: string) => void;
  /** Copy the label for an agent (website) or hand it to the connected one (CLI). */
  onAgent: () => void;
  /** New ChatGPT and Claude chats that start from this label. */
  ask: { chatgpt: string; claude: string } | null;
}) {
  const compact = useCompact();
  const { status, message } = state.printer;
  const session = state.session;
  const [more, setMore] = useState(false);
  const agentMenu = useRef<HTMLDetailsElement>(null);
  const agentButton = (
    <button type="button" className="btn small agent-btn" onClick={() => { setMore(false); agentMenu.current?.removeAttribute("open"); onAgent(); }}
                    title={showLive ? "Send this label to your agent" : "Copy this label and how to use it, then paste it to your agent"}>
      {showLive ? "Send to agent" : "Copy for agent"}
    </button>
  );
  const askItems = ask && (
    <>
      <a className="btn small ask" href={ask.chatgpt} target="_blank" rel="noopener noreferrer">Ask ChatGPT</a>
      <a className="btn small ask" href={ask.claude} target="_blank" rel="noopener noreferrer">Ask Claude</a>
    </>
  );
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      const menu = agentMenu.current;
      if (menu?.open && !menu.contains(event.target as Node)) menu.removeAttribute("open");
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  useEffect(() => {
    if (!more) return;
    const away = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (!moreRef.current?.contains(target) && !target.closest?.(".more-btn")) setMore(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [more]);
  const statusText = {
    disconnected: state.kind === "agent" ? "Check printer" : "Connect",
    connecting: "Connecting…",
    connected: "Ready",
    printing: "Printing…",
    error: "Try again",
  }[status];
  return (
    <header className="topbar">
      <button type="button" className="logo-btn" aria-label="Back to the label designer" onClick={() => onTool("label")}>
        <Logo />
      </button>
      <nav className="tabs" role="tablist">
        {TOOLS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tool === t.id} className={`tab${tool === t.id ? " on" : ""}`} onClick={() => onTool(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>
      <div className="spacer" />
      {showLive && (
        <div className={`live${session?.live ? "" : " off"}`}>
          <b />
          {session?.live ? `Live with ${session.agentName || "your agent"}` : "Waiting for the console server"}
        </div>
      )}
      {/* On a phone these sit behind the ⋯ button; on a desk they are inline. */}
      <div className={`topbar-more${more ? " open" : ""}`} ref={moreRef}>
        {compact ? (
          <>
            {agentButton}
            {askItems}
          </>
        ) : (
          <details className="agent-menu" ref={agentMenu}>
            <summary className="btn small">Your agent</summary>
            <div className="agent-pop">
              {agentButton}
              {askItems}
            </div>
          </details>
        )}
        <PrinterPicker
          value={design.printer}
          heightMm={design.size.heightMm}
          state={state}
          onSelect={onPrinter}
          onCheck={onCheckPrinter}
          onScan={onScanPrinters}
          onCopyAdapt={onCopyAdapt}
        />
        {design.printer === "pm290" && (
          <label className="feed" title="Blank paper after each label, so its end clears the tear edge">
            <input type="number" min={0} max={50} step={1} value={feedMm} aria-label="Blank after each label, mm"
              onChange={(event) => { const mm = Number(event.target.value); if (event.target.value !== "" && mm >= 0 && mm <= 50) onFeed(mm); }} />
            <span>mm after</span>
          </label>
        )}
      </div>
      {state.canPrint && (
        <button type="button" className={`link-status ${status}`} title={message} onClick={onConnect} disabled={status === "connecting" || status === "printing"}>
          <b />
          {statusText}
        </button>
      )}
      <button type="button" className={`more-btn${more ? " on" : ""}`} aria-label="Printer and more" aria-expanded={more} onClick={() => setMore(!more)}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="10" r="1.6" /><circle cx="10" cy="10" r="1.6" /><circle cx="16" cy="10" r="1.6" /></svg>
      </button>
    </header>
  );
}

/**
 * Keep the design in step with the agent: load it, push human edits (debounced),
 * take the agent's pushes. Returns a flush for "approve" so the host prints
 * exactly what is on screen.
 */
function useAgentSync(connection: Connection, history: History, dispatch: (action: HistoryAction) => void, onRemote: (design: Design) => void) {
  const synced = useRef<Design>(history.present);
  const onRemoteRef = useRef(onRemote);
  onRemoteRef.current = onRemote;
  const design = history.present;

  useEffect(() => {
    // The first design to arrive, loaded or streamed, starts the session.
    let alive = true;
    let started = false;
    const start = (design: Design) => {
      started = true;
      synced.current = normalizeDesign(design);
      dispatch({ type: "reset", design: synced.current });
    };
    connection.loadDesign?.().then((loaded) => {
      if (alive && loaded && !started) start(loaded);
    }).catch(() => {});
    const stop = connection.onRemoteDesign?.((remote) => {
      if (!started) return start(remote);
      const next = normalizeDesign(remote);
      synced.current = next;
      onRemoteRef.current(next);
      dispatch({ type: "set", design: next });
    });
    return () => {
      alive = false;
      stop?.();
    };
  }, [connection, dispatch]);

  useEffect(() => {
    if (!connection.pushDesign || design === synced.current) return;
    const timer = setTimeout(() => {
      synced.current = design;
      connection.pushDesign!(design).catch(() => {});
    }, 300);
    return () => clearTimeout(timer);
  }, [connection, design]);

  return async () => {
    if (!connection.pushDesign || design === synced.current) return;
    synced.current = design;
    await connection.pushDesign(design);
  };
}

/** Elements the agent added or changed, by comparing every page. */
function changedElements(before: Design, after: Design) {
  const old = new Map(before.pages.flatMap((p) => p.elements).map((el) => [el.id, JSON.stringify(el)]));
  return after.pages
    .flatMap((p) => p.elements)
    .filter((el) => old.get(el.id) !== JSON.stringify(el))
    .map((el) => ({ id: el.id, added: !old.has(el.id) }));
}
