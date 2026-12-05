// Amazon Associates: every Amazon link carries the tag, and every page that
// shows one says so (Amazon requires the disclosure).
export const AMAZON_TAG = "apresmoi-20";
export const AMAZON_DISCLOSURE = "As an Amazon Associate I earn from qualifying purchases.";

/** An Amazon search for a product, with the tag. */
export const amazonSearch = (query) => `https://www.amazon.com/s?k=${encodeURIComponent(query).replace(/%20/g, "+")}&tag=${AMAZON_TAG}`;
