"""Build the frontend's `extra.json` and decide whether a scan is trustworthy."""

from __future__ import annotations

import datetime as dt
from collections import defaultdict
from collections.abc import Iterable, Mapping
from typing import Any

from kef_scraper.models import Leaflet, Offer, ScanResult, SpecialDay, Store
from kef_scraper.multibuy import each_price, message_pack
from kef_scraper.offers import EXTRA_SECTION
from kef_scraper.pdfcheck import PdfCheck, matches_store, offer_in_pdf

SCHEMA_VERSION = 1
MIN_STORES = 700
MAX_FAILURE_RATE = 0.05


def build_extra(
    result: ScanResult,
    generated_at: dt.datetime,
    pdf_checks: Mapping[str, PdfCheck] | None = None,
) -> dict[str, Any]:
    """Stores with at least one Extra leaflet, nested per store, plus PDF clusters.

    With `pdf_checks`, each leaflet gets `pdf_store` (the PDF's "NUR IN" line) and
    `pdf_store_match` (whether that line names this store). Both are omitted when unknown.
    """
    pdf_checks = pdf_checks or {}
    if generated_at.tzinfo is None:
        raise ValueError("generated_at must be timezone-aware")
    today = generated_at.date()
    clusters: defaultdict[str, set[str]] = defaultdict(set)
    stores = []
    for r in sorted(result.extra, key=lambda r: r.store.id):
        s = r.store
        for lf in r.leaflets:
            clusters[lf.cluster].add(s.id)
        leaflets = [_leaflet(lf, s, pdf_checks.get(lf.cluster)) for lf in r.leaflets]
        stores.append(_store_record(s, today, leaflets))
    return {
        "schema_version": SCHEMA_VERSION,
        "generated_at": generated_at.isoformat(timespec="seconds"),
        "store_count": result.store_count,
        "failed_count": result.failed_count,
        "stores": stores,
        "clusters": {k: sorted(v) for k, v in sorted(clusters.items())},
    }


def _store_record(s: Store, today: dt.date, leaflets: list[dict[str, Any]]) -> dict[str, Any]:
    store: dict[str, Any] = {
        "id": s.id,
        "name": s.name,
        "plz": s.plz,
        "city": s.city,
        "street": s.street,
        "lat": s.lat,
        "lng": s.lng,
        **({"url": s.url} if s.url else {}),
        "leaflets": leaflets,
    }
    special = [_special_day(d) for d in s.special_days if d.date >= today]
    if special:  # optional field, omitted when empty
        store["special_days"] = special
    return store


# What a past leaflet keeps: its links are dead once Kaufland removes the leaflet.
PAST_FIELDS = ("valid_from", "valid_to", "pdf_store", "pdf_store_match")


def with_history(
    extra: dict[str, Any],
    result: ScanResult,
    previous_stores: Iterable[Mapping[str, Any]],
    history_since: str,
) -> dict[str, Any]:
    """`extra` plus every store that had an Extra leaflet before, with its past leaflets.

    `previous_stores` are the store records of earlier runs, oldest first (the previous
    `extra.json`, and once the snapshots before it). A leaflet of an earlier run that this scan
    no longer lists, or that has expired, becomes a `past` entry (newest first). A store whose
    page could not be read keeps the leaflets that are still valid. A store that is no longer in
    Kaufland's store list (closed) is dropped after a full scan.
    """
    today = dt.date.fromisoformat(extra["generated_at"][:10]).isoformat()
    scanned = {r.store.id: r for r in result.results}
    failed = {r.store.id for r in result.failures}
    current = {s["id"]: s for s in extra["stores"]}
    clusters = {k: set(v) for k, v in extra["clusters"].items()}
    earlier: dict[str, Mapping[str, Any]] = {}
    past: defaultdict[str, dict[tuple[str, str], dict[str, Any]]] = defaultdict(dict)
    carried: defaultdict[str, dict[tuple[str, str], dict[str, Any]]] = defaultdict(dict)
    for prev in previous_stores:
        sid = prev["id"]
        earlier[sid] = prev  # the latest record wins
        for p in prev.get("past", []):
            past[sid][(p["valid_from"], p["valid_to"])] = {k: p[k] for k in PAST_FIELDS if k in p}
        for lf in prev.get("leaflets", []):
            key = (lf["valid_from"], lf["valid_to"])
            past[sid][key] = {k: lf[k] for k in PAST_FIELDS if k in lf}
            if lf["valid_to"] >= today:
                carried[sid][key] = dict(lf)
    stores = []
    for sid in sorted(current.keys() | earlier.keys()):
        if sid in current:
            record = dict(current[sid])
        elif sid in scanned:
            record = _store_record(scanned[sid].store, dt.date.fromisoformat(today), [])
        elif not result.full_scan:
            record = {k: v for k, v in earlier[sid].items() if k != "past"}
            record["leaflets"] = []
        else:
            continue  # no longer in the store list
        # Not looked at (failed, or outside --stores): its leaflets may well still be listed.
        unknown = sid in failed or sid not in scanned
        if unknown and not record["leaflets"]:
            record["leaflets"] = list(carried[sid].values())
            for lf in record["leaflets"]:
                clusters.setdefault(lf["cluster"], set()).add(sid)
        listed = {(lf["valid_from"], lf["valid_to"]) for lf in record["leaflets"]}
        entries = [p for key, p in past[sid].items() if key not in listed]
        if entries:
            record["past"] = sorted(entries, key=lambda p: p["valid_from"], reverse=True)
        stores.append(record)
    return {
        **extra,
        "history_since": history_since,
        "stores": stores,
        "clusters": {k: sorted(v) for k, v in sorted(clusters.items())},
    }


def _leaflet(lf: Leaflet, store: Store, check: PdfCheck | None) -> dict[str, Any]:
    out: dict[str, Any] = {
        "valid_from": lf.valid_from.isoformat(),
        "valid_to": lf.valid_to.isoformat(),
        "cluster": lf.cluster,
        "viewer": lf.viewer,
        "pdf": lf.pdf,
    }
    if check and check.store_line:
        out["pdf_store"] = check.store_line
        out["pdf_store_match"] = matches_store(check.store_line, store)
    return out


def _special_day(day: SpecialDay) -> dict[str, Any]:
    if day.closed:
        return {"date": day.date.isoformat(), "closed": True}
    return {"date": day.date.isoformat(), "open": day.opens, "close": day.closes}


def sanity_problems(
    result: ScanResult,
    *,
    min_stores: int = MIN_STORES,
    max_failure_rate: float = MAX_FAILURE_RATE,
) -> list[str]:
    """Reasons to distrust this scan. An empty list means the output may be published."""
    problems = []
    if result.full_scan and result.store_count < min_stores:
        problems.append(
            f"only {result.store_count} stores in the store list (minimum {min_stores})"
        )
    if result.failure_rate > max_failure_rate:
        problems.append(
            f"{result.failed_count}/{result.store_count} stores failed "
            f"({result.failure_rate:.1%} > {max_failure_rate:.0%})"
        )
    return problems


CARDS_SCHEMA_VERSION = 1


def offer_key(offer: Offer) -> str:
    """Stable id of an offer across stores: article number and first day it is shown."""
    return f"{offer.kl_nr}|{offer.shown_from.isoformat()}"


def _card_offer(offer: Offer) -> dict[str, Any]:
    out: dict[str, Any] = {
        "kl_nr": offer.kl_nr,
        "title": offer.title,
        "subtitle": offer.subtitle,
        "price": offer.price,
        "unit": offer.unit,
        "shown_from": offer.shown_from.isoformat(),
        "shown_to": offer.shown_to.isoformat(),
        "category": offer.category,
        "week": offer.week,
    }
    if offer.sales_from and offer.sales_to:  # announced offers only
        out["sales_from"] = offer.sales_from.isoformat()
        out["sales_to"] = offer.sales_to.isoformat()
    if offer.thumbnail:
        out["thumbnail"] = offer.thumbnail
    if offer.thumbnail_2x:
        out["thumbnail_2x"] = offer.thumbnail_2x
    return {k: v for k, v in out.items() if v is not None}


def build_cards(
    result: ScanResult, generated_at: dt.datetime, keywords: tuple[str, ...]
) -> dict[str, Any]:
    """Trading-card offers (`cards.json`): each offer once, and the stores that have them."""
    if generated_at.tzinfo is None:
        raise ValueError("generated_at must be timezone-aware")
    products: dict[str, dict[str, Any]] = {}
    stores = []
    for r in sorted(result.card_stores, key=lambda r: r.store.id):
        keys = []
        for offer in r.cards:
            key = offer_key(offer)
            products.setdefault(key, _card_offer(offer))
            keys.append(key)
        s = r.store
        stores.append(
            {
                "id": s.id,
                "name": s.name,
                "plz": s.plz,
                "city": s.city,
                "street": s.street,
                "lat": s.lat,
                "lng": s.lng,
                **({"url": s.url} if s.url else {}),
                "products": sorted(set(keys)),
            }
        )
    scanned = [r for r in result.results if r.offers_scanned and not r.offers_error]
    return {
        "schema_version": CARDS_SCHEMA_VERSION,
        "generated_at": generated_at.isoformat(timespec="seconds"),
        "keywords": list(keywords),
        # Stores whose offer overview was read (stores without offer data included).
        "store_count": len(scanned),
        "products": dict(sorted(products.items())),
        "stores": stores,
    }


def offers_problems(result: ScanResult, *, max_failure_rate: float = MAX_FAILURE_RATE) -> list[str]:
    """Reasons not to publish `cards.json`. A few closed stores without offer data are normal;
    many of them mean the page has changed."""
    total = sum(1 for r in result.results if r.offers_scanned)
    if not total:
        return ["no offer overview was scanned"]
    problems = []
    for label, count in (
        ("offer overviews failed", len(result.offers_failures)),
        ("offer overviews had no offer data", len(result.no_offer_pages)),
    ):
        if count / total > max_failure_rate:
            problems.append(
                f"{count}/{total} {label} ({count / total:.1%} > {max_failure_rate:.0%})"
            )
    return problems


DEALS_SCHEMA_VERSION = 1


def named_clusters(extra: Mapping[str, Any]) -> dict[str, list[str]]:
    """Stores named by a current Extra PDF: store id -> ids of those PDFs."""
    named = {}
    for s in extra["stores"]:
        clusters = [lf["cluster"] for lf in s["leaflets"] if lf.get("pdf_store_match")]
        if clusters:
            named[s["id"]] = clusters
    return named


def title_in_pdfs(offer: Offer, clusters: list[str], pdf_checks: Mapping[str, PdfCheck]) -> bool:
    """Is the offer's title printed in one of these PDFs?"""
    checks = (pdf_checks.get(c) for c in clusters)
    return any(offer_in_pdf(c.text, offer.title, offer.price)[0] for c in checks if c and c.text)


def _deal(offer: Offer) -> dict[str, Any]:
    out = _card_offer(offer)
    del out["category"]
    if offer.old_price:
        out["old_price"] = offer.old_price
    out["sections"] = [s for s in offer.sections if s != EXTRA_SECTION]
    return out


def build_deals(
    result: ScanResult,
    extra: Mapping[str, Any],
    pdf_checks: Mapping[str, PdfCheck],
    generated_at: dt.datetime,
) -> dict[str, Any]:
    """Offers of the Extra leaflets (`deals.json`): each offer once, and the stores that have it.

    Only stores named by their Extra PDF count. An offer from the section "Extra-Angebote" of such
    a store is listed if its title is printed in the store's PDF, or if no other store has it (the
    PDF may word it differently); the latter are named in the store's `unconfirmed`. What is left
    out are offers every store has in that section, such as bakery offers.

    A product carries the price most stores have; a store with another price lists it in `prices`.
    `other_stores` counts stores not named by an Extra PDF that have the offer as well.
    """
    if generated_at.tzinfo is None:
        raise ValueError("generated_at must be timezone-aware")
    named = named_clusters(extra)
    scanned = [r for r in result.results if r.offers_scanned and not r.offers_error]
    elsewhere: dict[str, int] = {}
    for r in scanned:
        if r.store.id not in named:
            for key in {offer_key(o) for o in r.extra_offers}:
                elsewhere[key] = elsewhere.get(key, 0) + 1
    offers: dict[str, dict[str, Offer]] = {}  # key -> store id -> offer
    unconfirmed: dict[str, list[str]] = {}
    left_out = 0
    for r in scanned:
        clusters = named.get(r.store.id)
        if not clusters:
            continue
        for o in r.extra_offers:
            key = offer_key(o)
            if not title_in_pdfs(o, clusters, pdf_checks):
                if elsewhere.get(key):
                    left_out += 1
                    continue
                unconfirmed.setdefault(r.store.id, []).append(key)
            offers.setdefault(key, {})[r.store.id] = o
    products: dict[str, dict[str, Any]] = {}
    prices: dict[str, dict[str, str]] = {}
    for key, by_store in sorted(offers.items()):
        tally: dict[tuple[str | None, str | None], int] = {}
        for o in by_store.values():
            tally[o.price, o.old_price] = tally.get((o.price, o.old_price), 0) + 1
        usual = max(sorted(tally, key=str), key=lambda k: tally[k])
        first = next(o for _, o in sorted(by_store.items()) if (o.price, o.old_price) == usual)
        products[key] = _deal(first) | {"other_stores": elsewhere.get(key, 0)}
        for sid, o in by_store.items():
            if o.price and o.price != usual[0]:
                prices.setdefault(sid, {})[key] = o.price
    stores = []
    for r in sorted(scanned, key=lambda r: r.store.id):
        s = r.store
        keys = sorted(k for k, by_store in offers.items() if s.id in by_store)
        if not keys:
            continue
        stores.append(
            {
                "id": s.id,
                "name": s.name,
                "plz": s.plz,
                "city": s.city,
                "street": s.street,
                "lat": s.lat,
                "lng": s.lng,
                **({"url": s.url} if s.url else {}),
                "products": keys,
                **({"prices": prices[s.id]} if s.id in prices else {}),
                **({"unconfirmed": sorted(unconfirmed[s.id])} if s.id in unconfirmed else {}),
            }
        )
    return {
        "schema_version": DEALS_SCHEMA_VERSION,
        "generated_at": generated_at.isoformat(timespec="seconds"),
        # Stores whose offer overview was read, and those of them named by an Extra PDF.
        "store_count": len(scanned),
        "extra_store_count": sum(1 for r in scanned if r.store.id in named),
        # Offers left out: title not in the store's PDF and listed by other stores as well.
        "left_out": left_out,
        "products": products,
        "stores": stores,
    }


OFFERS_SCHEMA_VERSION = 1


def _pack(offer: Offer, leaflet_count: int | None) -> dict[str, Any] | None:
    """How many pieces the price of a multi-buy offer is for, and the price of one.

    Kaufland's own message wins over the leaflet; `conflict` holds a different leaflet quantity.
    """
    message = message_pack(offer.multi_buy)
    count, each, source = (*message, "kaufland") if message else (leaflet_count, None, "leaflet")
    if count is None:
        return None
    each = each or (each_price(offer.price, count) if offer.price else None)
    out: dict[str, Any] = {"count": count, "source": source}
    if each:
        out["each"] = each
    if message and leaflet_count is not None and leaflet_count != count:
        out["conflict"] = leaflet_count
    return out


def _listed_offer(offer: Offer, leaflet_count: int | None = None) -> dict[str, Any]:
    out = _card_offer(offer)
    del out["category"], out["week"]  # the week follows from the sale dates
    out |= {
        "old_price": offer.old_price,
        "base_price": offer.base_price,
        "card_price": offer.card_price,
        "card_base_price": offer.card_base_price,
        "description": offer.description if offer.description != offer.subtitle else None,
        "department": offer.department,
    }
    if offer.multi_buy:
        out["multi_buy"] = list(offer.multi_buy)
    pack = _pack(offer, leaflet_count)
    if pack:
        out["pack"] = pack
    elif offer.multi_buy_section:
        # The price is for several pieces, and neither Kaufland nor the leaflet says how many.
        out["pack_unknown"] = True
    out["sections"] = list(offer.sections)
    return {k: v for k, v in out.items() if v is not None}


def build_offers(result: ScanResult, generated_at: dt.datetime) -> dict[str, Any]:
    """Every offer of every store (`offers/`): a shared catalog and one small file per store.

    Returns `index` (the stores and how many offers each has), `catalog` (each offer once, as
    most stores have it, and under `common` the keys of the offers most stores have) and `stores`.
    A store's offers are the common ones without its `missing` plus its `added`; `overrides`
    holds the fields in which its offer differs from the catalog (null removes a field). Listing
    only the differences keeps the 788 store files small: most offers are the same everywhere.
    """
    if generated_at.tzinfo is None:
        raise ValueError("generated_at must be timezone-aware")
    stamp = generated_at.isoformat(timespec="seconds")
    scanned = sorted(
        (r for r in result.results if r.offers_scanned and not r.offers_error and r.offers),
        key=lambda r: r.store.id,
    )
    records: dict[Offer, dict[str, Any]] = {}  # per distinct offer, shared between stores
    tally: dict[str, dict[Offer, int]] = {}
    for r in scanned:
        for o in r.offers:
            if o not in records:
                records[o] = _listed_offer(o, result.packs.get(o))
            counts = tally.setdefault(offer_key(o), {})
            counts[o] = counts.get(o, 0) + 1
    # Most common variant; ties go to the first one seen, in store order.
    usual = {key: max(counts, key=lambda o: counts[o]) for key, counts in tally.items()}
    catalog = {key: records[usual[key]] for key in sorted(usual)}
    common = {key for key, counts in tally.items() if 2 * sum(counts.values()) > len(scanned)}
    stores: dict[str, dict[str, Any]] = {}
    index = []
    for r in scanned:
        overrides: dict[str, dict[str, Any]] = {}
        own_keys = {offer_key(o) for o in r.offers}
        for o in r.offers:
            key = offer_key(o)
            if o == usual[key]:
                continue
            base, own = catalog[key], records[o]
            changed = {k: own.get(k) for k in base.keys() | own.keys() if base.get(k) != own.get(k)}
            if changed:
                overrides[key] = dict(sorted(changed.items()))
        stores[r.store.id] = {
            "schema_version": OFFERS_SCHEMA_VERSION,
            "generated_at": stamp,
            "id": r.store.id,
            "added": sorted(own_keys - common),
            "missing": sorted(common - own_keys),
            **({"overrides": dict(sorted(overrides.items()))} if overrides else {}),
        }
        s = r.store
        index.append(
            {
                "id": s.id,
                "name": s.name,
                "plz": s.plz,
                "city": s.city,
                "street": s.street,
                "lat": s.lat,
                "lng": s.lng,
                **({"url": s.url} if s.url else {}),
                "offers": len(r.offers),
            }
        )
    head = {"schema_version": OFFERS_SCHEMA_VERSION, "generated_at": stamp}
    return {
        "index": head | {"stores": index},
        "catalog": head | {"common": sorted(common), "products": catalog},
        "stores": stores,
    }
