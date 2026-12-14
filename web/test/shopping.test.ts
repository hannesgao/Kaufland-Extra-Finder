import { describe, expect, it } from "vitest";
import { NO_DEPARTMENT, type Offer } from "../src/offers";
import {
  addOffer,
  addText,
  clearList,
  emptyList,
  EXPORT_FORMAT,
  exportList,
  groupItems,
  hasOffer,
  itemStatus,
  loadList,
  MAX_ITEMS,
  MAX_QUANTITY,
  mergeItems,
  OWN_ENTRIES,
  parseList,
  planTrips,
  readExport,
  refreshOffer,
  removeItem,
  removeItems,
  removeOffer,
  replaceList,
  saveList,
  setLayout,
  setNote,
  setQuantity,
  setStore,
  STORAGE_KEY,
  storesDiffer,
  type ShoppingList,
} from "../src/shopping";

const SATURDAY = "2026-11-14";

function offer(key: string, fields: Partial<Offer> = {}): Offer {
  return {
    key,
    klNr: key.split("|")[0] ?? "",
    title: "MÜLLER",
    subtitle: "Müllermilch",
    price: "0.59",
    oldPrice: "1.49",
    multiBuy: [],
    salesFrom: "2026-11-09",
    salesTo: "2026-11-14",
    thumbnail: "https://kaufland.media.schwarz/is/image/schwarz/1?a",
    department: "Molkereiprodukte, Fette",
    sections: ["Molkereiprodukte, Fette"],
    ...fields,
  };
}

const MILK = offer("1|2026-11-08");
const BEER = offer("3|2026-11-08", { department: "Getränke, Spirituosen" });
const PROMO = offer("5|2026-11-08"); // only in promotion categories
delete PROMO.department;
const STORE = {
  id: "DE4443",
  name: "Karlsruhe-Oststadt",
  street: "Durlacher Allee 111",
  plz: "76137",
  city: "Karlsruhe",
};

function sample(): ShoppingList {
  let list = setStore(emptyList(), STORE);
  list = addOffer(list, MILK, "a");
  list = addText(list, "  Brot   vom Bäcker ", "b");
  return addOffer(list, BEER, "c");
}

describe("editing", () => {
  it("adds an offer once and free text trimmed", () => {
    const list = sample();
    expect(list.items.map((i) => i.offer?.key ?? i.text)).toEqual([
      MILK.key,
      "Brot vom Bäcker",
      BEER.key,
    ]);
    expect(addOffer(list, MILK, "d")).toBe(list);
    expect(addText(list, "   ", "d")).toBe(list);
    expect(hasOffer(list, BEER.key)).toBe(true);
  });

  it("stops at the maximum", () => {
    let list = emptyList();
    for (let i = 0; i < MAX_ITEMS + 5; i++) list = addText(list, `Eintrag ${String(i)}`, String(i));
    expect(list.items).toHaveLength(MAX_ITEMS);
    expect(addOffer(list, MILK, "x")).toBe(list);
  });

  it("changes quantity within limits, note, and removes", () => {
    let list = setQuantity(sample(), "a", 3);
    expect(list.items[0]?.quantity).toBe(3);
    expect(setQuantity(list, "a", 0).items[0]?.quantity).toBe(1);
    expect(setQuantity(list, "a", 500).items[0]?.quantity).toBe(MAX_QUANTITY);
    list = setNote(list, "b", "geschnitten");
    expect(list.items[1]?.note).toBe("geschnitten");
    expect(removeItem(list, "b").items.map((i) => i.id)).toEqual(["a", "c"]);
    expect(removeOffer(list, MILK.key).items.map((i) => i.id)).toEqual(["b", "c"]);
    expect(removeItems(list, new Set(["a", "c"])).items.map((i) => i.id)).toEqual(["b"]);
    expect(removeItems(list, new Set(["a", "c"])).store).toEqual(STORE);
    expect(removeItems(list, new Set(["zzz"]))).toBe(list);
    expect(clearList(list).items).toEqual([]);
    expect(clearList(list).store).toEqual(STORE);
  });
});

describe("storage", () => {
  function memory(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
  }

  it("round-trips a list", () => {
    const store = memory();
    const list = setLayout(setQuantity(sample(), "a", 2), "liste");
    expect(saveList(store, list)).toBe(true);
    expect(loadList(store)).toEqual(list);
  });

  it("survives missing or failing storage", () => {
    expect(loadList(null)).toEqual(emptyList());
    expect(saveList(null, sample())).toBe(false);
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(loadList(broken)).toEqual(emptyList());
    expect(saveList(broken, sample())).toBe(false);
  });

  it("drops what it cannot read instead of failing", () => {
    expect(parseList("not json")).toEqual(emptyList());
    expect(parseList("[1]")).toEqual(emptyList());
    const stored = {
      store: { id: "nope" },
      layout: "poster",
      items: [
        { id: "a", quantity: 2, note: "x", offer: MILK },
        { id: "b", quantity: "many", text: "Brot" },
        { id: "c", offer: { key: "x" } }, // neither a full offer nor text
        { quantity: 1, text: "ohne id" },
        "junk",
      ],
    };
    const list = parseList(JSON.stringify(stored));
    expect(list.store).toBeNull();
    expect(list.layout).toBe("kacheln");
    expect(list.items).toEqual([
      { id: "a", quantity: 2, note: "x", offer: MILK },
      { id: "b", quantity: 1, note: "", text: "Brot" },
    ]);
  });

  it("does not keep a stored picture URL that is not https", () => {
    const bad = { ...MILK, thumbnail: "javascript:alert(1)", thumbnail2x: "http://example.org/x" };
    const list = parseList(
      JSON.stringify({ items: [{ id: "a", quantity: 1, note: "", offer: bad }] }),
    );
    expect(list.items[0]?.offer).not.toHaveProperty("thumbnail");
    expect(list.items[0]?.offer).not.toHaveProperty("thumbnail2x");
  });

  it("uses one storage key", () => {
    const store = memory();
    saveList(store, sample());
    expect(store.getItem(STORAGE_KEY)).toContain("Karlsruhe-Oststadt");
  });
});

describe("itemStatus", () => {
  const [milk, bread] = sample().items;
  if (!milk || !bread) throw new Error("sample list is too short");
  const current = (...offers: Offer[]) => new Map(offers.map((o) => [o.key, o]));

  it("is ok for free text and unchanged offers", () => {
    expect(itemStatus(bread, current(), SATURDAY)).toEqual({ kind: "ok" });
    expect(itemStatus(milk, current(MILK), SATURDAY)).toEqual({ kind: "ok" });
  });

  it("only judges the dates while the offers are not loaded", () => {
    expect(itemStatus(milk, null, SATURDAY)).toEqual({ kind: "ok" });
    expect(itemStatus(milk, null, "2026-11-15")).toEqual({ kind: "expired" });
  });

  it("tells expired, gone and changed apart", () => {
    expect(itemStatus(milk, current(MILK), "2026-11-15")).toEqual({ kind: "expired" });
    expect(itemStatus(milk, current(BEER), SATURDAY)).toEqual({ kind: "gone" });
    const dearer = { ...MILK, price: "0.69" };
    expect(itemStatus(milk, current(dearer), SATURDAY)).toEqual({
      kind: "changed",
      current: dearer,
    });
  });

  it("is ok again once the change is taken over", () => {
    const dearer = { ...MILK, price: "0.69" };
    const [updated] = refreshOffer(sample(), "a", dearer).items;
    if (!updated) throw new Error("no item");
    expect(itemStatus(updated, current(dearer), SATURDAY)).toEqual({ kind: "ok" });
  });
});

describe("groupItems", () => {
  it("groups by department in Kaufland's order, promotions and own entries last", () => {
    let list = addOffer(sample(), PROMO, "d");
    list = addOffer(list, offer("7|2026-11-08", { department: "Obst, Gemüse, Pflanzen" }), "e");
    expect(groupItems(list.items).map((g) => [g.title, g.items.map((i) => i.id)])).toEqual([
      ["Obst, Gemüse, Pflanzen", ["e"]],
      ["Molkereiprodukte, Fette", ["a"]],
      ["Getränke, Spirituosen", ["c"]],
      [NO_DEPARTMENT, ["d"]],
      [OWN_ENTRIES, ["b"]],
    ]);
  });
});

describe("planTrips", () => {
  const item = (id: string, salesFrom: string, salesTo: string) => ({
    id,
    quantity: 1,
    note: "",
    offer: offer(`${id}|x`, { salesFrom, salesTo }),
  });
  const text = { id: "t", quantity: 1, note: "", text: "Brot" };
  const plan = (items: Parameters<typeof planTrips>[0], today = "2026-11-09") => {
    const { trips, other } = planTrips(items, today);
    return {
      trips: trips.map((t) => `${t.from}..${t.to}: ${t.items.map((i) => i.id).join(",")}`),
      other: other.map((i) => i.id),
    };
  };

  it("puts offers that share a day on one trip, on the days all of them apply", () => {
    const week = item("a", "2026-11-09", "2026-11-14");
    const thursday = item("b", "2026-11-12", "2026-11-14");
    const friday = item("c", "2026-11-13", "2026-11-14");
    expect(plan([week, thursday])).toEqual({
      trips: ["2026-11-12..2026-11-14: a,b"],
      other: [],
    });
    // The list order stays
    expect(plan([friday, text, week, thursday])).toEqual({
      trips: ["2026-11-13..2026-11-14: c,a,b"],
      other: ["t"],
    });
  });

  it("needs a trip per week, and two in a week when no day fits all", () => {
    const week = item("a", "2026-11-09", "2026-11-14");
    const next = item("n", "2026-11-16", "2026-11-21");
    expect(plan([next, week]).trips).toEqual([
      "2026-11-09..2026-11-14: a",
      "2026-11-16..2026-11-21: n",
    ]);
    const early = item("e", "2026-11-09", "2026-11-11");
    const late = item("l", "2026-11-12", "2026-11-14");
    // The offer of the whole week goes with the first trip
    expect(plan([late, week, early]).trips).toEqual([
      "2026-11-09..2026-11-11: a,e",
      "2026-11-12..2026-11-14: l",
    ]);
  });

  it("leaves free-text entries and ended offers out of the trips", () => {
    const ended = item("x", "2026-11-02", "2026-11-07");
    expect(plan([ended, text])).toEqual({ trips: [], other: ["x", "t"] });
    expect(plan([])).toEqual({ trips: [], other: [] });
  });
});

describe("export and import", () => {
  const STAMP = "2026-12-14T09:00:00.000Z";
  const file = (list: unknown, more: Record<string, unknown> = {}) =>
    JSON.stringify({ format: EXPORT_FORMAT, version: 1, list, ...more });

  it("reads back what it exported", () => {
    const list = setLayout(sample(), "liste");
    const result = readExport(exportList(list, STAMP));
    expect(result).toEqual({ ok: true, list, foreign: 0, unreadable: 0 });
    expect(JSON.parse(exportList(list, STAMP))).toMatchObject({
      format: "kef.einkaufszettel",
      version: 1,
      exportedAt: STAMP,
    });
  });

  it("rejects other files and files of a later format", () => {
    expect(readExport("no json")).toEqual({ ok: false, reason: "invalid" });
    expect(readExport("[]")).toEqual({ ok: false, reason: "invalid" });
    expect(readExport(JSON.stringify(sample()))).toEqual({ ok: false, reason: "invalid" });
    expect(readExport(JSON.stringify({ format: EXPORT_FORMAT, version: 1 }))).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(readExport(file(sample(), { version: "1" }))).toEqual({ ok: false, reason: "invalid" });
    expect(readExport(file(sample(), { version: 2 }))).toEqual({ ok: false, reason: "newer" });
  });

  it("leaves out offers of other retailers and counts what it cannot read", () => {
    const list = sample();
    const leaflet = { id: "l", quantity: 1, note: "", offer: { ...BEER, key: "x", leaflet: {} } };
    const broken = { id: "z", quantity: 1, note: "" };
    const result = readExport(file({ ...list, items: [...list.items, leaflet, broken, 7] }));
    expect(result).toMatchObject({ ok: true, foreign: 1, unreadable: 2 });
    expect(result.ok && result.list.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });

  it("checks the content like stored data", () => {
    const evil = { ...MILK, thumbnail: "javascript:alert(1)" };
    const result = readExport(
      file({ store: { id: "x" }, layout: "?", items: [{ id: "a", quantity: 500, offer: evil }] }),
    );
    expect(result.ok && result.list).toMatchObject({ store: null, layout: "kacheln" });
    const [item] = result.ok ? result.list.items : [];
    expect(item?.quantity).toBe(MAX_QUANTITY);
    expect(item?.offer?.thumbnail).toBeUndefined();
  });

  it("adds only what the list lacks, with ids of its own", () => {
    const list = sample();
    let n = 0;
    const imported = [
      { id: "a", quantity: 3, note: "", offer: MILK },
      { id: "b", quantity: 1, note: "", text: "Brot vom Bäcker" },
      { id: "c", quantity: 2, note: "kalt", offer: PROMO },
      { id: "d", quantity: 1, note: "", text: "Eier" },
      { id: "e", quantity: 1, note: "", text: "Eier" },
    ];
    const merged = mergeItems(list, imported, () => `new${String(++n)}`);
    expect(merged).toMatchObject({ added: 2, duplicates: 3, overflow: 0 });
    expect(merged.list.store).toEqual(STORE);
    expect(merged.list.items.map((i) => [i.id, i.quantity])).toEqual([
      ["a", 1],
      ["b", 1],
      ["c", 1],
      ["new1", 2],
      ["new2", 1],
    ]);
    expect(mergeItems(list, imported.slice(0, 2), () => "x").list).toBe(list);
  });

  it("stops at the size of the list", () => {
    const many = Array.from({ length: MAX_ITEMS + 5 }, (_, i) => ({
      id: String(i),
      quantity: 1,
      note: "",
      text: `Eintrag ${String(i)}`,
    }));
    const merged = mergeItems(sample(), many, () => "n");
    expect(merged.list.items).toHaveLength(MAX_ITEMS);
    expect(merged).toMatchObject({ added: MAX_ITEMS - 3, overflow: 8 });
  });

  it("replaces the list and knows lists of two stores", () => {
    const other = { ...sample(), store: { ...STORE, id: "DE8530" } };
    expect(storesDiffer(sample(), other)).toBe(true);
    expect(storesDiffer(sample(), sample())).toBe(false);
    expect(storesDiffer(sample(), { ...other, store: null })).toBe(false);
    expect(replaceList(sample(), other).store?.id).toBe("DE8530");
    expect(replaceList(sample(), { ...emptyList(), split: false })).toMatchObject({
      store: STORE,
      split: false,
      items: [],
    });
  });
});
