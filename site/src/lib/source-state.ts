export type SourceMode = "3d" | "image" | "wordart" | "scene";

export interface RasterFrame {
  readonly gray: Float32Array;
  readonly width: number;
  readonly height: number;
  bits: Uint8Array | null;
}

/** Keeps each editor mode's raster independent while they share one preview. */
export class RasterSourceState {
  #active: SourceMode;
  readonly #frames = new Map<SourceMode, RasterFrame>();

  constructor(initialMode: SourceMode) {
    this.#active = initialMode;
  }

  get active(): SourceMode {
    return this.#active;
  }

  activate(mode: SourceMode): RasterFrame | null {
    this.#active = mode;
    return this.get(mode);
  }

  setGray(mode: SourceMode, gray: Float32Array, width: number, height: number): RasterFrame {
    const frame = { gray, width, height, bits: null };
    this.#frames.set(mode, frame);
    return frame;
  }

  setBits(mode: SourceMode, bits: Uint8Array): RasterFrame | null {
    const frame = this.#frames.get(mode);
    if (!frame) return null;
    frame.bits = bits;
    return frame;
  }

  clear(mode: SourceMode): void {
    this.#frames.delete(mode);
  }

  get(mode: SourceMode): RasterFrame | null {
    return this.#frames.get(mode) ?? null;
  }
}
