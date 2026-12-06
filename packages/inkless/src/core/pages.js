// @ts-check
// Which labels of a multi-label design to print: "1,3,5-7" (1-based, as people count).

/** @returns {number[]} sorted 0-based page indexes */
export function parsePageList(spec, count) {
  const picked = new Set();
  for (const part of String(spec).split(",").map((p) => p.trim()).filter(Boolean)) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!m) throw new Error(`"${part}" is not a label number or range like 2-4`);
    const from = Number(m[1]);
    const to = Number(m[2] ?? m[1]);
    if (from < 1 || to > count || from > to) throw new Error(`labels go from 1 to ${count}; "${part}" is outside that`);
    for (let n = from; n <= to; n++) picked.add(n - 1);
  }
  if (!picked.size) throw new Error("no labels picked");
  return [...picked].sort((a, b) => a - b);
}

/** 0-based indexes back to the shortest list: [0,1,2,4] -> "1-3,5". */
export function formatPageList(indexes) {
  const out = [];
  for (let i = 0; i < indexes.length; i++) {
    const start = indexes[i];
    while (indexes[i + 1] === indexes[i] + 1) i++;
    out.push(start === indexes[i] ? `${start + 1}` : `${start + 1}-${indexes[i] + 1}`);
  }
  return out.join(",");
}
