// Live Blueprint preview in the corner of the 3D Model viewport: debounces
// cutting the current mesh into panels and shows a fanned stack of the first
// three labels with total count and split indicator.
import { useEffect, useMemo, useState } from "react";
import { makeBlueprint } from "inkless/blueprint";
import { DOTS_PER_MM, type Blueprint, type LabelId, type Mesh } from "inkless";
import { useRenderedDesign } from "../shared";
import { Bits } from "../ui";

const STACK_PX = 54;

export function BlueprintMinimap({
  mesh,
  sizeMm,
  label,
  hidden = false,
  onOpen,
}: {
  mesh: Mesh | null;
  sizeMm: number[] | null;
  label: LabelId;
  hidden?: boolean;
  onOpen: () => void;
}) {
  const [blueprint, setBlueprint] = useState<Blueprint | null>(null);

  useEffect(() => {
    if (!mesh || !sizeMm || hidden) {
      setBlueprint(null);
      return;
    }
    const maxSide = Math.max(...sizeMm);
    if (!(maxSide > 0)) {
      setBlueprint(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      try {
        const bp = makeBlueprint(mesh, {
          method: "panels",
          fill: "ribs",
          penMm: 1.2,
          label,
          sizeMm: maxSide,
          sizeBy: "largest",
        });
        if (alive) setBlueprint(bp);
      } catch {
        if (alive) setBlueprint(null);
      }
    }, 220);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [mesh, sizeMm, label, hidden]);

  // Only the three labels on the stack are drawn; rendering every label made each edit slow.
  const shown = useMemo(() => (blueprint ? { ...blueprint.design, pages: blueprint.design.pages.slice(0, 3) } : null), [blueprint]);
  const { result: pages } = useRenderedDesign(shown);

  if (!mesh || !sizeMm || hidden || !blueprint) return null;

  const total = blueprint.design.pages.length;
  const hasSplits = blueprint.design.pages.some((p) => /-\d+$/.test(p.id));
  const preview = pages?.slice(0, 3) ?? [];

  return (
    <button
      type="button"
      className="bp-minimap"
      aria-label="Open in Blueprint"
      title="Open in Blueprint"
      onClick={onOpen}
    >
      {preview.length > 0 && (
        <span className="card-stack" aria-hidden="true">
          {preview.map((page, i) => {
            const pxPerMm = STACK_PX / (Math.max(page.width, page.height) / DOTS_PER_MM);
            const offset = i - (preview.length - 1) / 2;
            return (
              <Bits
                key={i}
                page={page}
                pxPerMm={pxPerMm}
                className="paper"
                style={{ transform: `translate(${offset * 6}px, ${-offset * 4}px) rotate(${offset * 7}deg)` }}
              />
            );
          })}
        </span>
      )}
      <span className="bp-minimap-meta">
        <span>
          {total} {total === 1 ? "label" : "labels"}
        </span>
        {hasSplits && <span className="bp-minimap-split">splits</span>}
      </span>
    </button>
  );
}
