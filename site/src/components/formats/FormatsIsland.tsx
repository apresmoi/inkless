import { useEffect, useState } from "react";
import { listFormats, type Format } from "inkless";
import { FormatGallery, createBrowserConnection } from "@inkless/console";
import { withBase } from "../../lib/base.js";

/** The format gallery on its own page: picking one opens it in the label designer. */
export default function FormatsIsland() {
  const [saved, setSaved] = useState<Format[]>([]);
  useEffect(() => {
    createBrowserConnection().savedFormats?.().then(setSaved).catch(() => {});
  }, []);
  return (
    <FormatGallery
      formats={[...saved, ...listFormats()]}
      pickLabel="Open in the designer"
      onPick={(format, printer) => location.assign(withBase(`/label/#format=${format.id}&printer=${printer}`))}
    />
  );
}
