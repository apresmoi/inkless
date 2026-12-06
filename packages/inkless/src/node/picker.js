// @ts-check
// A small arrow-key picker for the terminal, with no dependencies. Rows can
// change their status while it is open (live printer checks).

const ESC = "\x1b[";
const dim = (s) => `${ESC}2m${s}${ESC}22m`;
const green = (s) => `${ESC}32m${s}${ESC}39m`;
const red = (s) => `${ESC}31m${s}${ESC}39m`;
const bold = (s) => `${ESC}1m${s}${ESC}22m`;

export const canPick = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

/**
 * @typedef {{ label: string, detail?: string, status?: string, tone?: "ok" | "bad" | "wait" }} Row
 * @param {{ title: string, rows: Row[], hint?: string, keys?: Record<string, string> }} options
 *   keys: extra single-letter actions, e.g. { c: "check" }; they resolve with that action.
 * @returns {{ result: Promise<{ index: number, action: string } | null>, update: (i: number, row: Partial<Row>) => void }}
 */
export function picker({ title, rows, hint = "↑↓ move · enter choose · q quit", keys = {} }) {
  const out = process.stdout;
  const input = process.stdin;
  let at = 0;
  let drawn = 0;
  let done = false;

  const line = (row, i) => {
    const tone = row.tone === "ok" ? green : row.tone === "bad" ? red : dim;
    const mark = i === at ? bold("›") : " ";
    const status = row.status ? `  ${tone(row.status)}` : "";
    return `${mark} ${i === at ? bold(row.label) : row.label}${row.detail ? `  ${dim(row.detail)}` : ""}${status}`;
  };
  const draw = () => {
    if (drawn) out.write(`${ESC}${drawn}A${ESC}0J`);
    const text = [bold(title), ...rows.map(line), dim(hint)];
    out.write(`${text.join("\n")}\n`);
    drawn = text.length;
  };

  const result = new Promise((resolve) => {
    const finish = (value) => {
      done = true;
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      out.write(`${ESC}?25h`);
      resolve(value);
    };
    const onData = (buf) => {
      const key = buf.toString();
      if (key === "\x03" || key === "q" || key === "\x1b") return finish(null);
      if (key === `${ESC}A` || key === "k") at = (at + rows.length - 1) % rows.length;
      else if (key === `${ESC}B` || key === "j") at = (at + 1) % rows.length;
      else if (key === "\r" || key === "\n") return finish({ index: at, action: "choose" });
      else if (keys[key]) return finish({ index: at, action: keys[key] });
      draw();
    };
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
    out.write(`${ESC}?25l`);
    draw();
  });

  return {
    result,
    update(i, row) {
      rows[i] = { ...rows[i], ...row };
      if (!done) draw();
    },
  };
}
