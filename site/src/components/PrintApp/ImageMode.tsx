// Image mode's rail: a small "browse" fallback only — drag-and-drop onto the
// stage (wired in PrintApp.tsx, active in every mode so dropping a file
// auto-switches into this one) is the primary path per Step 3.
export function ImageRail({ fileLabel, onFile }: { readonly fileLabel: string; readonly onFile: (file: File | undefined | null) => void }) {
  return (
    <div className="pm-field-group">
      <label className="pm-browse">
        <input type="file" accept="image/*" onChange={(e) => onFile(e.target.files?.[0])} />
        <span className="pm-browse__label">{fileLabel}</span>
      </label>
      <p className="pm-hint">or drop an image anywhere on the stage — scaled to 384px wide, any aspect ratio</p>
    </div>
  );
}
