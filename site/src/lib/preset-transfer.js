// Hands a gallery card's ASCII art to the print app across a page
// navigation (gallery.astro -> index.astro). sessionStorage rather than a
// query param: the art can be a few KB and would round-trip through the URL
// bar and history for no reason.

const KEY = "inkless:pending-preset";

export function queuePresetForApp(art) {
  sessionStorage.setItem(KEY, art);
}

export function takePendingPreset() {
  const art = sessionStorage.getItem(KEY);
  if (art !== null) sessionStorage.removeItem(KEY);
  return art;
}
