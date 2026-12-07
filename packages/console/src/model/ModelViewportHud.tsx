// Model Studio viewport overlays: top HUD (dimensions, shape count, sticker
// guide toggle/size, undo/redo) and floating shape toolbar (boolean op, 3D
// gizmo mode, grid snap, ghost/layer actions).
import { LABELS as BLUEPRINT_LABELS } from "inkless/blueprint";
import type { LabelId, PrinterId } from "inkless";
import type { ModelShape } from "../state";
import type { GizmoMode, SnapMm, StickerBox } from "../scene";
import { Icon } from "../ui";

export type Pm290StickerSize = "48x48" | "48x30" | "roll";

export type StickerGuideInfo = {
  label: LabelId;
  shortLabel: string;
  fits: boolean;
  box: StickerBox | null;
};

/** Compute sticker cage dimensions and fit status for the current printer and built mesh. */
export function computeStickerGuide(
  printer: PrinterId,
  pm290Label: Pm290StickerSize,
  builtSizeMm: number[] | null,
  showCage: boolean,
): StickerGuideInfo {
  const label: LabelId = printer === "hp6" ? "hp6" : printer === "jd166" ? "a4" : pm290Label;
  const spec = BLUEPRINT_LABELS[label];
  const target = label === "roll"
    ? { widthMm: spec.width, depthMm: 120, heightMm: spec.width, fullLabel: `${spec.width} mm roll`, shortLabel: `${spec.width} mm roll`, openDepth: true }
    : (() => {
        const h = spec.height ?? spec.width;
        return { widthMm: spec.width, depthMm: h, heightMm: h, fullLabel: `${spec.width} x ${h} mm`, shortLabel: `${spec.width} x ${h}`, openDepth: false };
      })();

  const eps = 0.05;
  const fits = !builtSizeMm || (
    builtSizeMm[0] <= target.widthMm + eps
    && (target.openDepth || builtSizeMm[1] <= target.depthMm + eps)
    && builtSizeMm[2] <= target.heightMm + eps
  );

  const box: StickerBox | null = showCage ? {
    widthMm: target.widthMm,
    depthMm: target.depthMm,
    heightMm: target.heightMm,
    label: target.fullLabel,
    openDepth: target.openDepth,
    fits,
  } : null;

  return { label, shortLabel: target.shortLabel, fits, box };
}

export function ViewportHead({
  dims,
  visibleCount,
  hasBuilt,
  showCage,
  onToggleCage,
  stickerShortLabel,
  stickerFits,
  printer,
  pm290Label,
  onPm290Label,
  compact,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
}: {
  dims: string | null;
  visibleCount: number;
  hasBuilt: boolean;
  showCage: boolean;
  onToggleCage: () => void;
  stickerShortLabel: string;
  stickerFits: boolean;
  printer: PrinterId;
  pm290Label: Pm290StickerSize;
  onPm290Label: (next: Pm290StickerSize) => void;
  compact: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}) {
  return (
    <div className="vp-head">
      <div className="hud">
        <span className="chip dark">Your model</span>
        {dims && <span className="chip">{dims} mm</span>}
        <span className="chip">
          {visibleCount} {visibleCount === 1 ? "shape" : "shapes"}
        </span>
        {showCage && hasBuilt && (
          <span className={`chip ${stickerFits ? "fit-ok" : "fit-warn"}`}>
            {stickerFits ? `fits ${stickerShortLabel}` : `larger than ${stickerShortLabel}`}
          </span>
        )}
      </div>
      <div className="vp-top">
        <button
          type="button"
          className={`chip vp-toggle${showCage ? " on" : ""}`}
          aria-pressed={showCage}
          title="Show sticker size reference cage"
          onClick={onToggleCage}
        >
          Sticker guide
        </button>
        {printer === "pm290" ? (
          <select
            className="chip vp-select"
            aria-label="Sticker size"
            value={pm290Label}
            onChange={(event) => onPm290Label(event.target.value as Pm290StickerSize)}
          >
            <option value="48x48">48 x 48</option>
            <option value="48x30">48 x 30</option>
            <option value="roll">Roll</option>
          </select>
        ) : (
          <span className="chip vp-size">{printer === "jd166" ? "208 x 297 mm" : "36 x 12 mm"}</span>
        )}
        {!compact && (
          <>
            <button type="button" className="chip vp-icon" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={onUndo}>
              <Icon name="undo" />
            </button>
            <button type="button" className="chip vp-icon" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={onRedo}>
              <Icon name="redo" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function ShapeToolbar({
  compact,
  activeShape,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onPatchOp,
  gizmo,
  onGizmo,
  snapMm,
  onSnapMm,
  showGhost,
  onToggleGhost,
  onDuplicate,
  canGroup,
  onGroup,
  canDelete,
  onDelete,
}: {
  compact: boolean;
  activeShape: ModelShape;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onPatchOp: (op: "add" | "cut" | "keep") => void;
  gizmo: GizmoMode;
  onGizmo: (mode: GizmoMode) => void;
  snapMm: SnapMm;
  onSnapMm: (snap: SnapMm) => void;
  showGhost: boolean;
  onToggleGhost: () => void;
  onDuplicate: () => void;
  canGroup: boolean;
  onGroup: () => void;
  canDelete: boolean;
  onDelete: () => void;
}) {
  return (
    <div className={compact ? "vp-strip" : "vp-bar"} role="toolbar" aria-label="Shape toolbar">
      {compact && (
        <div className="vp-group">
          <button type="button" className="vp-icon" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={onUndo}>
            <Icon name="undo" />
          </button>
          <button type="button" className="vp-icon" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={onRedo}>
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
              onClick={() => onPatchOp(opt.value)}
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
              onClick={() => onGizmo(opt.value)}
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
              onClick={() => onSnapMm(opt.value)}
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
          onClick={onToggleGhost}
        >
          <Icon name="eye" />
        </button>
        {!compact && (
          <>
            <button type="button" className="vp-icon" aria-label="Duplicate shape" title="Duplicate shape" onClick={onDuplicate}>
              <Icon name="copy" />
            </button>
            <button type="button" className="vp-icon" aria-label="Group selected" title="Group selected (Ctrl+G)" disabled={!canGroup} onClick={onGroup}>
              <Icon name="group" />
            </button>
            <button type="button" className="vp-icon danger" aria-label="Delete selected shape" title="Delete selected (Del)" disabled={!canDelete} onClick={onDelete}>
              <Icon name="trash" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
