import type { ConnectionState } from "../connection";

/** The connection state as an immutable snapshot that listeners get on every change. */
export function createStore(initial: ConnectionState) {
  let state = initial;
  const listeners = new Set<(state: ConnectionState) => void>();
  return {
    get: () => state,
    set(patch: Partial<ConnectionState>) {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener(state));
    },
    setPrinter(patch: Partial<ConnectionState["printer"]>) {
      this.set({ printer: { ...state.printer, message: undefined, ...patch } });
    },
    subscribe(listener: (state: ConnectionState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get size() {
      return listeners.size;
    },
  };
}

export function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} took too long`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
