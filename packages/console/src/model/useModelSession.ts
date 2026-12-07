// State hook for Model Studio: build document history (undo/redo), multi-select
// and tree actions, global keyboard shortcuts, debounced Manifold WASM builds,
// and URL ?k= persistence.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { buildModel, loadBuilder } from "inkless/blueprint";
import type { BuildDoc as InklessBuildDoc, Mesh } from "inkless";
import { buildShareUrl, readBuildFromUrl, writeBuildToUrl } from "../shared/buildUrl";
import { errorText } from "../shared/errors";
import { startValueHistory, valueHistoryReducer } from "../state/history";
import {
  STARTER_BUILD,
  addShape,
  computeAncestorMatrix,
  countVisibleShapes,
  createGroup,
  createShape,
  duplicateShape,
  ensureIds,
  findById,
  findChangedId,
  findLastLeafId,
  flattenVisibleIds,
  groupShapes,
  isEffectivelyHidden,
  isGroup,
  moveIntoGroup,
  moveOutOfGroup,
  moveShapeOrder,
  patchShape,
  removeShapes,
  toggleHidden,
  ungroupShape,
  type ModelBuildDoc,
  type ModelShape,
  type ShapeToolKind,
} from "../state/modelTree";
import type { GhostTransform, GizmoMode } from "../scene/ModelView";
import type { SelectMode } from "./SceneTree";

function isTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest("textarea, select, [contenteditable]")) return true;
  if (target instanceof HTMLInputElement && !["range", "checkbox", "radio", "button"].includes(target.type)) return true;
  return false;
}

function initialDocValue(initialDoc?: ModelBuildDoc | null): ModelBuildDoc {
  const raw = initialDoc ?? (readBuildFromUrl() as ModelBuildDoc | null) ?? STARTER_BUILD;
  const normalized = ensureIds(raw);
  return normalized.shapes.length ? normalized : ensureIds(STARTER_BUILD);
}

export function useModelSession({
  initialDoc,
  onSetGizmo,
  onNotice,
}: {
  initialDoc?: ModelBuildDoc | null;
  onSetGizmo: (mode: GizmoMode) => void;
  onNotice?: (text: string, ok?: boolean) => void;
}) {
  const [history, dispatch] = useReducer(
    valueHistoryReducer<ModelBuildDoc>,
    undefined,
    () => startValueHistory<ModelBuildDoc>(initialDocValue(initialDoc)),
  );
  const doc = history.present;
  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  const [activeId, setActiveId] = useState<string | null>(() => findLastLeafId(doc));
  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    const first = findLastLeafId(doc);
    return first ? [first] : [];
  });
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [built, setBuilt] = useState<{ mesh: Mesh; sizeMm: number[] } | null>(null);
  const [building, setBuilding] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const docRef = useRef(doc);
  const historyRef = useRef(history);
  const activeIdRef = useRef(activeId);
  const selectedIdsRef = useRef(selectedIds);
  const collapsedRef = useRef(collapsed);
  const dragStartDoc = useRef<ModelBuildDoc | null>(null);
  const editedRef = useRef(false);

  const resolvedActiveId = useMemo(() => {
    if (activeId && findById(doc, activeId)) return activeId;
    return findLastLeafId(doc);
  }, [doc, activeId]);

  const resolvedSelectedIds = useMemo(() => {
    const valid = selectedIds.filter((id) => !!findById(doc, id));
    if (valid.length) return valid;
    return resolvedActiveId ? [resolvedActiveId] : [];
  }, [doc, selectedIds, resolvedActiveId]);

  docRef.current = doc;
  historyRef.current = history;
  activeIdRef.current = resolvedActiveId;
  selectedIdsRef.current = resolvedSelectedIds;
  collapsedRef.current = collapsed;

  const activeLoc = useMemo(() => (resolvedActiveId ? findById(doc, resolvedActiveId) : null), [doc, resolvedActiveId]);
  const activeShape = activeLoc?.shape ?? null;
  const activeHidden = useMemo(
    () => (resolvedActiveId ? isEffectivelyHidden(doc, resolvedActiveId) : false),
    [doc, resolvedActiveId],
  );
  const ancestorMatrix = useMemo(
    () => (resolvedActiveId ? computeAncestorMatrix(doc, resolvedActiveId) : null),
    [doc, resolvedActiveId],
  );
  const visibleCount = useMemo(() => countVisibleShapes(doc), [doc]);

  const commitDoc = useCallback((next: ModelBuildDoc, key?: string) => {
    editedRef.current = true;
    dragStartDoc.current = null;
    dispatch({ type: "set", value: next, key });
  }, []);

  const selectOnly = useCallback((id: string | null) => {
    setActiveId(id);
    setSelectedIds(id ? [id] : []);
  }, []);

  const onSelect = useCallback((id: string, mode: SelectMode) => {
    if (mode === "single") {
      setActiveId(id);
      setSelectedIds([id]);
      return;
    }
    if (mode === "toggle") {
      setActiveId(id);
      setSelectedIds((prev) => {
        if (prev.includes(id)) {
          const next = prev.filter((x) => x !== id);
          return next.length ? next : [id];
        }
        return [...prev, id];
      });
      return;
    }
    const order = flattenVisibleIds(docRef.current, collapsedRef.current);
    const anchor = activeIdRef.current ?? id;
    const a = order.indexOf(anchor);
    const b = order.indexOf(id);
    if (a === -1 || b === -1) {
      setActiveId(id);
      setSelectedIds([id]);
      return;
    }
    setActiveId(id);
    setSelectedIds(order.slice(Math.min(a, b), Math.max(a, b) + 1));
  }, []);

  const onToggleCollapse = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const undo = useCallback(() => {
    const h = historyRef.current;
    if (!h.past.length) return;
    const prev = h.past.at(-1)!;
    dragStartDoc.current = null;
    dispatch({ type: "undo" });
    selectOnly(findChangedId(h.present, prev, activeIdRef.current));
  }, [selectOnly]);

  const redo = useCallback(() => {
    const h = historyRef.current;
    if (!h.future.length) return;
    const next = h.future[0]!;
    dragStartDoc.current = null;
    dispatch({ type: "redo" });
    selectOnly(findChangedId(h.present, next, activeIdRef.current));
  }, [selectOnly]);

  const onAddShape = useCallback((kind: ShapeToolKind) => {
    const created = createShape(kind);
    commitDoc(addShape(docRef.current, created, activeIdRef.current));
    selectOnly(created.id!);
  }, [commitDoc, selectOnly]);

  const onAddGroup = useCallback(() => {
    const created = createGroup([], "Group");
    commitDoc(addShape(docRef.current, created, activeIdRef.current));
    selectOnly(created.id!);
  }, [commitDoc, selectOnly]);

  const onGroup = useCallback(() => {
    const ids = selectedIdsRef.current;
    if (!ids.length) return;
    const { doc: next, groupId } = groupShapes(docRef.current, ids);
    if (!groupId) return;
    commitDoc(next);
    selectOnly(groupId);
  }, [commitDoc, selectOnly]);

  const onUngroup = useCallback(() => {
    const id = activeIdRef.current;
    if (!id) return;
    const loc = findById(docRef.current, id);
    if (!loc || !isGroup(loc.shape)) return;
    const { doc: next, childIds } = ungroupShape(docRef.current, id);
    commitDoc(next);
    if (childIds.length) {
      setActiveId(childIds[0]);
      setSelectedIds(childIds);
    } else {
      selectOnly(findLastLeafId(next));
    }
  }, [commitDoc, selectOnly]);

  const onMoveIntoGroup = useCallback((id: string, targetGroupId: string) => {
    const next = moveIntoGroup(docRef.current, id, targetGroupId);
    if (next === docRef.current) return;
    commitDoc(next);
    setCollapsed((prev) => {
      if (!prev.has(targetGroupId)) return prev;
      const copy = new Set(prev);
      copy.delete(targetGroupId);
      return copy;
    });
  }, [commitDoc]);

  const onMoveOutOfGroup = useCallback((id: string) => {
    const next = moveOutOfGroup(docRef.current, id);
    if (next !== docRef.current) commitDoc(next);
  }, [commitDoc]);

  const onToggleHidden = useCallback((id: string) => {
    commitDoc(toggleHidden(docRef.current, id));
  }, [commitDoc]);

  const onMoveOrder = useCallback((id: string, delta: -1 | 1) => {
    const next = moveShapeOrder(docRef.current, id, delta);
    if (next !== docRef.current) commitDoc(next);
  }, [commitDoc]);

  const canDeleteId = useCallback((id: string) => {
    return removeShapes(doc, [id]).shapes.length > 0;
  }, [doc]);

  const canDeleteSelected = useMemo(
    () => resolvedSelectedIds.length > 0 && removeShapes(doc, resolvedSelectedIds).shapes.length > 0,
    [doc, resolvedSelectedIds],
  );

  const onRemove = useCallback((id: string) => {
    const next = removeShapes(docRef.current, [id]);
    if (!next.shapes.length) return;
    commitDoc(next);
    if (selectedIdsRef.current.includes(id)) selectOnly(findLastLeafId(next));
  }, [commitDoc, selectOnly]);

  const onRemoveSelected = useCallback(() => {
    const ids = selectedIdsRef.current;
    if (!ids.length) return;
    const next = removeShapes(docRef.current, ids);
    if (!next.shapes.length) return;
    commitDoc(next);
    selectOnly(findLastLeafId(next));
  }, [commitDoc, selectOnly]);

  const onDuplicateActive = useCallback(() => {
    const id = activeIdRef.current;
    if (!id) return;
    const { doc: next, newId } = duplicateShape(docRef.current, id, 12);
    if (!newId) return;
    commitDoc(next);
    selectOnly(newId);
  }, [commitDoc, selectOnly]);

  const onPatchActive = useCallback((patch: Partial<ModelShape>, key?: string) => {
    const id = activeIdRef.current;
    if (!id) return;
    commitDoc(patchShape(docRef.current, id, patch), key);
  }, [commitDoc]);

  const onGhostTransform = useCallback((patch: GhostTransform, commit: boolean) => {
    const id = activeIdRef.current;
    if (!id) return;
    const current = docRef.current;
    const next = patchShape(current, id, patch);
    editedRef.current = true;
    if (!commit) {
      if (!dragStartDoc.current) dragStartDoc.current = current;
      dispatch({ type: "replace", value: next });
    } else {
      const from = dragStartDoc.current ?? current;
      dragStartDoc.current = null;
      dispatch({ type: "replace", value: next });
      dispatch({ type: "commit", from });
    }
  }, []);

  // Global keyboard shortcuts: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo,
  // Ctrl/Cmd+G group, Ctrl/Cmd+Shift+G ungroup, G/M move, R turn, Esc off, Del remove.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTextTarget(event.target)) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if (mod && key === "y") {
        event.preventDefault();
        redo();
      } else if (mod && key === "g") {
        event.preventDefault();
        if (event.shiftKey) onUngroup();
        else onGroup();
      } else if (!mod && !event.altKey) {
        if (key === "g" || key === "m") {
          event.preventDefault();
          onSetGizmo("translate");
        } else if (key === "r") {
          event.preventDefault();
          onSetGizmo("rotate");
        } else if (event.key === "Escape") {
          event.preventDefault();
          onSetGizmo("off");
        } else if (event.key === "Delete" || event.key === "Backspace") {
          if (removeShapes(docRef.current, selectedIdsRef.current).shapes.length > 0) {
            event.preventDefault();
            onRemoveSelected();
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo, redo, onGroup, onUngroup, onRemoveSelected, onSetGizmo]);

  // Live CSG build a moment after the latest edit.
  useEffect(() => {
    let alive = true;
    setBuilding(true);
    const timer = setTimeout(() => {
      loadBuilder()
        .then((engine) => {
          if (!alive) return;
          const mesh = buildModel(engine, doc as unknown as InklessBuildDoc);
          setBuilt({ mesh, sizeMm: mesh.sizeMm });
          setError(null);
          setBuilding(false);
        })
        .catch((e) => {
          if (!alive) return;
          setError(errorText(e));
          setBuilding(false);
        });
    }, 50);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [doc]);

  // Sync ?k= to the URL when edited without clobbering non-model paths.
  useEffect(() => {
    if (typeof location === "undefined") return;
    if (!editedRef.current && !location.pathname.includes("/model")) return;
    writeBuildToUrl(doc as unknown as InklessBuildDoc);
  }, [doc]);

  const onCopyLink = useCallback(async () => {
    const shareUrl = buildShareUrl(docRef.current as unknown as InklessBuildDoc);
    try {
      await navigator.clipboard.writeText(shareUrl);
      onNotice?.("Model link copied.", true);
    } catch {
      onNotice?.("Could not copy link.", false);
    }
  }, [onNotice]);

  return {
    doc,
    canUndo,
    canRedo,
    activeId: resolvedActiveId,
    selectedIds: resolvedSelectedIds,
    collapsed,
    activeShape,
    activeHidden,
    ancestorMatrix,
    visibleCount,
    built,
    building,
    error,
    onSelect,
    onToggleCollapse,
    undo,
    redo,
    onAddShape,
    onAddGroup,
    onGroup,
    onUngroup,
    onMoveIntoGroup,
    onMoveOutOfGroup,
    onToggleHidden,
    onMoveOrder,
    canDeleteId,
    canDeleteSelected,
    onRemove,
    onRemoveSelected,
    onDuplicateActive,
    onPatchActive,
    onGhostTransform,
    onCopyLink,
  };
}
