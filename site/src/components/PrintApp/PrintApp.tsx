import { useCallback, useEffect, useRef, useState } from "react";
import "./print-app.css";
import {
  loadImageBitmap,
  drawScaledToWidth,
  getGrayscale,
  ditherBits,
  renderBitsPreview,
  renderAsciiArt,
  packRowsMsb,
  PRINT_WIDTH,
} from "../../lib/raster.js";
import { invertBits, buildJob } from "../../lib/tspl.js";
import { Printer, isWebBluetoothSupported } from "../../lib/printer.js";
import { takePendingPreset } from "../../lib/preset-transfer.js";

// The workbench app: image in on the left, the rasterized stage in the
// middle, connection state + job log along the bottom — same rail/main/dock
// shape as the reference site's SynthWorkbench (InstrumentWorkbench.tsx),
// rebuilt without lil-gui since a print job has four controls, not a modular
// synth's parameter graph.

type DitherMethod = "threshold" | "floyd-steinberg";
type LogKind = "" | "ok" | "error";
interface LogLine { readonly id: number; readonly text: string; readonly kind: LogKind }

let logId = 0;

export default function PrintApp() {
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const printerRef = useRef<Printer | null>(null);
  if (!printerRef.current) printerRef.current = new Printer();

  const grayRef = useRef<Uint8ClampedArray | null>(null);
  const bitsRef = useRef<Uint8Array | null>(null);
  const dimsRef = useRef({ width: 0, height: 0 });

  const [fileLabel, setFileLabel] = useState("drop an image, or click to choose one");
  const [dragOver, setDragOver] = useState(false);
  const [ditherMethod, setDitherMethod] = useState<DitherMethod>("threshold");
  const [threshold, setThreshold] = useState(128);
  const [density, setDensity] = useState(10);
  const [hasImage, setHasImage] = useState(false);
  const [stageMeta, setStageMeta] = useState("");
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [printable, setPrintable] = useState(false);
  const [status, setStatus] = useState<{ text: string; kind: LogKind }>({ text: "not connected", kind: "" });
  const [log, setLog] = useState<LogLine[]>([]);
  const logRef = useRef<HTMLDivElement | null>(null);

  const appendLog = useCallback((text: string, kind: LogKind = "") => {
    setLog((prev) => [...prev, { id: logId++, text, kind }]);
  }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  const redither = useCallback((level: number, method: DitherMethod) => {
    const gray = grayRef.current;
    const canvas = previewCanvasRef.current;
    if (!gray || !canvas) return;
    const { width, height } = dimsRef.current;
    const bits = ditherBits(gray, width, height, method, level);
    bitsRef.current = bits;
    renderBitsPreview(bits, width, height, canvas);
    setStageMeta(`${width} x ${height} dots — ${(height / 8).toFixed(1)} mm on 48mm stock`);
    setPrintable(!!bits && printerRef.current!.connected);
  }, []);

  const handleFile = useCallback(async (file: File | undefined | null) => {
    if (!file || !file.type.startsWith("image/")) {
      appendLog(`not an image: ${file?.name ?? "unknown"}`, "error");
      return;
    }
    const source = sourceCanvasRef.current;
    if (!source) return;
    try {
      setFileLabel(`loading ${file.name}…`);
      const bitmap = await loadImageBitmap(file);
      const dims = drawScaledToWidth(bitmap, source, PRINT_WIDTH);
      dimsRef.current = dims;
      grayRef.current = getGrayscale(source);
      setHasImage(true);
      setFileLabel(file.name);
      redither(threshold, ditherMethod);
      appendLog(`loaded ${file.name} — ${dims.width}x${dims.height}`, "ok");
    } catch (err) {
      appendLog(`failed to load image: ${(err as Error).message}`, "error");
      setFileLabel("drop an image, or click to choose one");
    }
  }, [appendLog, redither, threshold, ditherMethod]);

  // A gallery card's "Load into app" action hands over pregenerated ASCII
  // art text through sessionStorage (see lib/preset-transfer.js), not a
  // File — render it straight to the source canvas via the same
  // renderAsciiArt helper the gallery page itself uses, so the dither/
  // preview/print pipeline downstream never has to know the difference.
  useEffect(() => {
    const art = takePendingPreset();
    const source = sourceCanvasRef.current;
    if (!art || !source) return;
    const dims = renderAsciiArt(art, source, PRINT_WIDTH);
    dimsRef.current = dims;
    grayRef.current = getGrayscale(source);
    setHasImage(true);
    setFileLabel("loaded from gallery");
    redither(threshold, ditherMethod);
    appendLog("loaded preset from gallery", "ok");
    // Mount-only: this consumes a one-shot sessionStorage handoff.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onDitherChange = useCallback((method: DitherMethod) => {
    setDitherMethod(method);
    redither(threshold, method);
  }, [threshold, redither]);

  const onThresholdChange = useCallback((level: number) => {
    setThreshold(level);
    redither(level, ditherMethod);
  }, [ditherMethod, redither]);

  const onConnect = useCallback(async () => {
    setConnecting(true);
    setStatus({ text: "connecting…", kind: "" });
    try {
      await printerRef.current!.connect((msg) => appendLog(msg));
      setStatus({ text: "connected", kind: "ok" });
      setConnected(true);
    } catch (err) {
      setStatus({ text: "not connected", kind: "error" });
      appendLog(`connect failed: ${(err as Error).message}`, "error");
    } finally {
      setConnecting(false);
      setPrintable(!!bitsRef.current && printerRef.current!.connected);
    }
  }, [appendLog]);

  const onPrint = useCallback(async () => {
    const bits = bitsRef.current;
    if (!bits) return;
    setPrinting(true);
    try {
      const { width, height } = dimsRef.current;
      const packed = packRowsMsb(bits, width, height);
      const inverted = invertBits(packed);
      const job = buildJob({ heightDots: height, packedBytes: inverted, density, sanitize: true });
      const ok = await printerRef.current!.print(job, (msg) => appendLog(msg));
      setStatus({ text: ok ? "printed" : "connected", kind: ok ? "ok" : "" });
    } catch (err) {
      appendLog(`print failed: ${(err as Error).message}`, "error");
      setStatus({ text: "connected", kind: "" });
    } finally {
      setPrinting(false);
      setPrintable(!!bitsRef.current && printerRef.current!.connected);
    }
  }, [appendLog, density]);

  const webBluetoothSupported = isWebBluetoothSupported();

  return (
    <div className="app-shell">
      <div className="app-body">
        <aside className="glyph-demo__controls app-rail">
          <label className="app-field-label">image source</label>
          <label
            className={`app-dropzone${dragOver ? " dragover" : ""}`}
            tabIndex={0}
            onClick={(e) => { if (e.target === e.currentTarget) (e.currentTarget.querySelector("input") as HTMLInputElement)?.click(); }}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); (e.currentTarget.querySelector("input") as HTMLInputElement)?.click(); } }}
            onDragEnter={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={(e) => { e.preventDefault(); setDragOver(false); }}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); const file = e.dataTransfer.files?.[0]; if (file) void handleFile(file); }}
          >
            <input type="file" accept="image/*" onChange={(e) => void handleFile(e.target.files?.[0])} />
            <span className="app-dropzone__label">{fileLabel}</span>
            <span className="app-dropzone__hint">scaled to 384px wide, any aspect ratio</span>
          </label>

          <label className="app-field-label">dither</label>
          <div className="app-radio-row">
            <label>
              <input type="radio" name="dither" checked={ditherMethod === "threshold"} onChange={() => onDitherChange("threshold")} />
              threshold
            </label>
            <label>
              <input type="radio" name="dither" checked={ditherMethod === "floyd-steinberg"} onChange={() => onDitherChange("floyd-steinberg")} />
              floyd&ndash;steinberg
            </label>
          </div>

          <label className="range-heading">
            <span>threshold</span>
            <span className="range-value">{threshold}</span>
          </label>
          <input type="range" min={0} max={255} step={1} value={threshold} onChange={(e) => onThresholdChange(Number(e.target.value))} />

          <label className="range-heading">
            <span>density</span>
            <span className="range-value">{density}</span>
          </label>
          <input type="range" min={1} max={15} step={1} value={density} onChange={(e) => setDensity(Number(e.target.value))} />
          <span className="app-hint">TSPL <code>DENSITY</code> — higher burns darker/slower</span>
        </aside>

        <main className="app-main">
          <div className="app-stage">
            <canvas ref={sourceCanvasRef} hidden />
            {hasImage ? (
              <div className="app-stage__canvas-wrap">
                <canvas ref={previewCanvasRef} />
                <span className="app-stage__meta">{stageMeta}</span>
              </div>
            ) : (
              <p className="app-stage__empty">no image loaded</p>
            )}
          </div>
          {!webBluetoothSupported && (
            <p className="app-support-notice">
              <strong>Web Bluetooth isn't available in this browser.</strong> It only ships in
              Chrome, Edge, and Opera on desktop and Android — not Safari, not Firefox. Use the{" "}
              <code>pm290</code> CLI instead: see <a href="/pm290/reference/cli/">the docs</a>.
            </p>
          )}
        </main>
      </div>

      <div className="app-dock">
        <div className="app-dock__status">
          <span className={`badge${status.kind ? ` ${status.kind}` : ""}`}>{status.text}</span>
          <button type="button" className="btn secondary" disabled={connecting || !webBluetoothSupported} onClick={onConnect}>
            {connected ? "reconnect" : "connect"}
          </button>
          <button type="button" className="btn accent" disabled={printing || !printable} onClick={onPrint}>
            print
          </button>
        </div>
        <div className="app-log" ref={logRef}>
          {log.map((line) => (
            <span key={line.id} className="app-log__line" data-kind={line.kind || undefined}>{line.text}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
