// Chat with the agent that opened the console, and the approve button.
import { useEffect, useRef, useState } from "react";
import type { ConnectionState } from "../connection";

export function AgentPanel({
  state, onSend, onHandOff, onApprove, onSave,
}: {
  state: ConnectionState;
  onSend: (text: string) => Promise<void>;
  /** hand the label back to the agent, with the typed text if any */
  onHandOff: (text: string) => void;
  onApprove: () => void;
  onSave: () => void;
}) {
  const [text, setText] = useState("");
  const threadRef = useRef<HTMLDivElement>(null);
  const session = state.session;
  const agent = session?.agentName || "your agent";
  const messages = session?.messages ?? [];
  const busy = session?.status === "approved" || session?.status === "printing";

  useEffect(() => {
    // after layout settles, so the newest message is in view
    const frame = requestAnimationFrame(() => {
      const el = threadRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [messages.length]);

  async function send() {
    const message = text.trim();
    if (!message) return;
    setText("");
    await onSend(message).catch(() => setText(message));
  }

  return (
    <div className="agent-panel">
      <h4>With {agent}</h4>
      <div className="thread" ref={threadRef} aria-live="polite">
        {messages.length === 0 && <p className="hint">Messages from {agent} show up here.</p>}
        {messages.map((m) =>
          m.from === "system" ? (
            <div key={m.id} className="event">{m.text}</div>
          ) : (
            <div key={m.id} className={`msg ${m.from === "agent" ? "agent" : "you"}`}>
              <div className="who">{m.from === "agent" ? agent : "You"}</div>
              {m.text}
            </div>
          ),
        )}
      </div>
      <form className="say" onSubmit={(event) => { event.preventDefault(); send(); }}>
        <input className="input" aria-label="Message" placeholder={`Tell ${agent} what to change…`} value={text} onChange={(event) => setText(event.target.value)} />
        <button type="button" className="btn small" title={`Send the label as it is now to ${agent}`} onClick={() => { onHandOff(text.trim()); setText(""); }}>
          Send to agent
        </button>
      </form>
      <div className="actions">
        <button type="button" className="btn" onClick={onSave}>Save PNG</button>
        <button type="button" className="btn primary" onClick={onApprove} disabled={busy}>
          {session?.status === "printing" ? "Printing…" : busy ? "Approved" : "Approve & print"}
        </button>
      </div>
      {session?.status === "error" && <p className="status-line error" role="status">{state.printer.message || "The print failed"}</p>}
    </div>
  );
}
