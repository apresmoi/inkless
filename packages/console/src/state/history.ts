// Undo and redo for editable documents. Drags change live with "replace" and
// record one undo step with "commit" when the pointer lets go.
import type { Design } from "inkless";

export type ValueHistory<T> = { past: T[]; present: T; future: T[]; key?: string };

export type ValueHistoryAction<T> =
  /** a new undo step; edits with the same key in a row (typing, slider drag) share one step */
  | { type: "set"; value: T; key?: string }
  | { type: "replace"; value: T }
  | { type: "commit"; from: T }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "reset"; value: T };

const LIMIT = 100;

export const startValueHistory = <T,>(value: T): ValueHistory<T> => ({ past: [], present: value, future: [] });

export function valueHistoryReducer<T>(state: ValueHistory<T>, action: ValueHistoryAction<T>): ValueHistory<T> {
  switch (action.type) {
    case "set":
      if (action.value === state.present) return state;
      if (action.key && action.key === state.key) return { ...state, present: action.value, future: [] };
      return { past: [...state.past, state.present].slice(-LIMIT), present: action.value, future: [], key: action.key };
    case "replace":
      return { ...state, present: action.value, key: undefined };
    case "commit":
      if (action.from === state.present) return state;
      return { past: [...state.past, action.from].slice(-LIMIT), present: state.present, future: [] };
    case "undo": {
      const previous = state.past.at(-1);
      if (!previous) return state;
      return { past: state.past.slice(0, -1), present: previous, future: [state.present, ...state.future] };
    }
    case "redo": {
      const [next, ...future] = state.future;
      if (!next) return state;
      return { past: [...state.past, state.present], present: next, future };
    }
    case "reset":
      return startValueHistory(action.value);
  }
}

export type History = ValueHistory<Design>;

export type HistoryAction =
  | { type: "set"; design: Design; key?: string }
  | { type: "replace"; design: Design }
  | { type: "commit"; from: Design }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "reset"; design: Design };

export const startHistory = (design: Design): History => startValueHistory(design);

export function historyReducer(state: History, action: HistoryAction): History {
  if (action.type === "set") return valueHistoryReducer(state, { type: "set", value: action.design, key: action.key });
  if (action.type === "replace") return valueHistoryReducer(state, { type: "replace", value: action.design });
  if (action.type === "reset") return valueHistoryReducer(state, { type: "reset", value: action.design });
  return valueHistoryReducer(state, action);
}
