import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { DOTS_PER_MM, type RenderedPage } from "inkless";
import { paintBits } from "../shared/kit";

/** A 1-bit page at `pxPerMm`, every dot a crisp square. */
export function Bits({ page, pxPerMm, className, style }: { page: RenderedPage; pxPerMm: number; className?: string; style?: CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (ref.current) paintBits(ref.current, page);
  }, [page]);
  return (
    <canvas
      ref={ref}
      className={`bits ${className ?? ""}`}
      style={{ width: (page.width / DOTS_PER_MM) * pxPerMm, height: (page.height / DOTS_PER_MM) * pxPerMm, ...style }}
    />
  );
}

/** Background sizes for the mat grid: 10 mm squares over 1 mm squares. */
export const gridSize = (pxPerMm: number) => {
  const major = `${pxPerMm * 10}px ${pxPerMm * 10}px`;
  const minor = `${pxPerMm}px ${pxPerMm}px`;
  return `${major}, ${major}, ${minor}, ${minor}`;
};
