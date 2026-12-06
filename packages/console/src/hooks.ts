import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { renderDesign, renderPage, type Design, type RenderedPage } from "inkless";
import type { Connection } from "./connection";
import { browserKit } from "./kit";
import { errorText } from "./connections/store";

export function useConnectionState(connection: Connection) {
  return useSyncExternalStore(connection.subscribe, connection.getState, connection.getState);
}

type Rendered<T> = { result: T | null; error: string | null };

/**
 * Run an async render whenever the input changes. One render at a time; while it
 * runs, only the newest input waits, so dragging never queues up stale frames.
 */
function useLatestRender<I, T>(input: I | null, run: (input: I) => Promise<T>): Rendered<T> {
  const [state, setState] = useState<Rendered<T>>({ result: null, error: null });
  const job = useRef({ busy: false, next: null as I | null, alive: true });
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    const current = job.current;
    current.alive = true;
    return () => { current.alive = false; };
  }, []);

  useEffect(() => {
    if (input === null) return;
    const current = job.current;
    current.next = input;
    if (current.busy) return;
    (async () => {
      current.busy = true;
      while (current.next !== null) {
        const next = current.next;
        current.next = null;
        try {
          const result = await runRef.current(next);
          if (current.alive) setState({ result, error: null });
        } catch (error) {
          if (current.alive) setState((prev) => ({ result: prev.result, error: errorText(error) }));
        }
      }
      current.busy = false;
    })();
  }, [input]);
  return state;
}

export function useRenderedPage(design: Design | null, pageIndex = 0) {
  const input = useMemo(() => design && { design, pageIndex }, [design, pageIndex]);
  return useLatestRender(input, ({ design, pageIndex }) => renderPage(design, pageIndex, browserKit));
}

export function useRenderedDesign(design: Design | null) {
  return useLatestRender(design, (d) => renderDesign(d, browserKit));
}

export function useElementSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** Phones and tablets held upright: the console stacks into one column with the label pinned on top. */
export const COMPACT_QUERY = "(max-width: 1023px)";
export function useCompact() {
  const query = typeof matchMedia === "function" ? matchMedia(COMPACT_QUERY) : null;
  return useSyncExternalStore(
    (change) => { query?.addEventListener("change", change); return () => query?.removeEventListener("change", change); },
    () => !!query?.matches,
    () => false,
  );
}
