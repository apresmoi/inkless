// @ts-check
// Shared printer catalog: hardware specs, Amazon buy & paper refill links, and
// community onboarding info. Used by the website, docs, console picker, and skill.

export const AMAZON_TAG = "apresmoi-20";
export const AMAZON_DISCLOSURE = "As an Amazon Associate I earn from qualifying purchases.";
export const ADAPT_PRINTER_ISSUE_URL = "https://github.com/apresmoi/inkless/issues/new?template=add-printer.yml";
export const ADAPT_PRINTER_PROMPT =
  "Can I adapt my Bluetooth thermal printer to inkless? Read https://inkless.sh/skill.md and follow the 'Adapt your printer to inkless' section: help me probe my paired printer, capture a reference print if needed, collect its Amazon printer and paper refill links, and open a PR or GitHub issue on apresmoi/inkless.";

/** A product page on Amazon, with the associate tag. @param {string} asin @param {string} [host] */
export const amazonProduct = (asin, host = "www.amazon.com") => `https://${host}/dp/${asin}?tag=${AMAZON_TAG}`;

/** A targeted Amazon search URL with the associate tag (resilient for refill packs). @param {string} query @param {string} [host] */
export const amazonSearch = (query, host = "www.amazon.com") => `https://${host}/s?k=${encodeURIComponent(query)}&tag=${AMAZON_TAG}`;

/** Turn an Amazon link entry ({ asin } or { query }) into a tagged URL. @param {{ asin?: string, query?: string, host?: string }} entry */
export const amazonLink = (entry) => (entry.asin ? amazonProduct(entry.asin, entry.host) : amazonSearch(entry.query ?? "", entry.host));

/** Listings checked on 2026-12-06. Sellers relabel these printers, so check the model before buying. */
export const PRINTER_ASINS = {
  pm290: "B0FLXNYD1G", // TYPONOS PM290 mini sticker printer with 3 rolls
  hp6: "B0F6L6CLPL", // VCKHRRY HP6-C Bluetooth 12 mm label maker (amazon.de; US B0CYC6HMZ5 out of stock)
  jd166: "B0H751BVYJ", // JADENS JD-166 portable A4 thermal printer (amazon.de)
};

/**
 * @typedef {{ asin?: string, query?: string, host?: string, label: string, detail?: string }} AmazonItem
 * @typedef {object} PrinterCatalogEntry
 * @property {"pm290" | "hp6" | "jd166"} id
 * @property {string} name
 * @property {string[]} aliases
 * @property {string} also
 * @property {string} blurb
 * @property {string} shortMedia
 * @property {string} paper
 * @property {string} printArea
 * @property {string} dots
 * @property {string} imagePath  path under site root, e.g. "/printers/pm290.jpg"
 * @property {number} w  example label width in mm
 * @property {number} h  example label height in mm
 * @property {[string, string][]} specs
 * @property {{ printer: AmazonItem, refills: AmazonItem[] }} amazon
 */

/** @type {PrinterCatalogEntry[]} */
export const PRINTER_CATALOG = [
  {
    id: "pm290",
    name: "PM290",
    aliases: ["Labelnize", "TYPONOS"],
    also: "Also sold as Labelnize and TYPONOS",
    blurb: "A pocket sticker printer. Prints 48 mm wide on a roll, as long as you need.",
    shortMedia: "48 mm roll",
    paper: "54 mm sticker rolls",
    printArea: "48 mm wide, 5 to 500 mm long",
    dots: "384 wide, 8 per mm",
    imagePath: "/printers/pm290.jpg",
    w: 48,
    h: 30,
    specs: [
      ["Print width", "48 mm, 384 dots"],
      ["Paper", "54 mm sticker rolls"],
      ["Length", "5 to 500 mm"],
      ["Terminal", "Prints on macOS, Windows and Linux"],
      ["Browser", "Through npx inkless console"],
    ],
    amazon: {
      printer: { asin: PRINTER_ASINS.pm290, label: "Buy on Amazon" },
      refills: [
        { asin: "B0FLXV24TF", label: "54 mm paper refills", detail: "54 mm x 3.2 m self-adhesive thermal rolls (3-pack)" },
      ],
    },
  },
  {
    id: "hp6",
    name: "HP6-C",
    aliases: ["vretti HP6C", "VCKHRRY", "Xprinter HP6-C"],
    also: "Handheld 12 mm label maker",
    blurb: "Small labels on 12 mm tape. Great for cables, jars, boxes and shelves.",
    shortMedia: "36 x 12 mm tape",
    paper: "12 x 40 mm thermal tape",
    printArea: "36 x 12 mm",
    dots: "288 x 96",
    imagePath: "/printers/hp6.jpg",
    w: 36,
    h: 12,
    specs: [
      ["Label", "36 x 12 mm"],
      ["Dots", "288 x 96"],
      ["Tape", "12 x 40 mm thermal tape"],
      ["Terminal", "Prints on macOS, Windows and Linux"],
      ["Browser", "Through npx inkless console"],
    ],
    amazon: {
      printer: { asin: PRINTER_ASINS.hp6, host: "www.amazon.de", label: "Buy on Amazon" },
      refills: [
        { asin: "B0DJW6K87X", host: "www.amazon.de", label: "12 mm tape refills", detail: "12 x 40 mm waterproof thermal label tape (6 rolls)" },
      ],
    },
  },
  {
    id: "jd166",
    name: "JD-166",
    aliases: ["JADENS", "PD-A4", "PeriPage A40"],
    also: "JADENS portable A4 thermal printer (PeriPage family)",
    blurb: "A slim portable A4 thermal printer. Prints full sheets, checklists, diagrams and 1:1 3D pen blueprints.",
    shortMedia: "A4 sheet / roll",
    paper: "210 mm A4 / US Letter thermal paper",
    printArea: "208 mm wide (A4 208 x 297 mm, or 10 to 500 mm roll)",
    dots: "1664 wide, 8 per mm",
    imagePath: "/printers/jd166.jpg",
    w: 208,
    h: 297,
    specs: [
      ["Print width", "208 mm, 1664 dots"],
      ["Paper", "A4 / US Letter sheets or rolls"],
      ["Height", "A4 (297 mm), Letter (279 mm), or 10 to 500 mm"],
      ["Terminal", "Prints over BLE (no pairing on Mac) or SPP"],
      ["Browser", "Through npx inkless console"],
    ],
    amazon: {
      printer: { asin: PRINTER_ASINS.jd166, host: "www.amazon.de", label: "Buy on Amazon" },
      refills: [
        { query: "JADENS A4 thermal printer paper 210x297mm fanfold roll", label: "A4 thermal paper", detail: "210 x 297 mm A4 thermal paper rolls or fan-fold sheets" },
      ],
    },
  },
];

/** @param {string} id */
export const getPrinterCatalog = (id) => PRINTER_CATALOG.find((p) => p.id === id) ?? PRINTER_CATALOG[0];
