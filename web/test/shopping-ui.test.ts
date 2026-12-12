import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Offer } from "../src/offers";
import { offerName, parseOfferCatalog, parseStoreFile, storeOffers } from "../src/offers";
import { formatPrice } from "../src/ui/cards";
import {
  basePriceFacts,
  baseQuantity,
  comparisonPrice,
  germanDecimals,
  lateStart,
  multiBuyText,
  offerNames,
  packPrefix,
  packText,
  splitDeposit,
  tripText,
  unitFacts,
} from "../src/ui/shopping";

describe("offerNames", () => {
  it("takes the title as the brand line and the subtitle as the name", () => {
    expect(offerNames({ title: "MÜLLER", subtitle: "Müllermilch" })).toEqual({
      brand: "MÜLLER",
      name: "Müllermilch",
    });
    expect(offerNames({ title: "Bananen", subtitle: "" })).toEqual({ brand: "", name: "Bananen" });
    // A brand that ends like a connecting word is still a brand.
    expect(offerNames({ title: "UND", subtitle: "Kekse" }).brand).toBe("UND");
  });

  it.each([
    ["HASELNUSS Röllchen oder", "NUSSKERN Würfel", "HASELNUSS Röllchen oder NUSSKERN Würfel"],
    ["Cookie Zimt- oder", "Beeren-Traum", "Cookie Zimt- oder Beeren-Traum"],
    ["Hörnchen mit", "Würstchen", "Hörnchen mit Würstchen"],
    ["LIMO, BRAUSE,", "SAFT oder SCHORLE", "LIMO, BRAUSE, SAFT oder SCHORLE"],
  ])("joins a title that runs on into the subtitle (%s)", (title, subtitle, name) => {
    expect(offerNames({ title, subtitle })).toEqual({ brand: "", name });
  });
});

describe("comparisonPrice", () => {
  it("formats a plain price", () => {
    expect(comparisonPrice("3.69")).toBe("3,69 €");
  });

  it("keeps the list-price prefix and formats the amount", () => {
    expect(comparisonPrice("UVP 47.69")).toBe("UVP 47,69 €");
    expect(comparisonPrice("UVP 199.99")).toBe("UVP 199,99 €");
  });

  it("leaves anything else as it is", () => {
    expect(comparisonPrice("ab 2 Stück")).toBe("ab 2 Stück");
  });
});

describe("small print", () => {
  it("writes base prices with decimal commas", () => {
    expect(germanDecimals("(1 kg = 10.38)")).toBe("(1 kg = 10,38)");
  });

  it("names what a multi-buy price is for", () => {
    expect(multiBuyText({ multiBuy: ["3 Stück", "entspr. pro Beutel 1.34"] })).toBe(
      "Preis für 3 Stück (entspr. pro Beutel 1,34)",
    );
    expect(multiBuyText({ multiBuy: [] })).toBeNull();
  });

  it("names the leaflet's quantity when Kaufland's data has none", () => {
    const pack = { count: 12, each: "0.67", source: "leaflet" } as const;
    expect(multiBuyText({ multiBuy: [], pack })).toBe(
      "Preis für 12 Stück (entspr. pro Stück 0,67, laut Prospekt)",
    );
    expect(packPrefix({ pack })).toBe("12\u00a0für");
    expect(packPrefix({})).toBeNull();
  });

  it("warns when nobody names the quantity", () => {
    expect(multiBuyText({ multiBuy: [], packUnknown: true })).toBe(
      "Preis für mehrere Stück (Anzahl nicht angegeben)",
    );
  });

  it("passes other messages on as they are", () => {
    expect(multiBuyText({ multiBuy: ["LIMITIERT:", "max. 4 Stück zum Aktionspreis 10.99"] })).toBe(
      "LIMITIERT: max. 4 Stück zum Aktionspreis 10,99",
    );
  });
});

describe("unit facts", () => {
  const offer: Offer = {
    key: "1|2026-11-09",
    klNr: "1",
    title: "",
    subtitle: "",
    multiBuy: [],
    salesFrom: "2026-11-09",
    salesTo: "2026-11-14",
    sections: [],
  };

  it("splits a base price into label and amount", () => {
    expect(basePriceFacts("(1 kg = 4.03 - 5.78)")).toEqual([
      { label: "1 kg", value: "4,03\u00a0– 5,78\u00a0€" },
    ]);
    expect(basePriceFacts("(pro Stück = 0.25)")).toEqual([
      { label: "pro Stück", value: "0,25\u00a0€" },
    ]);
    expect(basePriceFacts(undefined)).toEqual([]);
  });

  it("keeps a text before the brackets and splits several prices", () => {
    expect(basePriceFacts("Abtropfgewicht 250 g (1 kg = 9.90)")).toEqual([
      { value: "Abtropfgewicht 250 g" },
      { label: "1 kg", value: "9,90\u00a0€" },
    ]);
    expect(basePriceFacts("(1 kg = 4.03) / (1 l = 3.73)")).toEqual([
      { label: "1 kg", value: "4,03\u00a0€" },
      { label: "1 l", value: "3,73\u00a0€" },
    ]);
  });

  it("leaves a price it cannot split as text", () => {
    expect(basePriceFacts("(entspr. z. B. für eine 500-g-Packg. 4.99)")).toEqual([
      { value: "entspr. z. B. für eine 500-g-Packg. 4,99" },
    ]);
  });

  it("lists the base price and the card's base price", () => {
    expect(
      unitFacts({
        ...offer,
        unit: "je 310 - 445-g-Packg.",
        basePrice: "(1 kg = 4.03)",
        cardBasePrice: "(1 kg = 3.73)",
      }),
    ).toEqual([
      { label: "1 kg", value: "4,03\u00a0€" },
      { label: "1 kg", value: "3,73\u00a0€", card: true },
    ]);
  });

  it("takes the price as the base price of a pack of 1 kg, 1 l or 100 g", () => {
    expect(unitFacts({ ...offer, unit: "je 1-l-Fl.", price: "1.59" })).toEqual([
      { label: "1 l", value: "1,59\u00a0€" },
    ]);
    expect(unitFacts({ ...offer, unit: "je 1-kg-Netz", price: "2.49" })).toEqual([
      { label: "1 kg", value: "2,49\u00a0€" },
    ]);
    expect(unitFacts({ ...offer, unit: "je kg", price: "9.99" })).toEqual([
      { label: "1 kg", value: "9,99\u00a0€" },
    ]);
    expect(unitFacts({ ...offer, unit: "je 100 g", price: "1.29" })).toEqual([
      { label: "100 g", value: "1,29\u00a0€" },
    ]);
  });

  it("does the same for the card price", () => {
    expect(
      unitFacts({ ...offer, unit: "je 1-l-PET-Fl.", price: "1.79", cardPrice: "1.59" }),
    ).toEqual([
      { label: "1 l", value: "1,79\u00a0€" },
      { label: "1 l", value: "1,59\u00a0€", card: true },
    ]);
    expect(unitFacts({ ...offer, unit: "je kg", cardPrice: "7.77" })).toEqual([
      { label: "1 kg", value: "7,77\u00a0€", card: true },
    ]);
  });

  it("keeps Kaufland's base price where there is one", () => {
    expect(
      unitFacts({ ...offer, unit: "je 1-kg-Packg.", price: "2.99", basePrice: "(1 kg = 2.50)" }),
    ).toEqual([{ label: "1 kg", value: "2,50\u00a0€" }]);
  });

  it("derives no base price from other packs", () => {
    for (const unit of ["je 1,5-l-Fl.", "je 0,75-l-Fl.", "je 11-kg-Sack", "je 2 x 1-l-Fl."]) {
      expect(unitFacts({ ...offer, unit, price: "3.99" })).toEqual([]);
    }
    for (const unit of ["je 100-g-Tafel", "je Stück", "je", "je 100 g Abtropfgewicht"]) {
      expect(baseQuantity(unit)).toBeUndefined();
    }
    expect(unitFacts({ ...offer, price: "3.99" })).toEqual([]);
    expect(unitFacts({ ...offer, unit: "je 1-l-Fl." })).toEqual([]);
  });

  it("takes the price per piece of a multi-buy offer, not the total", () => {
    const milk = { ...offer, unit: "je 1-l-Packg.", price: "8.00", cardPrice: "7.50" };
    expect(unitFacts({ ...milk, pack: { count: 12, each: "0.67", source: "leaflet" } })).toEqual([
      { label: "1 l", value: "0,67\u00a0€" },
    ]);
    expect(unitFacts({ ...milk, pack: { count: 12, source: "leaflet" } })).toEqual([]);
    expect(unitFacts({ ...milk, packUnknown: true })).toEqual([]);
  });

  it("gives every such offer of the fixture catalog its base price", () => {
    const dir = new URL("../fixtures/offers/", import.meta.url);
    const json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, dir), "utf8"));
    const [store] = readdirSync(new URL("stores/", dir)).sort();
    const offers = storeOffers(
      parseOfferCatalog(json("catalog.json")),
      parseStoreFile(json(`stores/${store ?? ""}`)),
    );
    const own = offers.filter((o) => baseQuantity(o.unit) !== undefined && !o.basePrice);
    expect(own.length).toBeGreaterThan(20);
    for (const o of own) {
      const price = o.pack ? o.pack.each : o.price;
      const expected = price === undefined || o.packUnknown ? [] : [formatPrice(price)];
      const facts = unitFacts(o).filter((fact) => !fact.card);
      expect(
        facts.map((fact) => fact.value),
        offerName(o),
      ).toEqual(expected);
      expect(facts.every((fact) => fact.label === baseQuantity(o.unit))).toBe(true);
    }
    // Every other offer keeps exactly what Kaufland states.
    for (const o of offers.filter((other) => !own.includes(other))) {
      expect(unitFacts(o), offerName(o)).toEqual([
        ...basePriceFacts(o.basePrice),
        ...basePriceFacts(o.cardBasePrice).map((fact) => ({ ...fact, card: true })),
      ]);
    }
  });

  it("names the pack, unless the unit says nothing", () => {
    expect(packText({ unit: "je Ka. 20 x 0,5-l-Fl." })).toBe("Ka. 20 x 0,5-l-Fl.");
    expect(packText({ unit: "je kg" })).toBe("kg");
    expect(packText({ unit: "je-1,5kg-Bund" })).toBe("1,5kg-Bund");
    expect(packText({ unit: "jede Sorte" })).toBe("jede Sorte");
    expect(packText({ unit: "je" })).toBeNull();
    expect(packText({})).toBeNull();
  });
});

describe("splitDeposit", () => {
  it("takes the deposit out of the description", () => {
    expect(splitDeposit("auch alkoholfrei (+ 3.10 Pfand)")).toEqual({
      text: "auch alkoholfrei",
      deposit: "3.10",
    });
    expect(splitDeposit("max. 3 % Fett (+ 0.15 Flaschenpfand), gekühlt")).toEqual({
      text: "max. 3 % Fett, gekühlt",
      deposit: "0.15",
    });
  });

  it("leaves no text when the deposit was all there was", () => {
    expect(splitDeposit("(+ 3.42 Pfand)")).toEqual({ deposit: "3.42" });
  });

  it("keeps a description without a deposit", () => {
    expect(splitDeposit("versch. Sorten")).toEqual({ text: "versch. Sorten" });
    expect(splitDeposit("ohne Pfand")).toEqual({ text: "ohne Pfand" });
    expect(splitDeposit(undefined)).toEqual({});
  });
});

describe("days", () => {
  it("names the weekday of an offer that starts later than its week", () => {
    expect(lateStart({ salesFrom: "2026-11-19" }, "2026-11-16")).toBe("Do");
    expect(lateStart({ salesFrom: "2026-11-20" }, "2026-11-19")).toBe("Fr");
    expect(lateStart({ salesFrom: "2026-11-16" }, "2026-11-14")).toBeNull(); // a Monday
    expect(lateStart({ salesFrom: "2026-11-19" }, "2026-11-19")).toBeNull(); // has started
  });

  it("says on which days a trip gets every price", () => {
    const trip = { from: "2026-11-19", to: "2026-11-21", items: [] };
    expect(tripText(trip)).toBe("KW\u00a047 · Gültig Do, 19.11. – Sa, 21.11.");
    const item = { id: "a", quantity: 1, note: "" };
    expect(tripText({ ...trip, to: "2026-11-19", items: [item, item] })).toBe(
      "KW\u00a047 · Alles gültig nur Do, 19.11.",
    );
  });
});
