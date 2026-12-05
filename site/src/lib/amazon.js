// Amazon Associates: every Amazon link carries the tag, and every page that
// shows one says so (Amazon requires the disclosure).
export const AMAZON_TAG = "apresmoi-20";
export const AMAZON_DISCLOSURE = "As an Amazon Associate I earn from qualifying purchases.";

/** A product page on amazon.com, with the tag. */
export const amazonProduct = (asin) => `https://www.amazon.com/dp/${asin}?tag=${AMAZON_TAG}`;

/** Listings checked on 2026-12-05. Sellers relabel these printers, so recheck now and then. */
export const PRINTER_ASINS = {
  pm290: "B0FLXNYD1G", // TYPONOS PM290 mini sticker printer with 3 rolls
  hp6: "B0CYC6HMZ5", // vretti HP6C Bluetooth label maker with tape
};
