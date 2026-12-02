"""Plain data types shared by the scraper modules."""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class SpecialDay:
    """A day with non-standard opening hours. `opens`/`closes` are None when the store is closed."""

    date: dt.date
    opens: str | None = None
    closes: str | None = None

    @property
    def closed(self) -> bool:
        return self.opens is None


@dataclass(frozen=True, slots=True)
class Store:
    id: str
    name: str
    plz: str
    city: str
    street: str
    lat: float
    lng: float
    special_days: tuple[SpecialDay, ...] = ()
    url: str | None = None  # the store's page on filiale.kaufland.de


@dataclass(frozen=True, slots=True)
class StoreRef:
    """A store page listed in the sitemap, e.g. `kassel-wesertor-4453` for store DE4453."""

    id: str
    slug: str


@dataclass(frozen=True, slots=True)
class Tile:
    """One leaflet tile as rendered on a store's page."""

    subcategory: str | None
    title: str | None
    start: str | None
    pdf: str | None
    viewer: str | None


@dataclass(frozen=True, slots=True)
class Leaflet:
    """A validated Extra-Angebote leaflet."""

    valid_from: dt.date
    valid_to: dt.date
    cluster: str
    viewer: str
    pdf: str
    title: str


@dataclass(frozen=True, slots=True)
class Offer:
    """One offer from a store's offer overview (`/angebote/uebersicht.html`)."""

    kl_nr: str  # Kaufland article number, the `kloffer-articleID` of the offer page
    title: str
    subtitle: str
    price: str | None  # as Kaufland formats it, e.g. "55.00"
    unit: str | None
    shown_from: dt.date  # advertised on the website (for announced offers: before the sale)
    shown_to: dt.date
    # Days the price applies, e.g. Thu-Sat for the "Ab Do." offers. Until Oct 2026 only announced
    # offers ("Vorwerbung") had them; now every offer does.
    sales_from: dt.date | None
    sales_to: dt.date | None
    category: str  # internal category name, e.g. "Vorwerbung"
    week: str  # "current" or "next": the week of the offer overview that lists it
    thumbnail: str | None = None  # 150 px wide
    thumbnail_2x: str | None = None  # 322 px wide
    old_price: str | None = None  # Kaufland's comparison price, e.g. "2.99"
    # Display names of every category that lists the offer, e.g. ("Molkereiprodukte, Fette",
    # "Extra-Angebote"), in page order.
    sections: tuple[str, ...] = ()
    # Display name of the first assortment category ("main" on the page) that lists the offer,
    # e.g. "Molkereiprodukte, Fette"; None for offers that are only in promotion categories.
    department: str | None = None
    description: str | None = None  # e.g. "versch. Sorten, gekühlt"
    base_price: str | None = None  # e.g. "(1 kg = 9.95)"
    card_price: str | None = None  # with the Kaufland Card, e.g. "2.22" (Kaufland's "*" removed)
    card_base_price: str | None = None  # e.g. "(1 kg = 9.25)"
    multi_buy: tuple[str, ...] = ()  # e.g. ("3 Stück", "entspr. pro Beutel 1.34")
    # Listed in a multi-buy category ("Mehr kaufen. Mehr sparen."): `price` is the total for
    # several pieces, whether or not `multi_buy` says how many.
    multi_buy_section: bool = False


@dataclass(frozen=True, slots=True)
class StoreResult:
    store: Store
    leaflets: tuple[Leaflet, ...] = ()
    unusual: tuple[Tile, ...] = ()
    weekly: tuple[Tile, ...] = ()  # the weekly leaflets (`KDZ…`), which print multi-buy quantities
    error: str | None = None
    # Offer overview (only with `--offers`): matched trading-card offers, offers that look like
    # trading cards but match no keyword, whether the page had no offer data at all (a closed
    # store), and a fetch/parse error.
    offers_scanned: bool = False
    cards: tuple[Offer, ...] = ()
    card_like: tuple[Offer, ...] = ()
    extra_offers: tuple[Offer, ...] = ()  # offers in the section "Extra-Angebote"
    offers: tuple[Offer, ...] = ()  # every offer of the overview
    no_offer_page: bool = False
    offers_error: str | None = None


@dataclass(frozen=True, slots=True)
class ScanResult:
    results: tuple[StoreResult, ...]
    full_scan: bool
    # Store pages in the sitemap whose address could not be read (they never reach `results`).
    list_errors: tuple[str, ...] = ()
    duration_s: float = 0.0
    # Quantities of multi-buy offers as printed in the weekly leaflets (see `multibuy.py`).
    packs: dict[Offer, int] = field(default_factory=dict)
    failures: tuple[StoreResult, ...] = field(init=False)

    def __post_init__(self) -> None:
        object.__setattr__(self, "failures", tuple(r for r in self.results if r.error))

    @property
    def store_count(self) -> int:
        """Stores in Kaufland's sitemap, including entries that could not be read."""
        return len(self.results) + len(self.list_errors)

    @property
    def failed_count(self) -> int:
        return len(self.failures) + len(self.list_errors)

    @property
    def failure_rate(self) -> float:
        return self.failed_count / self.store_count if self.store_count else 0.0

    @property
    def extra(self) -> tuple[StoreResult, ...]:
        return tuple(r for r in self.results if r.leaflets)

    @property
    def offers_scanned(self) -> bool:
        return any(r.offers_scanned for r in self.results)

    @property
    def offers_failures(self) -> tuple[StoreResult, ...]:
        return tuple(r for r in self.results if r.offers_error)

    @property
    def no_offer_pages(self) -> tuple[StoreResult, ...]:
        return tuple(r for r in self.results if r.no_offer_page)

    @property
    def card_stores(self) -> tuple[StoreResult, ...]:
        return tuple(r for r in self.results if r.cards)
