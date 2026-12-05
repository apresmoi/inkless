// @ts-check
// QR codes and Code 128 barcodes as module grids. OWNER: design builder.
import qrcode from "qrcode-generator";

/** @returns {boolean[][]} rows of dark modules, quiet zone NOT included */
export function qrModules(value) {
  const qr = qrcode(0, "M");
  qr.addData(value);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

// Code 128 element widths (bar, space, bar, ...) for values 0..105, then the stop pattern.
const PATTERNS = (
  "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 " +
  "123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 " +
  "232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 " +
  "313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 " +
  "111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 " +
  "111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 " +
  "114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112"
).split(" ").map((p) => [...p].map(Number));
const START_B = 104;
const STOP = 106;

/** @returns {number[]} bar widths in modules, starting with a bar (dark) */
export function code128Bars(value) {
  const codes = [START_B];
  let sum = START_B;
  for (const ch of value) {
    const v = ch.codePointAt(0) - 32;
    if (v < 0 || v > 94) throw new Error(`barcode: "${ch}" is not printable ASCII`);
    codes.push(v);
    sum += v * (codes.length - 1);
  }
  codes.push(sum % 103, STOP);
  return codes.flatMap((c) => PATTERNS[c]);
}
