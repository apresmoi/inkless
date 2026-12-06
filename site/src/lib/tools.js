// The console's four tools, each with its own page at /<id>/.
export const tools = {
  label: {
    name: "Label designer",
    description: "Design a sticker or label at real size with text, images, shapes, QR codes and barcodes, then print it over Bluetooth.",
  },
  image: {
    name: "Image studio",
    description: "Turn a photo into printer dots with dither, threshold, edges, outline or halftone, and see it at the label's real size.",
  },
  model: {
    name: "3D modeler",
    description: "Compose 3D models from shapes and grouped layers with live cuts and drag handles, then send them straight to Blueprint.",
  },
  blueprint: {
    name: "Blueprint",
    description: "Cut a 3D model into numbered flat pieces, printed on labels, to trace with a 3D pen.",
  },
};

export const toolTitle = (id) => `${tools[id].name} · inkless`;
