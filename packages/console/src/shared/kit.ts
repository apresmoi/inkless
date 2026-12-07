// Canvas plumbing for the browser: the renderer's kit, painting 1-bit pages and saving PNGs.
import type { CanvasKit, RenderedPage } from "inkless";

const images = new Map<string, Promise<HTMLImageElement>>();

export const browserKit: CanvasKit = {
  createCanvas(width, height) {
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    // The renderer reads every canvas back; on the GPU each read stalls.
    const getContext = canvas.getContext.bind(canvas) as (type: string, options?: object) => RenderingContext | null;
    canvas.getContext = ((type: string, options?: object) => getContext(type, { willReadFrequently: true, ...options })) as typeof canvas.getContext;
    return canvas;
  },
  // Renders run on every edit, so each source decodes once and stays cached.
  loadImage(src) {
    let image = images.get(src);
    if (!image) {
      image = new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("Could not load the image"));
        img.src = src;
      });
      image.catch(() => images.delete(src));
      if (images.size > 24) images.delete(images.keys().next().value!);
      images.set(src, image);
    }
    return image;
  },
};

const INK = [17, 17, 17];
const PAPER = [255, 254, 250];

/** Paint 1-bit dots on a canvas, one pixel per dot (scale it up with CSS). */
export function paintBits(canvas: HTMLCanvasElement, page: RenderedPage) {
  canvas.width = page.width;
  canvas.height = page.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.createImageData(page.width, page.height);
  for (let i = 0; i < page.bits.length; i++) {
    const [r, g, b] = page.bits[i] ? INK : PAPER;
    image.data.set([r, g, b, 255], i * 4);
  }
  ctx.putImageData(image, 0, 0);
}

export function savePng(page: RenderedPage, name: string) {
  const canvas = document.createElement("canvas");
  paintBits(canvas, page);
  const link = Object.assign(document.createElement("a"), { href: canvas.toDataURL("image/png"), download: `${name}.png` });
  link.click();
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Width over height of an image source. */
export async function imageAspect(src: string) {
  const img = await browserKit.loadImage(src);
  return img.width / img.height || 1;
}
