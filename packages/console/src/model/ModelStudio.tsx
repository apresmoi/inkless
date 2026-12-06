// Dedicated 3D Model Studio: Photoshop/Blender-style grouped layers (scene
// graph), translucent ghost preview, 3D move/turn handles, live CSG updates,
// and Ctrl+Z undo/redo. Sends finished models directly to Blueprint.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { LABELS as BLUEPRINT_LABELS, buildModel, encodeBuild, loadBuilder } from "inkless/blueprint";
import type { BuildDoc as InklessBuildDoc, LabelId, Mesh, PrinterId, Vec3 } from "inkless";
import { errorText } from "../connections/store";
import { useCompact } from "../hooks";
import { startValueHistory, valueHistoryReducer } from "../state/history";
import { Icon, Seg } from "../ui/controls";
import { ModelView, type GhostTransform, type GizmoMode, type SnapMm, type StickerBox } from "../blueprint/ModelView";
import { readBuildFromUrl } from "../blueprint/urlState";
import { BlueprintMinimap } from "./BlueprintMinimap";
import { SceneTree, type SelectMode } from "./SceneTree";
import { ShapeInspector } from "./ShapeInspector";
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
} from "./tree";

export { STARTER_BUILD } from "./tree";

export type BuiltModel = { name: string; mesh: Mesh; sizeMm: number[]; doc: ModelBuildDoc };

const ZERO: Vec3 = [0, 0, 0];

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

export function ModelStudio({
  printer = "pm290",
  initialDoc,
  onSendToBlueprint,
  onNotice,
}: {
  printer?: PrinterId;
  initialDoc?: ModelBuildDoc | null;
  onSendToBlueprint: (built: BuiltModel) => void;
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
  const [gizmo, setGizmo] = useState<GizmoMode>("translate");
  const [snapMm, setSnapMm] = useState<SnapMm>(1);
  const [showCage, setShowCage] = useState(true);
  const [pm290Label, setPm290Label] = useState<"48x48" | "48x30" | "roll">("48x48");
  const [showGhost, setShowGhost] = useState(true);
  const [built, setBuilt] = useState<{ mesh: Mesh; sizeMm: number[] } | null>(null);
  const [building, setBuilding] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [compactPanel, setCompactPanel] = useState<"layers" | "inspector">("layers");

  const compact = useCompact();

  // Keep refs for callbacks and keyboard listeners.
  const docRef = useRef(doc);
  const historyRef = useRef(history);
  const activeIdRef = useRef(activeId);
  const selectedIdsRef = useRef(selectedIds);
  const collapsedRef = useRef(collapsed);
  const dragStartDoc = useRef<ModelBuildDoc | null>(null);
  const editedRef = useRef(false);

  // Resolve valid activeId & selectedIds against the current document.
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
  const dims = built ? built.sizeMm.map((v) => Math.round(v)).join(" x ") : null;

  const stickerLabel: LabelId = printer === "hp6" ? "hp6" : pm290Label;
  const stickerSpec = useMemo(() => {
    const spec = BLUEPRINT_LABELS[stickerLabel];
    if (stickerLabel === "roll") {
      return {
        widthMm: spec.width,
        depthMm: 120,
        heightMm: spec.width,
        label: `${spec.width} mm roll`,
        shortLabel: `${spec.width} mm roll`,
        openDepth: true,
      };
    }
    const h = spec.height ?? spec.width;
    return {
      widthMm: spec.width,
      depthMm: h,
      heightMm: h,
      label: `${spec.width} x ${h} mm`,
      shortLabel: `${spec.width} x ${h}`,
      openDepth: false,
    };
  }, [stickerLabel]);

  const stickerFits = useMemo(() => {
    if (!built) return true;
    const [w, d, h] = built.sizeMm;
    const eps = 0.05;
    return w <= stickerSpec.widthMm + eps && (stickerSpec.openDepth || d <= stickerSpec.depthMm + eps) && h <= stickerSpec.heightMm + eps;
  }, [built, stickerSpec]);

  const stickerBox: StickerBox | null = useMemo(() => {
    if (!showCage) return null;
    return {
      widthMm: stickerSpec.widthMm,
      depthMm: stickerSpec.depthMm,
      heightMm: stickerSpec.heightMm,
      label: stickerSpec.label,
      openDepth: stickerSpec.openDepth,
      fits: stickerFits,
    };
  }, [showCage, stickerSpec, stickerFits]);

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
    // Range selection in visible tree order.
    const order = flattenVisibleIds(docRef.current, collapsedRef.current);
    const anchor = activeIdRef.current ?? id;
    const a = order.indexOf(anchor);
    const b = order.indexOf(id);
    if (a === -1 || b === -1) {
      setActiveId(id);
      setSelectedIds([id]);
      return;
    }
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    setActiveId(id);
    setSelectedIds(order.slice(lo, hi + 1));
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
    const nextId = findChangedId(h.present, prev, activeIdRef.current);
    selectOnly(nextId);
  }, [selectOnly]);

  const redo = useCallback(() => {
    const h = historyRef.current;
    if (!h.future.length) return;
    const next = h.future[0]!;
    dragStartDoc.current = null;
    dispatch({ type: "redo" });
    const nextId = findChangedId(h.present, next, activeIdRef.current);
    selectOnly(nextId);
  }, [selectOnly]);

  const onAddShape = useCallback((kind: ShapeToolKind) => {
    const created = createShape(kind);
    const next = addShape(docRef.current, created, activeIdRef.current);
    commitDoc(next);
    selectOnly(created.id!);
  }, [commitDoc, selectOnly]);

  const onAddGroup = useCallback(() => {
    const created = createGroup([], "Group");
    const next = addShape(docRef.current, created, activeIdRef.current);
    commitDoc(next);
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
    if (next === docRef.current) return;
    commitDoc(next);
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
    if (selectedIdsRef.current.includes(id)) {
      selectOnly(findLastLeafId(next));
    }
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
          setGizmo("translate");
        } else if (key === "r") {
          event.preventDefault();
          setGizmo("rotate");
        } else if (event.key === "Escape") {
          event.preventDefault();
          setGizmo("off");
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
  }, [undo, redo, onGroup, onUngroup, onRemoveSelected]);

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
    const url = new URL(location.href);
    url.searchParams.set("k", encodeBuild(doc));
    if (url.href !== location.href) window.history.replaceState(window.history.state, "", url);
  }, [doc]);

  const onCopyLink = useCallback(async () => {
    const origin = typeof location !== "undefined" ? location.origin : "";
    const shareUrl = `${origin}/model/?k=${encodeBuild(docRef.current)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      onNotice?.("Model link copied.", true);
    } catch {
      onNotice?.("Could not copy link.", false);
    }
  }, [onNotice]);

  const onSend = useCallback(() => {
    if (!built || building || error) return;
    onSendToBlueprint({ name: "Your model", mesh: built.mesh, sizeMm: built.sizeMm, doc: docRef.current });
  }, [built, building, error, onSendToBlueprint]);

  const viewportToolbar = activeShape && (
    <div className={compact ? "vp-strip" : "vp-bar"} role="toolbar" aria-label="Shape toolbar">
      {compact && (
        <div className="vp-group">
          <button type="button" className="vp-icon" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={undo}>
            <Icon name="undo" />
          </button>
          <button type="button" className="vp-icon" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={redo}>
            <Icon name="redo" />
          </button>
        </div>
      )}

      <div className="vp-seg" role="radiogroup" aria-label="Shape does">
        {([
          { value: "add", label: "Add", glyph: "+" },
          { value: "cut", label: "Cut out", glyph: "−" },
          { value: "keep", label: "Keep overlap", glyph: "∩" },
        ] as const).map((opt) => {
          const on = (activeShape.op ?? "add") === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={on}
              className={`vp-opt ${opt.value}${on ? " on" : ""}`}
              onClick={() => onPatchActive({ op: opt.value })}
            >
              <em aria-hidden="true">{opt.glyph}</em>
              <span>{opt.label}</span>
            </button>
          );
        })}
      </div>

      <div className="vp-seg" role="radiogroup" aria-label="3D handles">
        {([
          { value: "translate", label: "Move", icon: "move" as const, title: "Drag arrows to move (G)" },
          { value: "rotate", label: "Turn", icon: "rotate" as const, title: "Drag rings to turn (R)" },
          { value: "off", label: "Off", icon: null, title: "Hide 3D handles (Esc)" },
        ] as const).map((opt) => {
          const on = gizmo === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={on}
              title={opt.title}
              className={`vp-opt${on ? " on" : ""}`}
              onClick={() => setGizmo(opt.value)}
            >
              {opt.icon && <Icon name={opt.icon} />}
              <span>{opt.label}</span>
            </button>
          );
        })}
      </div>

      <div className="vp-seg vp-snap" role="radiogroup" aria-label="Grid snap">
        {([
          { value: 0, label: "Off", aria: "Off", title: "Free drag (no grid snap)" },
          { value: 1, label: "1", aria: "1 mm", title: "Snap to 1 mm grid" },
          { value: 5, label: "5", aria: "5 mm", title: "Snap to 5 mm grid" },
          { value: 10, label: "10", aria: "10 mm", title: "Snap to 10 mm grid" },
        ] as const).map((opt) => {
          const on = snapMm === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={opt.aria}
              title={opt.title}
              className={`vp-opt${on ? " on" : ""}`}
              onClick={() => setSnapMm(opt.value)}
            >
              <span>{opt.label}</span>
            </button>
          );
        })}
      </div>

      <div className="vp-group">
        <button
          type="button"
          className={`vp-icon${showGhost ? " on" : ""}`}
          aria-label="Show shape ghost"
          aria-pressed={showGhost}
          title="Toggle shape preview"
          onClick={() => setShowGhost((g) => !g)}
        >
          <Icon name="eye" />
        </button>
        {!compact && (
          <>
            <button
              type="button"
              className="vp-icon"
              aria-label="Duplicate shape"
              title="Duplicate shape"
              onClick={onDuplicateActive}
            >
              <Icon name="copy" />
            </button>
            <button
              type="button"
              className="vp-icon"
              aria-label="Group selected"
              title="Group selected (Ctrl+G)"
              disabled={resolvedSelectedIds.length === 0}
              onClick={onGroup}
            >
              <Icon name="group" />
            </button>
            <button
              type="button"
              className="vp-icon danger"
              aria-label="Delete selected shape"
              title="Delete selected (Del)"
              disabled={!canDeleteSelected}
              onClick={onRemoveSelected}
            >
              <Icon name="trash" />
            </button>
          </>
        )}
      </div>
    </div>
  );

  const viewport = (
    <div className="view3d">
      <ModelView
        mesh={built?.mesh ?? null}
        parts={[]}
        selected={null}
        frame="model-studio"
        ghost={activeShape}
        ghostVisible={showGhost && !activeHidden}
        origin={ZERO}
        parentMatrix={ancestorMatrix}
        gizmo={activeShape && !activeHidden ? gizmo : "off"}
        snapMm={snapMm}
        stickerBox={stickerBox}
        onTransform={onGhostTransform}
      />
      <div className="vp-head">
        <div className="hud">
          <span className="chip dark">Your model</span>
          {dims && <span className="chip">{dims} mm</span>}
          <span className="chip">
            {visibleCount} {visibleCount === 1 ? "shape" : "shapes"}
          </span>
          {showCage && built && (
            <span className={`chip ${stickerFits ? "fit-ok" : "fit-warn"}`}>
              {stickerFits ? `fits ${stickerSpec.shortLabel}` : `larger than ${stickerSpec.shortLabel}`}
            </span>
          )}
        </div>
        <div className="vp-top">
          <button
            type="button"
            className={`chip vp-toggle${showCage ? " on" : ""}`}
            aria-pressed={showCage}
            title="Show sticker size reference cage"
            onClick={() => setShowCage((c) => !c)}
          >
            Sticker guide
          </button>
          {printer === "pm290" ? (
            <select
              className="chip vp-select"
              aria-label="Sticker size"
              value={pm290Label}
              onChange={(event) => setPm290Label(event.target.value as "48x48" | "48x30" | "roll")}
            >
              <option value="48x48">48 x 48</option>
              <option value="48x30">48 x 30</option>
              <option value="roll">Roll</option>
            </select>
          ) : (
            <span className="chip vp-size">36 x 12 mm</span>
          )}
          {!compact && (
            <>
              <button type="button" className="chip vp-icon" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={undo}>
                <Icon name="undo" />
              </button>
              <button type="button" className="chip vp-icon" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={redo}>
                <Icon name="redo" />
              </button>
            </>
          )}
        </div>
      </div>
      {error && (
        <p className="vp-error" role="alert">
          {error}
        </p>
      )}
      <BlueprintMinimap
        mesh={built?.mesh ?? null}
        sizeMm={built?.sizeMm ?? null}
        label={stickerLabel}
        hidden={!!error}
        onOpen={onSend}
      />
      {!compact && viewportToolbar}
    </div>
  );

  const layersPanel = (
    <SceneTree
      doc={doc}
      activeId={resolvedActiveId}
      selectedIds={resolvedSelectedIds}
      collapsed={collapsed}
      onSelect={onSelect}
      onToggleCollapse={onToggleCollapse}
      onAddShape={onAddShape}
      onAddGroup={onAddGroup}
      onGroup={onGroup}
      onUngroup={onUngroup}
      onMoveIntoGroup={onMoveIntoGroup}
      onMoveOutOfGroup={onMoveOutOfGroup}
      onToggleHidden={onToggleHidden}
      onMoveOrder={onMoveOrder}
      onRemove={onRemove}
      canDelete={canDeleteId}
    />
  );

  const inspectorPanel = (
    <ShapeInspector
      key={resolvedActiveId ?? "none"}
      shape={activeShape}
      onPatch={onPatchActive}
      onUngroup={activeShape && isGroup(activeShape) ? onUngroup : undefined}
    />
  );

  const actionsBar = (
    <div className="model-actions">
      <button type="button" className="btn" onClick={onCopyLink}>
        Copy link
      </button>
      <button type="button" className="btn primary" disabled={!built || building || !!error} onClick={onSend}>
        Send to Blueprint
      </button>
    </div>
  );

  if (compact) {
    return (
      <div className="main model-main compact">
        {viewport}
        {viewportToolbar}
        <Seg
          label="Studio panel"
          value={compactPanel}
          onChange={setCompactPanel}
          options={[
            { value: "layers", label: "Layers" },
            { value: "inspector", label: "Inspector" },
          ]}
        />
        <div className="side compact-panel">
          {compactPanel === "layers" ? layersPanel : <div className="side-scroll">{inspectorPanel}</div>}
        </div>
        {actionsBar}
      </div>
    );
  }

  return (
    <div className="main model-main">
      <aside className="side model-layers">{layersPanel}</aside>
      {viewport}
      <aside className="side right model-inspector">
        <div className="side-scroll">{inspectorPanel}</div>
        {actionsBar}
      </aside>
    </div>
  );
}
