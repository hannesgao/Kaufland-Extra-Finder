// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  estimate,
  estimateText,
  itemCost,
  lowestPrice,
  measureOf,
  type Estimate,
} from "../src/estimate";
import type { Offer } from "../src/offers";
import { emptyList, exportList, parseList, readExport, setWeight } from "../src/shopping";
import type { ListItem } from "../src/shopping";
import { renderItem, weightCost, type ItemHandlers } from "../src/ui/shopping";

const MONDAY = "2026-11-16";

function offer(fields: Partial<Offer> = {}): Offer {
  return {
    key: `${fields.subtitle ?? "x"}|2026-11-15`,
    klNr: "1",
    title: "MARKE",
    subtitle: "Ding",
    price: "1.99",
    unit: "je 500-g-Packg.",
    multiBuy: [],
    salesFrom: "2026-11-16",
    salesTo: "2026-11-21",
    sections: [],
    ...fields,
  };
}

function item(fields: Partial<Offer> = {}, entry: Partial<ListItem> = {}): ListItem {
  return { id: fields.subtitle ?? "i", quantity: 1, note: "", offer: offer(fields), ...entry };
}

/** An offer that names no price. */
function unpriced(): ListItem {
  const rest = offer();
  delete rest.price;
  return { id: "u", quantity: 1, note: "", offer: rest };
}

const text: ListItem = { id: "t", quantity: 1, note: "", text: "Brot" };

describe("measureOf", () => {
  it("knows the offers whose price is for a weight", () => {
    expect(measureOf({ unit: "je kg" })).toEqual({ per: 1000, unit: "g" });
    expect(measureOf({ unit: "je 100 g" })).toEqual({ per: 100, unit: "g" });
    expect(measureOf({ unit: "je l" })).toEqual({ per: 1000, unit: "ml" });
  });

  it("takes packs for pieces", () => {
    for (const unit of ["je 100-g-Packg.", "je 1-l-Fl.", "je 1-kg-Netz", "je Stück", "je"]) {
      expect(measureOf({ unit })).toBeNull();
    }
    expect(measureOf({})).toBeNull();
  });
});

describe("lowestPrice", () => {
  it("is the price with the card where that is lower", () => {
    expect(lowestPrice({ price: "2.49", cardPrice: "1.99" })).toEqual({ cents: 199, card: true });
    expect(lowestPrice({ price: "1.99", cardPrice: "1.99" })).toEqual({ cents: 199, card: false });
    expect(lowestPrice({ cardPrice: "0.79" })).toEqual({ cents: 79, card: true });
    expect(lowestPrice({ price: "0.59" })).toEqual({ cents: 59, card: false });
  });

  it("is missing without a price that is a number", () => {
    expect(lowestPrice({})).toBeNull();
    expect(lowestPrice({ price: "ab 5" })).toBeNull();
  });
});

describe("itemCost", () => {
  it("multiplies the price by the quantity and adds the deposit of every piece", () => {
    const crate = item({ price: "11.99", description: "versch. Sorten (+ 3.10 Pfand)" });
    expect(itemCost({ ...crate, quantity: 2 }, MONDAY)).toEqual({
      kind: "priced",
      cents: 3018,
      deposit: 620,
      card: false,
    });
  });

  it("takes the price of a multi-buy offer as the price of all its pieces", () => {
    const pack = item({ price: "8.00", pack: { count: 12, each: "0.67", source: "leaflet" } });
    expect(itemCost({ ...pack, quantity: 2 }, MONDAY)).toMatchObject({ cents: 1600 });
  });

  it("waits for the weight of an offer sold by weight", () => {
    const meat = item({ price: "5.99", unit: "je kg" });
    expect(itemCost(meat, MONDAY)).toEqual({ kind: "unweighed" });
    expect(itemCost({ ...meat, weight: 750 }, MONDAY)).toMatchObject({ cents: 449 });
    expect(itemCost({ ...meat, weight: 750, quantity: 2 }, MONDAY)).toMatchObject({ cents: 898 });
    const cheese = item({ price: "1.29", unit: "je 100 g" });
    expect(itemCost({ ...cheese, weight: 250 }, MONDAY)).toMatchObject({ cents: 323 });
  });

  it("ignores a weight on an offer that is sold by the piece", () => {
    expect(itemCost(item({}, { weight: 250 }), MONDAY)).toMatchObject({ cents: 199 });
  });

  it("has no price for free text, offers without one and offers that have ended", () => {
    expect(itemCost(text, MONDAY)).toEqual({ kind: "unpriced" });
    expect(itemCost(unpriced(), MONDAY)).toEqual({ kind: "unpriced" });
    expect(itemCost(item(), "2026-11-22")).toEqual({ kind: "unpriced" });
  });
});

describe("estimate", () => {
  const items = [
    item({ subtitle: "a", price: "2.49", cardPrice: "1.99" }, { quantity: 2 }),
    item({ subtitle: "b", price: "0.59", description: "(+ 0.25 Pfand)" }),
    item({ subtitle: "c", price: "5.99", unit: "je kg" }),
    text,
  ];

  it("adds up what has a price and counts the rest", () => {
    expect(estimate(items, MONDAY)).toEqual<Estimate>({
      total: 398 + 59 + 25,
      deposit: 25,
      counted: 2,
      unweighed: 1,
      unpriced: 1,
      card: true,
    });
  });

  it("says what the sum rests on and what it lacks", () => {
    expect(estimateText(estimate(items, MONDAY))).toBe(
      "Geschätzte Summe: ca.\u00a04,82\u00a0€ (mit Kaufland Card, inkl. 0,25\u00a0€ Pfand). " +
        "Nicht eingerechnet: 1 Eintrag ohne Preis, 1 Eintrag ohne Gewicht.",
    );
    expect(estimateText(estimate([item()], MONDAY))).toBe(
      "Geschätzte Summe: ca.\u00a01,99\u00a0€.",
    );
  });

  it("says nothing when no entry has a price", () => {
    expect(estimateText(estimate([text], MONDAY))).toBeNull();
    expect(estimateText(estimate([], MONDAY))).toBeNull();
  });
});

describe("the weight of an entry", () => {
  const list = { ...emptyList(), items: [item({ unit: "je kg" })] };

  it("is set, rounded, and removed again", () => {
    expect(setWeight(list, "i", 499.6).items[0]?.weight).toBe(500);
    const emptied = setWeight(setWeight(list, "i", 500), "i", undefined);
    expect(emptied.items[0]).not.toHaveProperty("weight");
    expect(setWeight(list, "i", 0).items[0]).not.toHaveProperty("weight");
    expect(setWeight(list, "i", 1_000_000).items[0]).not.toHaveProperty("weight");
  });

  it("is stored and exported with the list", () => {
    const weighed = setWeight(list, "i", 750);
    expect(parseList(JSON.stringify(weighed)).items[0]?.weight).toBe(750);
    const read = readExport(exportList(weighed, "2026-11-16T10:00:00Z"));
    expect(read.ok && read.list.items[0]?.weight).toBe(750);
  });

  it("is dropped from stored data when it is no whole number of grams", () => {
    const raw = { ...list, items: [{ ...list.items[0], weight: "750" }] };
    expect(parseList(JSON.stringify(raw)).items[0]).not.toHaveProperty("weight");
  });
});

describe("an offer sold by weight on the list", () => {
  const handlers = (seen: (number | undefined)[]): ItemHandlers => ({
    onQuantity: () => undefined,
    onNote: () => undefined,
    onWeight: (_id, weight) => seen.push(weight),
    onRemove: () => undefined,
    onRefresh: () => undefined,
  });
  const meat = item({ subtitle: "Braten", price: "5.99", unit: "je kg" });

  it("asks for its weight and reports what is typed", () => {
    const seen: (number | undefined)[] = [];
    const row = renderItem(meat, { kind: "ok" }, handlers(seen), MONDAY);
    expect(row.querySelector(".zitem__cost")?.textContent).toContain("Gewicht eintragen");
    const input = row.querySelector<HTMLInputElement>(".zitem__weight input");
    expect(input?.value).toBe("");
    if (!input) return;
    for (const value of ["750", "", "-3"]) {
      input.value = value;
      input.dispatchEvent(new Event("change"));
    }
    expect(seen).toEqual([750, undefined, undefined]);
  });

  it("shows what the weight comes to", () => {
    expect(weightCost({ ...meat, weight: 750 }, MONDAY)).toBe("750\u00a0g: ca.\u00a04,49\u00a0€");
    expect(weightCost({ ...meat, weight: 750, quantity: 2 }, MONDAY)).toBe(
      "2\u00a0×\u00a0750\u00a0g: ca.\u00a08,98\u00a0€",
    );
  });

  it("has no weight field on offers sold by the piece and on free text", () => {
    for (const entry of [item(), text]) {
      const row = renderItem(entry, { kind: "ok" }, handlers([]), MONDAY);
      expect(row.querySelector(".zitem__weight")).toBeNull();
      expect(weightCost(entry, MONDAY)).toBeNull();
    }
  });
});
