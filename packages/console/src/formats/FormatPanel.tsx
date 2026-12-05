// The label's format: fill its fields, start from another one, or save this
// label as a format of your own.
import { useState } from "react";
import { formatFromDesign, refillDesign, type Design, type Format } from "inkless";
import { errorText } from "../connections/store";
import { Section } from "../ui/controls";

export function FormatPanel({
  design, onChange, onBrowse, onSave,
}: {
  design: Design;
  onChange: (design: Design, key?: string) => void;
  onBrowse: () => void;
  /** undefined when there is nowhere to save */
  onSave?: (format: Format) => Promise<void>;
}) {
  const filled = design.format;
  const [naming, setNaming] = useState<{ name: string; description: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!naming || !onSave) return;
    try {
      await onSave(formatFromDesign(design, { name: naming.name.trim() || "My label", description: naming.description.trim() || undefined }));
      setNaming(null);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <Section title={filled ? `Format · ${filled.name}` : "Format"} className="format-panel">
      {filled ? (
        <div className="format-fields">
          {filled.fields.map((field) => {
            const value = filled.values[field.key] ?? "";
            const multi = value.includes("\n") || field.example.includes("\n");
            const props = {
              className: "field",
              "aria-label": field.label,
              value,
              onChange: (event: { target: { value: string } }) => onChange(refillDesign(design, { [field.key]: event.target.value }), `field:${field.key}`),
            };
            return (
              <label key={field.key} className="format-field">
                <span>{field.label}</span>
                {multi ? <textarea rows={Math.min(5, value.split("\n").length + 1)} {...props} /> : <input {...props} />}
              </label>
            );
          })}
        </div>
      ) : (
        <p className="hint">Start from a ready-made label, or save this one as a format to fill again later.</p>
      )}
      {naming ? (
        <form className="format-save" onSubmit={(event) => { event.preventDefault(); save(); }}>
          <input className="field" aria-label="Format name" placeholder="Name" autoFocus value={naming.name} onChange={(event) => setNaming({ ...naming, name: event.target.value })} />
          <input className="field" aria-label="Format description" placeholder="What it is for (optional)" value={naming.description} onChange={(event) => setNaming({ ...naming, description: event.target.value })} />
          <p className="hint">Type {"{{name}}"} into any text to make it a field.</p>
          <div className="actions small">
            <button type="button" className="btn small" onClick={() => { setNaming(null); setError(null); }}>Cancel</button>
            <button type="submit" className="btn small primary">Save format</button>
          </div>
        </form>
      ) : (
        <div className="actions small">
          <button type="button" className="btn small" onClick={onBrowse}>Browse formats</button>
          {onSave && (
            <button type="button" className="btn small" onClick={() => setNaming({ name: filled ? `My ${filled.name.toLowerCase()}` : design.title ?? "", description: "" })}>
              Save as format
            </button>
          )}
        </div>
      )}
      {error && <p className="status-line error" role="alert">{error}</p>}
    </Section>
  );
}
