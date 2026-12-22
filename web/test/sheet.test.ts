import { describe, expect, it } from "vitest";
import { asPdfImage, jpegInfo, loadPdfImages } from "../src/export/jpeg";
import type { PdfImage } from "../src/export/pdfdoc";
import {
  sheetLayout,
  sheetPageCount,
  sheetPictures,
  sheetSections,
  sheetSource,
  sheetTitle,
  type SheetOptions,
} from "../src/export/sheet";
import type { Offer } from "../src/offers";
import { emptyList, parseList, setSplit, type ListItem } from "../src/shopping";

const SUNDAY = "2026-11-15";
const STORE = {
  id: "DE4443",
  name: "Karlsruhe-Oststadt",
  street: "Durlacher Allee 111",
  plz: "76137",
  city: "Karlsruhe",
};

function offer(n: number, fields: Partial<Offer> = {}): Offer {
  return {
    key: `${String(n)}|2026-11-15`,
    klNr: String(n),
    title: "MÜLLER",
    subtitle: `Müllermilch ${String(n)}`,
    price: "0.59",
    oldPrice: "1.49",
    unit: "je 400-ml-Fl.",
    basePrice: "1 l = 1.48",
    description: "versch. Sorten, gekühlt (+ 0.25 Pfand)",
    multiBuy: [],
    salesFrom: "2026-11-16",
    salesTo: "2026-11-21",
    thumbnail: `https://kaufland.media.schwarz/is/image/schwarz/${String(n)}?small`,
    thumbnail2x: `https://kaufland.media.schwarz/is/image/schwarz/${String(n)}?large`,
    department: n % 2 ? "Molkereiprodukte, Fette" : "Tiefkühlkost",
    sections: [],
    ...fields,
  };
}

function item(n: number, fields: Partial<Offer> = {}): ListItem {
  return { id: `i${String(n)}`, quantity: 1, note: "", offer: offer(n, fields) };
}

const text = (n: number, entry: string): ListItem => ({
  id: `t${String(n)}`,
  quantity: 1,
  note: "",
  text: entry,
});

function options(items: ListItem[], fields: Partial<SheetOptions> = {}): SheetOptions {
  return {
    store: STORE,
    items,
    layout: "kacheln",
    split: true,
    generatedAt: new Date("2026-11-15T18:18:00+01:00"),
    today: SUNDAY,
    ...fields,
  };
}

const many = (count: number, fields: Partial<Offer> = {}) =>
  Array.from({ length: count }, (_, n) => item(n, fields));

/** The smallest header `jpegInfo` reads: SOI, an APP0 segment, then the frame header. */
function jpeg(width: number, height: number, components = 3, marker = 0xc0): Uint8Array {
  return Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x04,
    0x4a,
    0x46,
    0xff,
    marker,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    components,
    1,
    0x11,
    0,
  ]);
}

describe("jpegInfo", () => {
  it("reads size and components from the frame header", () => {
    expect(jpegInfo(jpeg(322, 625))).toEqual({
      width: 322,
      height: 625,
      components: 3,
      precision: 8,
    });
    // Progressive JPEGs have another frame marker.
    expect(jpegInfo(jpeg(150, 150, 1, 0xc2))?.components).toBe(1);
  });

  it("rejects what is not a JPEG", () => {
    expect(jpegInfo(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(jpegInfo(new Uint8Array(0))).toBeNull();
    expect(jpegInfo(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
  });

  it("takes grey and colour pictures only", () => {
    expect(asPdfImage(jpeg(10, 20))?.height).toBe(20);
    expect(asPdfImage(jpeg(10, 20, 4))).toBeNull(); // CMYK
  });
});

describe("loadPdfImages", () => {
  it("loads every URL once and leaves out failures", async () => {
    const asked: string[] = [];
    const images = await loadPdfImages(["a", "b", "a", "c"], (url) => {
      asked.push(url);
      return Promise.resolve(url === "b" ? null : asPdfImage(jpeg(10, 10)));
    });
    expect(asked.sort()).toEqual(["a", "b", "c"]);
    expect([...images.keys()].sort()).toEqual(["a", "c"]);
  });
});

describe("sheetSections", () => {
  const items = [
    item(1),
    item(2, { salesFrom: "2026-11-19" }),
    text(1, "Brot"),
    item(3, { salesFrom: "2026-11-20" }),
    item(4, { salesFrom: "2026-11-19" }),
    item(5, { salesFrom: "2026-11-09", salesTo: "2026-11-14" }), // ended
  ];

  it("gives every start day a section, in the order of the days", () => {
    const sections = sheetSections(items, true);
    expect(sections.map((s) => s.heading)).toEqual([
      "Gültig ab Mo, 09.11.",
      "Gültig ab Mo, 16.11.",
      "Gültig ab Do, 19.11.",
      "Gültig ab Fr, 20.11.",
    ]);
    expect(sections.map((s) => s.items.map((i) => i.id))).toEqual([
      ["i5", "t1"], // own entries go first
      ["i1"],
      ["i2", "i4"],
      ["i3"],
    ]);
  });

  it("is one section without a heading when the list is not split", () => {
    expect(sheetSections(items, false)).toEqual([{ heading: null, items }]);
    expect(sheetSections([text(1, "Brot")], true)).toEqual([
      { heading: null, items: [text(1, "Brot")] },
    ]);
  });
});

describe("sheet layout", () => {
  it("has no page for an empty list", () => {
    expect(sheetPageCount(options([]))).toBe(0);
  });

  /** Check boxes of a page of rows: [x, y] in PDF units, in drawing order. */
  const boxes = (source: string): [number, number][] =>
    (source.match(/\d+\.?\d* \d+\.?\d* 9\.2 9\.2 re S/g) ?? []).map((m) => {
      const [x = "", y = ""] = m.split(" ");
      return [Number(x), Number(y)];
    });

  const days = ["2026-11-16", "2026-11-19", "2026-11-20"];
  /** `counts[n]` offers that start on the n-th day. */
  const spread = (...counts: number[]): ListItem[] =>
    counts.flatMap((count, d) =>
      Array.from({ length: count }, (_, n) => item(d * 100 + n, { salesFrom: days[d] ?? "" })),
    );
  /** The bands of every page, top to bottom. */
  const bands = (sheet: SheetOptions): string[][] =>
    sheetSource(sheet, new Map())
      .split("/Type /Page ")
      .slice(0, -1) // a page's content comes before its page object
      .map((page) => page.match(/G\\374ltig ab \w+, [\d.]+(?: \\\(Fortsetzung\\\))?/g) ?? []);

  it.each(["kacheln", "liste"] as const)("sets the start days on one page (%s)", (layout) => {
    const sheet = options(spread(1, 2, 1), { layout });
    expect(sheetPageCount(sheet)).toBe(1);
    expect(sheetPageCount({ ...sheet, split: false })).toBe(1);
    expect(bands(sheet)).toEqual([
      ["G\\374ltig ab Mo, 16.11.", "G\\374ltig ab Do, 19.11.", "G\\374ltig ab Fr, 20.11."],
    ]);
    expect(bands({ ...sheet, split: false })).toEqual([[]]);
  });

  it("is the same sheet on whatever day it is made", () => {
    for (const layout of ["kacheln", "liste"] as const) {
      const sheet = options(spread(4, 3, 2), { layout, generatedAt: null });
      const made = ["2026-11-15", "2026-11-19", "2026-11-21"].map((today) =>
        sheetSource({ ...sheet, today }, new Map()),
      );
      expect(new Set(made).size).toBe(1);
    }
  });

  it.each(["kacheln", "liste"] as const)(
    "goes on with a start day under its band on the next page (%s)",
    (layout) => {
      const sheet = options(spread(4, 30, 3), { layout });
      const { pages, ends, bottom } = sheetLayout(sheet);
      const split = bands(sheet);
      expect(pages).toBe(split.length);
      expect(pages).toBeLessThanOrEqual(sheetPageCount({ ...sheet, split: false }) + 1);
      expect(split[0]).toEqual(["G\\374ltig ab Mo, 16.11.", "G\\374ltig ab Do, 19.11."]);
      expect(split[1]?.[0]).toBe("G\\374ltig ab Do, 19.11. \\(Fortsetzung\\)");
      expect(split.at(-1)?.at(-1)).toBe("G\\374ltig ab Fr, 20.11.");
      for (const end of ends.slice(0, -1)) expect(Math.abs(end - bottom)).toBeLessThan(0.01);
      for (const end of ends) expect(end).toBeLessThanOrEqual(bottom + 0.01);
    },
  );

  it("spreads the rows of a start day over both columns", () => {
    const sheet = options(spread(4, 6), { layout: "liste" });
    const all = boxes(sheetSource(sheet, new Map()));
    const xs = [...new Set(all.map(([x]) => x))];
    expect(xs).toHaveLength(2);
    expect(xs.map((x) => all.filter(([at]) => at === x).length)).toEqual([5, 5]);
  });

  it.each(["kacheln", "liste"] as const)("fills every page but the last (%s)", (layout) => {
    for (const count of layout === "kacheln" ? [10, 23, 40, 77] : [40, 77, 120]) {
      const { pages, ends, bottom } = sheetLayout(options(many(count), { layout }));
      expect(pages).toBeGreaterThan(1);
      for (const end of ends.slice(0, -1)) expect(Math.abs(end - bottom)).toBeLessThan(0.01);
      for (const end of ends) expect(end).toBeLessThanOrEqual(bottom + 0.01);
    }
  });

  it("leaves the room below a short list empty", () => {
    const { pages, ends, bottom } = sheetLayout(options(many(3)));
    expect(pages).toBe(1);
    expect(ends[0]).toBeLessThan(bottom / 2);
  });

  it("keeps a short list of rows in the left column", () => {
    const { pages, ends, bottom } = sheetLayout(options(many(8), { layout: "liste" }));
    expect(pages).toBe(1);
    expect(ends[0]).toBeLessThan(bottom);
    const source = sheetSource(options(many(8), { layout: "liste" }), new Map());
    expect(new Set(boxes(source).map(([x]) => x)).size).toBe(1);
  });

  it("fills the left column of rows before the right one, on shared lines", () => {
    // Rows of different heights; fewer than two full columns.
    const long = "Beschreibung mit vielen Worten ".repeat(6);
    const items = Array.from({ length: 13 }, (_, i) =>
      item(i + 1, i % 5 === 0 ? { description: long } : {}),
    );
    const { pages, ends, bottom } = sheetLayout(options(items, { layout: "liste" }));
    expect(pages).toBe(1);
    // The left column ends exactly at the bottom of the page.
    expect(ends[0]).toBeCloseTo(bottom, 1);
    const all = boxes(sheetSource(options(items, { layout: "liste" }), new Map()));
    const [leftX] = [...new Set(all.map(([x]) => x))].sort((a, b) => a - b);
    const left = all.filter(([x]) => x === leftX).map(([, y]) => y);
    const right = all.filter(([x]) => x !== leftX).map(([, y]) => y);
    expect(left.length).toBeGreaterThan(right.length);
    expect(right.length).toBeGreaterThan(0);
    // Every row on the right starts where one on the left does.
    for (const y of right) expect(left).toContain(y);
  });

  it("puts sixteen rows on every page, whatever they say", () => {
    const long = "Beschreibung mit vielen Worten ".repeat(6);
    const items = Array.from({ length: 40 }, (_, i) => ({
      ...item(i + 1, i % 3 === 0 ? { description: long } : {}),
      note: i % 4 === 0 ? long : "",
    }));
    const sheet = options(items, { layout: "liste", split: false });
    const { pages, ends, bottom } = sheetLayout(sheet);
    expect(pages).toBe(3);
    expect(ends[0]).toBeCloseTo(bottom, 1);
    expect(ends[1]).toBeCloseTo(bottom, 1);
    expect(ends[2]).toBeLessThanOrEqual(bottom + 0.01);
    expect(boxes(sheetSource(sheet, new Map()))).toHaveLength(40);
  });

  it("keeps long texts on the page", () => {
    const long = "Sehr langer Name ohne Ende ".repeat(12);
    const items = [
      item(1, { subtitle: long, description: long, multiBuy: ["3 Stück", long] }),
      { ...text(1, "Donaudampfschifffahrtsgesellschaftskapitänsmütze".repeat(3)), note: long },
    ];
    for (const layout of ["kacheln", "liste"] as const) {
      const { pages, ends, bottom } = sheetLayout(options(items, { layout }));
      expect(pages).toBe(1);
      expect(ends[0]).toBeLessThan(bottom);
    }
  });
});

describe("sheetSource", () => {
  const picture: PdfImage = { data: jpeg(322, 322), width: 322, height: 322, components: 3 };

  it("is a PDF with the texts and only the pictures that are drawn", () => {
    const items = [item(1), item(2, { salesFrom: "2026-11-19" }), text(1, "Brot (frisch)")];
    const [first] = sheetPictures(items, "kacheln");
    const images = new Map([
      [first ?? "", picture],
      ["https://kaufland.media.schwarz/unused", picture],
    ]);
    const source = sheetSource(options(items), images);
    expect(source.startsWith("%PDF-1.4")).toBe(true);
    expect(source.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(source.match(/\/Type \/Page /g)).toHaveLength(1);
    expect(source.match(/\/Filter \/DCTDecode/g)).toHaveLength(1);
    expect(source).toContain("(Einkaufszettel)");
    expect(source).toContain("(G\\374ltig ab Do, 19.11.)");
    expect(source).toContain("(M\\374llermilch 1)");
    expect(source).toContain("(Brot \\(frisch\\))");
    // The band names the day, so its offers are not marked again.
    expect(source).not.toContain("(erst ab Do.)");
    expect(sheetSource(options(items, { split: false }), images)).toContain("(erst ab Do.)");
    expect(source).toContain("(Seite 1/1)");
    // Every byte is a byte: nothing above 255 slipped in.
    expect(/[\u0100-\uffff]/.test(source)).toBe(false);
  });

  it("uses the large picture on cards and the small one in rows", () => {
    expect(sheetPictures([item(1), text(1, "Brot")], "kacheln")).toEqual([offer(1).thumbnail2x]);
    expect(sheetPictures([item(1), item(1)], "liste")).toEqual([offer(1).thumbnail]);
  });

  it("names the store in the title", () => {
    expect(sheetTitle(STORE)).toBe("Einkaufszettel Kaufland Karlsruhe-Oststadt");
    expect(sheetTitle(null)).toBe("Einkaufszettel");
  });
});

describe("split setting", () => {
  it("is on by default and stored with the list", () => {
    expect(emptyList().split).toBe(true);
    expect(parseList("{}").split).toBe(true);
    const off = setSplit(emptyList(), false);
    expect(parseList(JSON.stringify(off)).split).toBe(false);
  });
});

describe("the estimated sum on the sheet", () => {
  const texts = (source: string): string[] =>
    [...source.matchAll(/\((.*?)\) Tj/g)].map((match) => (match[1] ?? "").replaceAll("\\240", " "));
  const sums = (sheet: SheetOptions): string[] =>
    texts(sheetSource(sheet, new Map())).filter((line) => line.startsWith("ca."));

  it.each(["kacheln", "liste"] as const)("ends the list, once (%s)", (layout) => {
    // 30 offers at 0,59 € and 0,25 € deposit each.
    const sheet = options(many(30), { layout, split: false });
    const all = texts(sheetSource(sheet, new Map()));
    expect(all.filter((line) => line === "Gesch\\344tzte Summe")).toHaveLength(1);
    expect(sums(sheet)).toEqual(["ca. 25,20 \\200"]);
    expect(all.some((line) => line.includes("inkl. 7,50 \\200 Pfand"))).toBe(true);
    const { ends, bottom } = sheetLayout(sheet);
    for (const end of ends) expect(end).toBeLessThanOrEqual(bottom + 0.01);
  });

  it("stands in the band of every start day as well", () => {
    const items = [
      item(1),
      item(2, { salesFrom: "2026-11-19", price: "2.00", description: "gekühlt" }),
      item(3, { salesFrom: "2026-11-19", price: "5.99", unit: "je kg", description: "roh" }),
    ];
    const sheet = options(items);
    const source = sheetSource(sheet, new Map());
    expect(texts(source)).toContain("1 Eintrag \\267 ca. 0,84 \\200");
    expect(texts(source)).toContain("2 Eintr\\344ge \\267 ca. 2,00 \\200");
    expect(sums(sheet)).toEqual(["ca. 2,84 \\200"]);
    expect(texts(source).some((line) => line.includes("1 Eintrag ohne Gewicht"))).toBe(true);
  });

  it("prints the weight that is entered with the quantity", () => {
    const meat = { ...item(3, { price: "5.99", unit: "je kg" }), weight: 750, quantity: 2 };
    const source = sheetSource(options([meat], { layout: "liste" }), new Map());
    expect(texts(source).some((line) => line.startsWith("2\\327 750 g"))).toBe(true);
  });

  it("is left out when nothing has a price", () => {
    const unpriced = offer(2);
    delete unpriced.price;
    const sheet = options([text(1, "Brot"), { ...item(2), offer: unpriced }]);
    expect(sheetSource(sheet, new Map())).not.toContain("Summe");
  });

  it.each(["kacheln", "liste"] as const)("keeps the pages before it full (%s)", (layout) => {
    for (const count of [16, 18, 32, 40, 48]) {
      const { pages, ends, bottom } = sheetLayout(options(many(count), { layout }));
      for (const end of ends.slice(0, -1)) expect(Math.abs(end - bottom)).toBeLessThan(0.01);
      expect(ends.at(-1)).toBeLessThanOrEqual(bottom + 0.01);
      expect(pages).toBe(ends.length);
    }
  });
});
