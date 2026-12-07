// Right-side inspector for the active shape or group in the 3D Model Studio.
import type { Profile, Vec3 } from "inkless";
import { Icon, Row, Section, Seg, Slider } from "../ui/controls";
import { KIND_NAMES, describeShape, isGroup, type ModelShape } from "../state/modelTree";

const PROFILES: Record<Exclude<Profile["shape"], "points">, Profile> = {
  rect: { shape: "rect", size: [20, 20] },
  circle: { shape: "circle", d: 20 },
  polygon: { shape: "polygon", sides: 6, d: 20 },
  star: { shape: "star", points: 5, d: 30, inner: 0.5 },
};

const radiusNote = (d: number) => `r ${Number((d / 2).toFixed(1))}`;
const nonZero = (v: Vec3) => v[0] !== 0 || v[1] !== 0 || v[2] !== 0;

function placeholderName(s: ModelShape): string {
  if (s.kind === "group") return "Group";
  if (s.kind === "cylinder" && s.top === 0) return KIND_NAMES.cone;
  return KIND_NAMES[s.kind];
}

export function ShapeInspector({
  shape,
  onPatch,
  onUngroup,
}: {
  shape: ModelShape | null;
  onPatch: (patch: Partial<ModelShape>, key?: string) => void;
  onUngroup?: () => void;
}) {
  if (!shape) {
    return (
      <Section title="Inspector">
        <p className="hint">Select a layer or group to inspect its size and position.</p>
      </Section>
    );
  }

  const id = shape.id ?? "active";
  const pos: Vec3 = shape.at ?? [0, 0, 0];
  const turn: Vec3 = shape.turn ?? [0, 0, 0];
  const mirror = shape.mirror ?? [];
  const k = (field: string) => `shape:${id}:${field}`;
  const setVec = (key: "at" | "turn", v: Vec3, i: number, n: number) =>
    onPatch({ [key]: v.map((x, idx) => (idx === i ? n : x)) as Vec3 }, k(`${key}:${i}`));
  const size = (label: string, value: number, onChange: (n: number) => void, min = 1, max = 300, note?: string) => (
    <Slider key={label} label={label} value={value} min={min} max={max} onChange={onChange} unit="mm" note={note} />
  );

  return (
    <Section title={isGroup(shape) ? "Group" : "Shape"} className="shape-inspector">
      <div className="shape-fields">
        <Row label="Name">
          <input
            type="text"
            className="layer-name-input"
            aria-label="Name"
            value={shape.name ?? ""}
            placeholder={placeholderName(shape)}
            maxLength={40}
            onChange={(event) => onPatch({ name: event.target.value || undefined }, k("name"))}
          />
        </Row>

        {isGroup(shape) && (
          <div className="group-summary">
            <p className="hint">
              {shape.shapes.length === 0
                ? "Empty group. Add a shape or move layers into it."
                : `${shape.shapes.length} ${shape.shapes.length === 1 ? "layer" : "layers"} in ${describeShape(shape)}.`}
            </p>
            {onUngroup && (
              <button type="button" className="btn wide" onClick={onUngroup}>
                <Icon name="ungroup" />
                <span>Ungroup</span>
              </button>
            )}
          </div>
        )}

        {shape.kind === "box" && (
          <div className="grid3">
            {(["Width", "Depth", "Height"] as const).map((label, i) =>
              size(label, shape.size[i], (n) =>
                onPatch({ size: shape.size.map((x, idx) => (idx === i ? n : x)) as Vec3 }, k(`size:${i}`)),
              ),
            )}
          </div>
        )}

        {shape.kind === "cylinder" && (
          <>
            <div className="grid2">
              {size("Diameter", shape.d, (d) => onPatch({ d }, k("d")), 1, 300, radiusNote(shape.d))}
              {size("Height", shape.h, (h) => onPatch({ h }, k("h")))}
            </div>
            <div className="grid2">
              {size(
                "Top diameter",
                shape.top ?? shape.d,
                (top) => onPatch({ top }, k("top")),
                0,
                300,
                (shape.top ?? shape.d) > 0 ? radiusNote(shape.top ?? shape.d) : undefined,
              )}
              <Slider
                label="Sides"
                value={shape.sides ?? 64}
                min={3}
                max={64}
                onChange={(sides) => onPatch({ sides: sides >= 64 ? undefined : sides }, k("sides"))}
                unit={shape.sides ? undefined : "round"}
              />
            </div>
          </>
        )}

        {shape.kind === "sphere" &&
          size("Diameter", shape.d, (d) => onPatch({ d }, k("d")), 1, 300, radiusNote(shape.d))}

        {(shape.kind === "extrude" || shape.kind === "revolve") && (
          <ProfileFields id={id} profile={shape.profile} onChange={(profile, key) => onPatch({ profile }, key)} />
        )}

        {shape.kind === "extrude" && (
          <>
            <Seg
              label="Extrude"
              value={shape.from ?? "base"}
              onChange={(from) => onPatch({ from: from === "base" ? undefined : from })}
              options={[{ value: "base", label: "One way" }, { value: "center", label: "Both ways" }]}
            />
            <div className="grid3">
              {size("Height", shape.h, (h) => onPatch({ h }, k("h")))}
              <Slider
                label="Twist"
                value={shape.twist ?? 0}
                min={-360}
                max={360}
                step={5}
                onChange={(twist) => onPatch({ twist: twist || undefined }, k("twist"))}
                unit="°"
              />
              <Slider
                label="Top size"
                value={Math.round((shape.scale ?? 1) * 100)}
                min={0}
                max={200}
                step={5}
                onChange={(n) => onPatch({ scale: n === 100 ? undefined : n / 100 }, k("scale"))}
                unit="%"
              />
            </div>
          </>
        )}

        {shape.kind === "revolve" && (
          <div className="grid2">
            {size("Out from axis", shape.r ?? 0, (n) => onPatch({ r: n || undefined }, k("r")), 0, 200)}
            <Slider
              label="Around"
              value={shape.angle ?? 360}
              min={10}
              max={360}
              step={5}
              onChange={(angle) => onPatch({ angle: angle === 360 ? undefined : angle }, k("angle"))}
              unit="°"
            />
          </div>
        )}

        <div className="field-head">
          <p className="field-label">Position</p>
          {nonZero(pos) && (
            <button type="button" className="reset-link" onClick={() => onPatch({ at: [0, 0, 0] })}>
              Center
            </button>
          )}
        </div>
        <div className="grid3">
          {(["X", "Y", "Z"] as const).map((axis, i) => (
            <Slider
              key={axis}
              label={axis}
              value={pos[i]}
              min={-200}
              max={200}
              onChange={(n) => setVec("at", pos, i, n)}
              unit="mm"
            />
          ))}
        </div>

        <div className="field-head">
          <p className="field-label">Turn</p>
          {nonZero(turn) && (
            <button type="button" className="reset-link" onClick={() => onPatch({ turn: [0, 0, 0] })}>
              Reset
            </button>
          )}
        </div>
        <div className="grid3">
          {(["X", "Y", "Z"] as const).map((axis, i) => (
            <Slider
              key={axis}
              label={`Turn ${axis}`}
              value={turn[i]}
              min={-180}
              max={180}
              step={5}
              onChange={(n) => setVec("turn", turn, i, n)}
              unit="°"
            />
          ))}
        </div>

        <div className="mirror" role="group" aria-label="Mirror a copy across">
          <span>Mirror a copy</span>
          {(["x", "y", "z"] as const).map((axis) => {
            const on = mirror.includes(axis);
            return (
              <button
                key={axis}
                type="button"
                className={`chip${on ? " on" : ""}`}
                aria-pressed={on}
                onClick={() => onPatch({ mirror: on ? mirror.filter((a) => a !== axis) : [...mirror, axis] })}
              >
                across {axis.toUpperCase()}
              </button>
            );
          })}
        </div>
      </div>
    </Section>
  );
}

function ProfileFields({
  id,
  profile: p,
  onChange,
}: {
  id: string;
  profile: Profile;
  onChange: (p: Profile, key?: string) => void;
}) {
  if (p.shape === "points") {
    return <p className="hint">A custom outline of {p.points.length} points, from a link or your agent.</p>;
  }
  const k = (field: string) => `shape:${id}:prof:${field}`;
  const size = (label: string, value: number, set: (n: number) => void, min = 1, max = 300, note?: string) => (
    <Slider key={label} label={label} value={value} min={min} max={max} onChange={set} unit="mm" note={note} />
  );
  return (
    <>
      <Seg
        label="Outline"
        columns={4}
        value={p.shape}
        onChange={(shape) => onChange(PROFILES[shape])}
        options={[
          { value: "rect", label: "Rect" },
          { value: "circle", label: "Circle" },
          { value: "polygon", label: "Polygon" },
          { value: "star", label: "Star" },
        ]}
      />
      <div className="grid2">
        {p.shape === "rect" && (
          <>
            {size("Outline width", p.size[0], (n) => onChange({ ...p, size: [n, p.size[1]] }, k("w")))}
            {size("Outline depth", p.size[1], (n) => onChange({ ...p, size: [p.size[0], n] }, k("d")))}
          </>
        )}
        {p.shape !== "rect" &&
          size("Outline diameter", p.d, (d) => onChange({ ...p, d }, k("diam")), 1, 300, radiusNote(p.d))}
        {p.shape === "polygon" && (
          <Slider label="Sides" value={p.sides} min={3} max={12} onChange={(sides) => onChange({ ...p, sides }, k("sides"))} />
        )}
        {p.shape === "star" && (
          <Slider label="Points" value={p.points} min={3} max={12} onChange={(points) => onChange({ ...p, points }, k("points"))} />
        )}
        {p.shape === "star" && (
          <Slider
            label="Inner size"
            value={Math.round(p.inner * 100)}
            min={10}
            max={90}
            step={5}
            onChange={(n) => onChange({ ...p, inner: n / 100 }, k("inner"))}
            unit="%"
          />
        )}
      </div>
    </>
  );
}
