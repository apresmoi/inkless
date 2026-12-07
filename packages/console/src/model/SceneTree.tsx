// Left rail for the 3D Model Studio: shape creation palette and hierarchical
// Photoshop/Blender-style grouped layers tree with multi-select and visibility.
import type { CSSProperties, MouseEvent } from "react";
import { Icon, Section } from "../ui/controls";
import {
  KIND_NAMES,
  SHAPE_TOOL_KINDS,
  describeShape,
  findById,
  findNearestSiblingGroup,
  isGroup,
  type ModelBuildDoc,
  type ModelShape,
  type ShapeToolKind,
} from "../state/modelTree";

export type SelectMode = "single" | "toggle" | "range";

export function SceneTree({
  doc,
  activeId,
  selectedIds,
  collapsed,
  onSelect,
  onToggleCollapse,
  onAddShape,
  onAddGroup,
  onGroup,
  onUngroup,
  onMoveIntoGroup,
  onMoveOutOfGroup,
  onToggleHidden,
  onMoveOrder,
  onRemove,
  canDelete,
}: {
  doc: ModelBuildDoc;
  activeId: string | null;
  selectedIds: string[];
  collapsed: ReadonlySet<string>;
  onSelect: (id: string, mode: SelectMode) => void;
  onToggleCollapse: (id: string) => void;
  onAddShape: (kind: ShapeToolKind) => void;
  onAddGroup: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onMoveIntoGroup: (id: string, targetGroupId: string) => void;
  onMoveOutOfGroup: (id: string) => void;
  onToggleHidden: (id: string) => void;
  onMoveOrder: (id: string, delta: -1 | 1) => void;
  onRemove: (id: string) => void;
  canDelete: (id: string) => boolean;
}) {
  const selectedSet = new Set(selectedIds);
  const activeLoc = activeId ? findById(doc, activeId) : null;
  const activeIsGroup = !!activeLoc && isGroup(activeLoc.shape);
  const siblingGroup = activeId ? findNearestSiblingGroup(doc, activeId) : null;
  const inGroup = !!activeLoc?.parentId;

  const pickMode = (event: MouseEvent): SelectMode => {
    if (event.shiftKey) return "range";
    if (event.metaKey || event.ctrlKey) return "toggle";
    return "single";
  };

  const renderNodes = (nodes: ModelShape[], depth: number, ancestorHidden: boolean) =>
    nodes.map((s, index) => {
      const id = s.id!;
      const group = isGroup(s);
      const isCollapsed = group && collapsed.has(id);
      const isSelected = selectedSet.has(id);
      const isActive = id === activeId;
      const hidden = Boolean(s.hidden);
      const dimmed = hidden || ancestorHidden;
      const label = describeShape(s);
      const op = s.op ?? "add";

      return (
        <div
          key={id}
          role="treeitem"
          aria-selected={isSelected}
          aria-expanded={group ? !isCollapsed : undefined}
          className={`layer-node${group ? " is-group" : ""}`}
        >
          <div
            className={`layer-row${isSelected ? " on" : ""}${isActive ? " active" : ""}${dimmed ? " hidden-layer" : ""}`}
            style={{ "--depth": depth } as CSSProperties}
          >
            {group ? (
              <button
                type="button"
                className="icon caret"
                aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCollapse(id);
                }}
              >
                <Icon name={isCollapsed ? "chevronRight" : "chevronDown"} />
              </button>
            ) : (
              <span className="caret-spacer" aria-hidden="true" />
            )}

            <button
              type="button"
              className="shape-pick"
              aria-pressed={isSelected}
              onClick={(e) => onSelect(id, pickMode(e))}
            >
              <span className={`op ${op}`}>{op === "cut" ? "−" : op === "keep" ? "∩" : "+"}</span>
              {group && (
                <span className="folder-ico" aria-hidden="true">
                  <Icon name="folder" />
                </span>
              )}
              <span className="shape-name">{label}</span>
              {group && <span className="layer-count">{s.shapes.length}</span>}
            </button>

            <button
              type="button"
              className={`icon eye-btn${hidden ? " off" : ""}`}
              aria-label={hidden ? `Show ${label}` : `Hide ${label}`}
              aria-pressed={hidden}
              title={hidden ? "Show layer" : "Hide layer"}
              onClick={(e) => {
                e.stopPropagation();
                onToggleHidden(id);
              }}
            >
              <Icon name={hidden ? "eyeOff" : "eye"} />
            </button>

            <button
              type="button"
              className="icon"
              aria-label={`Move ${label} up`}
              disabled={index === 0}
              onClick={(e) => {
                e.stopPropagation();
                onMoveOrder(id, -1);
              }}
            >
              ↑
            </button>

            <button
              type="button"
              className="icon"
              aria-label={`Move ${label} down`}
              disabled={index === nodes.length - 1}
              onClick={(e) => {
                e.stopPropagation();
                onMoveOrder(id, 1);
              }}
            >
              ↓
            </button>

            <button
              type="button"
              className="icon"
              aria-label={`Remove ${label}`}
              disabled={!canDelete(id)}
              onClick={(e) => {
                e.stopPropagation();
                onRemove(id);
              }}
            >
              ✕
            </button>
          </div>

          {group && !isCollapsed && s.shapes.length > 0 && (
            <div className="layer-children" role="group">
              {renderNodes(s.shapes, depth + 1, dimmed)}
            </div>
          )}
        </div>
      );
    });

  return (
    <div className="side-scroll">
      <Section
        title="Add"
        info="Add shapes to build your model, or organize layers into groups. Ctrl/Cmd+Click or Shift+Click selects multiple layers."
      >
        <div className="tools shape-tools" role="group" aria-label="Add a shape">
          {SHAPE_TOOL_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              className="tool"
              aria-label={`+ ${KIND_NAMES[kind]}`}
              onClick={() => onAddShape(kind)}
            >
              <Icon name={kind} />
              <span>{KIND_NAMES[kind]}</span>
            </button>
          ))}
        </div>
        <button type="button" className="btn wide add-group-btn" aria-label="+ Group" onClick={onAddGroup}>
          <Icon name="folder" />
          <span>+ Group</span>
        </button>
      </Section>

      <Section title="Layers" className="layers-section">
        <div className="tree-bar" role="toolbar" aria-label="Layer actions">
          <button
            type="button"
            className="btn small"
            title="Group selected (Ctrl+G)"
            disabled={selectedIds.length === 0}
            onClick={onGroup}
          >
            <Icon name="group" />
            <span>Group</span>
          </button>
          <button
            type="button"
            className="btn small"
            title="Ungroup (Ctrl+Shift+G)"
            disabled={!activeIsGroup}
            onClick={onUngroup}
          >
            <Icon name="ungroup" />
            <span>Ungroup</span>
          </button>
          {activeId && siblingGroup && (
            <button
              type="button"
              className="btn small"
              title={`Move into ${describeShape(siblingGroup)}`}
              onClick={() => onMoveIntoGroup(activeId, siblingGroup.id!)}
            >
              <span>Move into group</span>
            </button>
          )}
          {activeId && inGroup && (
            <button
              type="button"
              className="btn small"
              title="Move out of parent group"
              onClick={() => onMoveOutOfGroup(activeId)}
            >
              <span>Out of group</span>
            </button>
          )}
        </div>

        <div className="layer-tree" role="tree" aria-label="Layers">
          {renderNodes(doc.shapes, 0, false)}
        </div>
      </Section>
    </div>
  );
}
