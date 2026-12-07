// Dedicated 3D Model Studio: Photoshop/Blender-style grouped layers (scene
// graph), translucent ghost preview, 3D move/turn handles, live CSG updates,
// and Ctrl+Z undo/redo. Sends finished models directly to Blueprint.
import { useCallback, useMemo, useState } from "react";
import type { Mesh, PrinterId, Vec3 } from "inkless";
import { useCompact } from "../shared/hooks";
import { isGroup, type ModelBuildDoc } from "../state/modelTree";
import { ModelView, type GizmoMode, type SnapMm } from "../scene/ModelView";
import { Seg } from "../ui/controls";
import { BlueprintMinimap } from "./BlueprintMinimap";
import { ShapeToolbar, ViewportHead, computeStickerGuide, type Pm290StickerSize } from "./ModelViewportHud";
import { SceneTree } from "./SceneTree";
import { ShapeInspector } from "./ShapeInspector";
import { useModelSession } from "./useModelSession";

export { STARTER_BUILD } from "../state/modelTree";

export type BuiltModel = { name: string; mesh: Mesh; sizeMm: number[]; doc: ModelBuildDoc };

const ZERO: Vec3 = [0, 0, 0];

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
  const [gizmo, setGizmo] = useState<GizmoMode>("translate");
  const [snapMm, setSnapMm] = useState<SnapMm>(1);
  const [showCage, setShowCage] = useState(true);
  const [pm290Label, setPm290Label] = useState<Pm290StickerSize>("48x48");
  const [showGhost, setShowGhost] = useState(true);
  const [compactPanel, setCompactPanel] = useState<"layers" | "inspector">("layers");
  const compact = useCompact();

  const session = useModelSession({ initialDoc, onSetGizmo: setGizmo, onNotice });
  const { built, building, doc, error } = session;
  const dims = built ? built.sizeMm.map((v) => Math.round(v)).join(" x ") : null;

  const sticker = useMemo(
    () => computeStickerGuide(printer, pm290Label, built?.sizeMm ?? null, showCage),
    [printer, pm290Label, built, showCage],
  );

  const onSend = useCallback(() => {
    if (!built || building || error) return;
    onSendToBlueprint({ name: "Your model", mesh: built.mesh, sizeMm: built.sizeMm, doc });
  }, [built, building, error, doc, onSendToBlueprint]);

  const viewportToolbar = session.activeShape && (
    <ShapeToolbar
      compact={compact}
      activeShape={session.activeShape}
      canUndo={session.canUndo}
      canRedo={session.canRedo}
      onUndo={session.undo}
      onRedo={session.redo}
      onPatchOp={(op) => session.onPatchActive({ op })}
      gizmo={gizmo}
      onGizmo={setGizmo}
      snapMm={snapMm}
      onSnapMm={setSnapMm}
      showGhost={showGhost}
      onToggleGhost={() => setShowGhost((g) => !g)}
      onDuplicate={session.onDuplicateActive}
      canGroup={session.selectedIds.length > 0}
      onGroup={session.onGroup}
      canDelete={session.canDeleteSelected}
      onDelete={session.onRemoveSelected}
    />
  );

  const viewport = (
    <div className="view3d">
      <ModelView
        mesh={built?.mesh ?? null}
        parts={[]}
        selected={null}
        frame="model-studio"
        ghost={session.activeShape}
        ghostVisible={showGhost && !session.activeHidden}
        origin={ZERO}
        parentMatrix={session.ancestorMatrix}
        gizmo={session.activeShape && !session.activeHidden ? gizmo : "off"}
        snapMm={snapMm}
        stickerBox={sticker.box}
        onTransform={session.onGhostTransform}
      />
      <ViewportHead
        dims={dims}
        visibleCount={session.visibleCount}
        hasBuilt={!!built}
        showCage={showCage}
        onToggleCage={() => setShowCage((c) => !c)}
        stickerShortLabel={sticker.shortLabel}
        stickerFits={sticker.fits}
        printer={printer}
        pm290Label={pm290Label}
        onPm290Label={setPm290Label}
        compact={compact}
        canUndo={session.canUndo}
        canRedo={session.canRedo}
        onUndo={session.undo}
        onRedo={session.redo}
      />
      {error && (
        <p className="vp-error" role="alert">
          {error}
        </p>
      )}
      <BlueprintMinimap
        mesh={built?.mesh ?? null}
        sizeMm={built?.sizeMm ?? null}
        label={sticker.label}
        hidden={!!error}
        onOpen={onSend}
      />
      {!compact && viewportToolbar}
    </div>
  );

  const layersPanel = (
    <SceneTree
      doc={doc}
      activeId={session.activeId}
      selectedIds={session.selectedIds}
      collapsed={session.collapsed}
      onSelect={session.onSelect}
      onToggleCollapse={session.onToggleCollapse}
      onAddShape={session.onAddShape}
      onAddGroup={session.onAddGroup}
      onGroup={session.onGroup}
      onUngroup={session.onUngroup}
      onMoveIntoGroup={session.onMoveIntoGroup}
      onMoveOutOfGroup={session.onMoveOutOfGroup}
      onToggleHidden={session.onToggleHidden}
      onMoveOrder={session.onMoveOrder}
      onRemove={session.onRemove}
      canDelete={session.canDeleteId}
    />
  );

  const inspectorPanel = (
    <ShapeInspector
      key={session.activeId ?? "none"}
      shape={session.activeShape}
      onPatch={session.onPatchActive}
      onUngroup={session.activeShape && isGroup(session.activeShape) ? session.onUngroup : undefined}
    />
  );

  const actionsBar = (
    <div className="model-actions">
      <button type="button" className="btn" onClick={session.onCopyLink}>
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
