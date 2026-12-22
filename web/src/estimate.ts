/**
 * What the entries of the shopping list cost together, as far as the offers say: an estimate.
 * Every offer counts at its lowest price (with the Kaufland Card where there is one) times its
 * quantity, deposits included. Offers sold by weight count once a weight is entered; entries
 * without a price are left out and counted, so that the sum can say what it lacks. Pure.
 */

import type { IsoDate } from "./data";
import { splitDeposit, type Offer } from "./offers";
import type { ListItem } from "./shopping";

/** What the price of an offer sold by weight or volume is for: 1000 g, 100 g, 1000 ml. */
export interface Measure {
  per: number;
  unit: "g" | "ml";
}

const MEASURE = /^je (?:(kg|l)|100 (g|ml))$/;

/**
 * The measure of an offer whose price is not that of a piece: "je kg", "je 100 g". Packs
 * ("je 100-g-Packg.", "je 1-l-Fl.") are pieces.
 */
export function measureOf(offer: Pick<Offer, "unit">): Measure | null {
  const match = MEASURE.exec(offer.unit ?? "");
  if (!match) return null;
  if (match[1]) return { per: 1000, unit: match[1] === "kg" ? "g" : "ml" };
  return { per: 100, unit: match[2] === "g" ? "g" : "ml" };
}

function cents(price: string | undefined): number | null {
  const value = Number(price);
  return price !== undefined && price !== "" && Number.isFinite(value) && value >= 0
    ? Math.round(value * 100)
    : null;
}

/** The lowest price of an offer in cents, and whether only the Kaufland Card gives it. */
export function lowestPrice(
  offer: Pick<Offer, "price" | "cardPrice">,
): { cents: number; card: boolean } | null {
  const regular = cents(offer.price);
  const card = cents(offer.cardPrice);
  if (card !== null && (regular === null || card < regular)) return { cents: card, card: true };
  return regular === null ? null : { cents: regular, card: false };
}

/** What one entry costs, or why it is not in the sum. */
export type ItemCost =
  /** `cents` with the deposit, for the whole quantity. */
  | { kind: "priced"; cents: number; deposit: number; card: boolean }
  /** Sold by weight, and no weight is entered. */
  | { kind: "unweighed" }
  /** Free text, an offer without a price, or one that has ended. */
  | { kind: "unpriced" };

export function itemCost(item: ListItem, today: IsoDate): ItemCost {
  const { offer } = item;
  if (!offer || offer.salesTo < today) return { kind: "unpriced" };
  const lowest = lowestPrice(offer);
  if (!lowest) return { kind: "unpriced" };
  const measure = measureOf(offer);
  if (measure && item.weight === undefined) return { kind: "unweighed" };
  const each = measure
    ? Math.round((lowest.cents * (item.weight ?? 0)) / measure.per)
    : lowest.cents;
  const deposit = (cents(splitDeposit(offer.description).deposit) ?? 0) * item.quantity;
  return {
    kind: "priced",
    cents: each * item.quantity + deposit,
    deposit,
    card: lowest.card,
  };
}

export interface Estimate {
  /** Cents, deposits included. */
  total: number;
  /** The deposits in `total`. */
  deposit: number;
  /** Entries that are in the sum. */
  counted: number;
  /** Offers sold by weight that wait for a weight. */
  unweighed: number;
  /** Entries without a price. */
  unpriced: number;
  /** A price in the sum applies with the Kaufland Card only. */
  card: boolean;
}

export function estimate(items: readonly ListItem[], today: IsoDate): Estimate {
  const sum: Estimate = {
    total: 0,
    deposit: 0,
    counted: 0,
    unweighed: 0,
    unpriced: 0,
    card: false,
  };
  for (const item of items) {
    const cost = itemCost(item, today);
    if (cost.kind === "priced") {
      sum.total += cost.cents;
      sum.deposit += cost.deposit;
      sum.counted += 1;
      sum.card ||= cost.card;
    } else sum[cost.kind] += 1;
  }
  return sum;
}

const EURO = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });

export function formatCents(value: number): string {
  return EURO.format(value / 100);
}

/** "ca. 41,80 €", or null when no entry of the list has a price to add up. */
export function estimateSum(sum: Estimate): string | null {
  return sum.counted === 0 ? null : `ca.\u00a0${formatCents(sum.total)}`;
}

/** What the sum rests on: "mit Kaufland Card", "inkl. 3,10 € Pfand". */
export function estimateBasis(sum: Estimate): string[] {
  return [
    ...(sum.card ? ["mit Kaufland Card"] : []),
    ...(sum.deposit > 0 ? [`inkl. ${formatCents(sum.deposit)} Pfand`] : []),
  ];
}

/** What the sum lacks: "2 Einträge ohne Preis", "1 Eintrag ohne Gewicht". */
export function estimateGaps(sum: Estimate): string[] {
  const entries = (n: number) => (n === 1 ? "1 Eintrag" : `${String(n)} Einträge`);
  return [
    ...(sum.unpriced ? [`${entries(sum.unpriced)} ohne Preis`] : []),
    ...(sum.unweighed ? [`${entries(sum.unweighed)} ohne Gewicht`] : []),
  ];
}

/**
 * The estimate in one line:
 * "Geschätzte Summe: ca. 41,80 € (mit Kaufland Card, inkl. 3,10 € Pfand). Nicht eingerechnet:
 * 2 Einträge ohne Preis." Null when there is nothing to add up.
 */
export function estimateText(sum: Estimate): string | null {
  const amount = estimateSum(sum);
  if (amount === null) return null;
  const basis = estimateBasis(sum);
  const gaps = estimateGaps(sum);
  return (
    `Geschätzte Summe: ${amount}${basis.length ? ` (${basis.join(", ")})` : ""}.` +
    (gaps.length ? ` Nicht eingerechnet: ${gaps.join(", ")}.` : "")
  );
}
