// Console top bar: tool tabs, agent status/menu, printer picker, PM290 feed control,
// connection button, and responsive mobile overflow menu.
import { useEffect, useRef, useState } from "react";
import type { Design, PrinterId } from "inkless";
import type { ConnectionState, PairedPrinters } from "../shared/connection";
import { useCompact } from "../shared/hooks";
import { Logo } from "./controls";
import { PrinterPicker } from "./PrinterPicker";

export type Tool = "label" | "image" | "model" | "blueprint";

const TOOLS: { id: Tool; label: string }[] = [
  { id: "label", label: "Label" },
  { id: "image", label: "Image" },
  { id: "model", label: "Model" },
  { id: "blueprint", label: "Blueprint" },
];

export type TopBarProps = {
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
  onScanPrinters?: () => Promise<PairedPrinters>;
  onCopyAdapt: (prompt: string) => void;
  /** Copy the label for an agent (website) or hand it to the connected one (CLI). */
  onAgent: () => void;
  /** New ChatGPT and Claude chats that start from this label. */
  ask: { chatgpt: string; claude: string } | null;
};

export function TopBar({
  tool, onTool, state, design, showLive, onPrinter, feedMm, onFeed, onConnect, onCheckPrinter, onScanPrinters, onCopyAdapt, onAgent, ask,
}: TopBarProps) {
  const compact = useCompact();
  const { status, message } = state.printer;
  const session = state.session;
  const [more, setMore] = useState(false);
  const agentMenu = useRef<HTMLDetailsElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);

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
