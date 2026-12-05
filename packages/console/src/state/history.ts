// Undo and redo for the design. Drags change the design live with "replace" and
// record one undo step with "commit" when the pointer lets go.
import type { Design } from "inkless";

export type History = { past: Design[]; present: Design; future: Design[]; key?: string };

export type HistoryAction =
  /** a new undo step; edits with the same key in a row (typing) share one step */
  | { type: "set"; design: Design; key?: string }
  | { type: "replace"; design: Design }
  | { type: "commit"; from: Design }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "reset"; design: Design };

const LIMIT = 100;

export const startHistory = (design: Design): History => ({ past: [], present: design, future: [] });

export function historyReducer(state: History, action: HistoryAction): History {
  switch (action.type) {
    case "set":
      if (action.design === state.present) return state;
      if (action.key && action.key === state.key) return { ...state, present: action.design, future: [] };
      return { past: [...state.past, state.present].slice(-LIMIT), present: action.design, future: [], key: action.key };
    case "replace":
      return { ...state, present: action.design, key: undefined };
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
      return startHistory(action.design);
  }
}
