"""Quantities of multi-buy offers: leaflet lines, Kaufland's message, catalog fields."""

from __future__ import annotations

import datetime as dt
import json
from dataclasses import replace
from typing import Any, ClassVar
from zoneinfo import ZoneInfo

import pytest

from conftest import FakeFetcher, make_pdf
from kef_scraper.build import build_offers
from kef_scraper.fetch import MAX_WEEKLY_PDF_BYTES, FetchError
from kef_scraper.models import Offer, ScanResult, Store, StoreResult, Tile
from kef_scraper.multibuy import (
    PackLine,
    bare_pack_counts,
    each_price,
    message_pack,
    pack_counts,
    parse_pack_lines,
)
from kef_scraper.offers import parse_offers
from kef_scraper.output import catalog_lines
from kef_scraper.scan import read_packs

NOW = dt.datetime(2026, 12, 2, 12, 0, tzinfo=ZoneInfo("Europe/Berlin"))
WEEK = dt.date(2026, 11, 29)
PDF_A = "https://assets.leaflets.schwarz/leaflets/pdfs/aaaa/Prospekt-00.pdf"
PDF_B = "https://assets.leaflets.schwarz/leaflets/pdfs/bbbb/Prospekt-00.pdf"


def _offer(kl_nr: str, price: str, unit: str, base: str | None = None, **fields: Any) -> Offer:
    return Offer(
        kl_nr=kl_nr,
        title=f"Artikel {kl_nr}",
        subtitle="",
        price=price,
        unit=unit,
        shown_from=WEEK,
        shown_to=WEEK + dt.timedelta(days=6),
        sales_from=None,
        sales_to=None,
        category="x",
        week="current",
        base_price=base,
        **fields,
    )


MILK = _offer("1", "8.00", "je 1-l-Packg.", multi_buy_section=True)
SAUCE = _offer("2", "3.00", "je 420-g-Glas", "(1 kg = 2.39)", multi_buy_section=True)
NUTS = _offer("3", "5.37", "je 150 - 180-g-Dose", "(1 kg = 7.50 - 9.00)", multi_buy_section=True)
OAT_DRINK = _offer("4", "1.79", "je 1-l-Packg.")  # same pack as the milk, not a multi-buy
# As pypdf returns the leaflet: wrapped lines, prices of other offers in between.
LEAFLET = [
    "KNÜLLER",
    "0.79",
    "nur",
    "12 x je 1-l-Packg.",
    "(1 l = 0.67)",
    "je 420-g-Glas",
    "(1 kg = 2.84)  ",
    "3 x je 420-g-Glas",
    "(1 kg = 2.39)  ",
    "4 x je 150 - 180-g- ",
    "Dose",
    "(1 kg = 7.50 - 9.00)  ",
    "je Ka. 12 x 1-l-PET-Fl.",
    "(1 l = 0.67)",
    "12 x SEVERIN Filterkaffeemaschine",
]


class TestParsePackLines:
    def test_reads_count_unit_and_base_price(self) -> None:
        assert parse_pack_lines("\n".join(LEAFLET)) == [
            PackLine(12, "je1-l-Packg.", "(1l=0.67)"),
            PackLine(3, "je420-g-Glas", "(1kg=2.39)"),
            PackLine(4, "je150-180-g-Dose", "(1kg=7.50-9.00)"),
        ]

    def test_count_on_its_own_line(self) -> None:
        text = "1.69\n4 x  \nje 75 - 100-g-Packg.\n(1 kg = 7.50 - 10.00)"
        assert parse_pack_lines(text) == [PackLine(4, "je75-100-g-Packg.", "(1kg=7.50-10.00)")]

    def test_a_price_before_the_count_is_not_part_of_it(self) -> None:
        assert parse_pack_lines("1.29 3 x je 420-g-Glas (1 kg = 2.39)")[0].count == 3
        assert parse_pack_lines("1.293 x je 420-g-Glas (1 kg = 2.39)") == []

    def test_single_piece_is_no_multi_buy(self) -> None:
        assert parse_pack_lines("1 x je 420-g-Glas (1 kg = 2.39)") == []


class TestPackCounts:
    LINES = parse_pack_lines("\n".join(LEAFLET))

    def test_matches_unit_and_base_price(self) -> None:
        found = pack_counts(self.LINES, [MILK, SAUCE, NUTS, OAT_DRINK])
        assert found == {MILK: 12, SAUCE: 3, NUTS: 4}

    def test_offer_without_base_price_must_add_up(self) -> None:
        # 8.00 / 12 = 0.67 per litre; 1.79 / 12 is not.
        assert pack_counts(self.LINES, [OAT_DRINK]) == {}
        assert pack_counts(self.LINES, [replace(MILK, price="9.99")]) == {}

    def test_pack_size_in_grams(self) -> None:
        offer = _offer("5", "3.00", "je 500-g-Packg.")
        lines = [PackLine(3, "je500-g-Packg.", "(1kg=2.00)")]
        assert pack_counts(lines, [offer]) == {offer: 3}

    def test_more_offers_than_lines_identify_nothing(self) -> None:
        twin = replace(SAUCE, kl_nr="9")
        assert pack_counts(self.LINES, [SAUCE, twin]) == {}

    def test_one_line_per_offer_identifies_both(self) -> None:
        twin = replace(SAUCE, kl_nr="9")
        lines = [*self.LINES, PackLine(3, "je420-g-Glas", "(1kg=2.39)")]
        assert pack_counts(lines, [SAUCE, twin]) == {SAUCE: 3, twin: 3}

    def test_lines_that_disagree_identify_nothing(self) -> None:
        lines = [
            PackLine(3, "je420-g-Glas", "(1kg=2.39)"),
            PackLine(4, "je420-g-Glas", "(1kg=2.39)"),
        ]
        assert pack_counts(lines, [SAUCE]) == {}

    def test_another_base_price_does_not_match(self) -> None:
        assert pack_counts(self.LINES, [replace(SAUCE, base_price="(1 kg = 2.84)")]) == {}


class TestMessagePack:
    @pytest.mark.parametrize(
        ("message", "expected"),
        [
            (("3 Stück", "entspr. pro Beutel 1.34"), (3, "1.34")),
            (("2 + 1 gratis", "entspr. pro Stück 6.00"), (3, "6.00")),
            (("12 Stück",), (12, None)),
            (("LIMITIERT:", "max. 4 Stück zum Aktionspreis 10.99"), None),
            ((), None),
        ],
    )
    def test_message(
        self, message: tuple[str, ...], expected: tuple[int, str | None] | None
    ) -> None:
        assert message_pack(message) == expected

    def test_each_price_is_rounded_up(self) -> None:
        assert each_price("4.00", 3) == "1.34"
        assert each_price("8.00", 12) == "0.67"
        assert each_price("3.00", 3) == "1.00"
        assert each_price("abc", 3) is None


def _page(*categories: tuple[str, list[dict[str, Any]]]) -> str:
    data = {
        "component": "OfferTemplate",
        "props": {
            "offerData": {
                "cycles": [
                    {
                        "categories": [
                            {"name": name, "displayName": name, "offers": offers}
                            for name, offers in categories
                        ]
                    }
                ]
            }
        },
    }
    return f"<script>window.SSR['x'] = {json.dumps(data, separators=(',', ':'))}</script>"


class TestMultiBuySection:
    RAW: ClassVar[dict[str, str]] = {
        "klNr": "1",
        "title": "Milch",
        "dateFrom": "2026-11-29",
        "dateTo": "2026-12-05",
    }

    def test_offer_of_a_multi_buy_category(self) -> None:
        page = _page(("Knüller", [self.RAW]), ("767_MultiBuy2", [self.RAW]))
        (offer,) = parse_offers(page) or []
        assert offer.multi_buy_section

    def test_other_offers(self) -> None:
        (offer,) = parse_offers(_page(("Knüller", [self.RAW]))) or []
        assert not offer.multi_buy_section


def _store(store_id: str) -> Store:
    return Store(id=store_id, name=store_id, plz="76227", city="x", street="y", lat=49.0, lng=8.4)


def _result(store_id: str, pdf: str, *offers: Offer) -> StoreResult:
    tile = Tile("KDZ1", "Prospekt", WEEK.isoformat(), pdf, None)
    return StoreResult(store=_store(store_id), weekly=(tile,), offers_scanned=True, offers=offers)


def _scan(*results: StoreResult, packs: dict[Offer, int] | None = None) -> ScanResult:
    return ScanResult(results=results, full_scan=False, packs=packs or {})


ROLLS = _offer("5", "1.00", "je Stück", multi_buy_section=True)
PAPER = _offer("6", "5.00", "je Packg. 8 x 130 Blatt", multi_buy_section=True)
# Lines without a base price, as pypdf returns them; a single roll follows.
BARE = (
    "KNÜLLER\n1.29\nnur\n3 x je Stück \nKNÜLLER\n0.49\nje Stück\n"
    "2 x je Packg.  \n8 x 130 Blatt  HAKLE \n"
)


class TestBarePackCounts:
    def test_the_unit_names_an_offer_of_a_multi_buy_category(self) -> None:
        assert bare_pack_counts(BARE, [ROLLS, PAPER, MILK, SAUCE]) == {ROLLS: 3, PAPER: 2}

    def test_not_an_offer_outside_the_multi_buy_categories(self) -> None:
        assert bare_pack_counts(BARE, [replace(ROLLS, multi_buy_section=False)]) == {}

    def test_not_an_offer_with_a_base_price(self) -> None:
        assert bare_pack_counts(BARE, [replace(ROLLS, base_price="(1 kg = 4.00)")]) == {}

    def test_a_line_with_a_base_price_is_not_a_bare_line(self) -> None:
        text = "3 x je Stück\n(1 kg = 2.39)"
        assert bare_pack_counts(text, [ROLLS]) == {}

    def test_the_longest_unit_takes_the_line(self) -> None:
        pack = _offer("7", "4.00", "je Packg.", multi_buy_section=True)
        assert bare_pack_counts(BARE, [pack, PAPER]) == {PAPER: 2}

    def test_more_offers_than_lines_identify_nothing(self) -> None:
        twin = replace(ROLLS, kl_nr="8")
        assert bare_pack_counts(BARE, [ROLLS, twin]) == {}
        assert bare_pack_counts(BARE + BARE, [ROLLS, twin]) == {ROLLS: 3, twin: 3}

    def test_lines_that_disagree_identify_nothing(self) -> None:
        assert bare_pack_counts(BARE + "4 x je Stück", [ROLLS]) == {}

    def test_part_of_a_number_or_a_single_piece_is_no_quantity(self) -> None:
        assert bare_pack_counts("1.293 x je Stück", [ROLLS]) == {}
        assert bare_pack_counts("1.29\n3 x je Stück", [ROLLS]) == {ROLLS: 3}
        assert bare_pack_counts("1 x je Stück", [ROLLS]) == {}


class TestReadPacks:
    def test_lines_without_a_base_price_count_too(self) -> None:
        fetcher = FakeFetcher([], {}, pdfs={PDF_A: make_pdf([*LEAFLET, "3 x je Stück", "nur"])})
        scan = _scan(_result("DE1", PDF_A, MILK, ROLLS))
        assert read_packs(fetcher, scan, delay=0) == {MILK: 12, ROLLS: 3}

    def test_one_leaflet_settles_the_offer_for_every_store(self) -> None:
        fetcher = FakeFetcher([], {}, pdfs={PDF_A: make_pdf(LEAFLET)})
        scan = _scan(_result("DE1", PDF_A, MILK, SAUCE), _result("DE2", PDF_B, MILK, SAUCE))
        assert read_packs(fetcher, scan, delay=0) == {MILK: 12, SAUCE: 3}
        assert fetcher.pdf_requests == [PDF_A]
        assert fetcher.pdf_limits == {PDF_A: MAX_WEEKLY_PDF_BYTES}  # larger than Extra PDFs

    def test_reads_the_leaflet_most_stores_share(self) -> None:
        fetcher = FakeFetcher([], {}, pdfs={PDF_B: make_pdf(LEAFLET)})
        scan = _scan(
            _result("DE1", PDF_A, MILK), _result("DE2", PDF_B, MILK), _result("DE3", PDF_B, MILK)
        )
        read_packs(fetcher, scan, delay=0)
        assert fetcher.pdf_requests == [PDF_B]

    def test_another_leaflet_for_an_offer_the_first_store_does_not_have(self) -> None:
        fetcher = FakeFetcher([], {}, pdfs={PDF_A: make_pdf(LEAFLET), PDF_B: make_pdf(LEAFLET)})
        scan = _scan(_result("DE1", PDF_A, MILK), _result("DE2", PDF_B, MILK, NUTS))
        assert read_packs(fetcher, scan, delay=0) == {MILK: 12, NUTS: 4}
        assert fetcher.pdf_requests == [PDF_A, PDF_B]

    def test_no_second_leaflet_for_an_offer_the_first_one_did_not_name(self) -> None:
        fetcher = FakeFetcher([], {}, pdfs={PDF_A: make_pdf(["nichts"]), PDF_B: make_pdf(LEAFLET)})
        scan = _scan(_result("DE1", PDF_A, MILK), _result("DE2", PDF_B, MILK))
        assert read_packs(fetcher, scan, delay=0) == {}
        assert fetcher.pdf_requests == [PDF_A]

    def test_reads_at_most_the_limit(self) -> None:
        pdfs = {f"https://x/{i}.pdf": make_pdf(["nichts"]) for i in range(6)}
        results = [
            _result(f"DE{i}", url, _offer(str(i), "3.00", "je Stück", multi_buy_section=True))
            for i, url in enumerate(pdfs)
        ]
        fetcher = FakeFetcher([], {}, pdfs=pdfs)
        read_packs(fetcher, _scan(*results), delay=0, limit=3)
        assert len(fetcher.pdf_requests) == 3

    def test_failed_download_and_broken_pdf_are_skipped(self) -> None:
        fetcher = FakeFetcher([], {}, pdfs={PDF_A: FetchError("503"), PDF_B: b"no pdf"})
        scan = _scan(_result("DE1", PDF_A, MILK), _result("DE2", PDF_B, MILK, NUTS))
        assert read_packs(fetcher, scan, delay=0) == {}

    def test_offers_of_another_week_are_not_matched(self) -> None:
        later = replace(
            MILK, shown_from=WEEK + dt.timedelta(days=7), shown_to=WEEK + dt.timedelta(days=13)
        )
        fetcher = FakeFetcher([], {}, pdfs={PDF_A: make_pdf(LEAFLET)})
        assert read_packs(fetcher, _scan(_result("DE1", PDF_A, later)), delay=0) == {}

    def test_nothing_to_read_without_offers(self) -> None:
        fetcher = FakeFetcher([], {})
        assert read_packs(fetcher, _scan(_result("DE1", PDF_A)), delay=0) == {}
        assert fetcher.pdf_requests == []


class TestCatalog:
    def _products(self, *offers: Offer, packs: dict[Offer, int] | None = None) -> dict[str, Any]:
        built = build_offers(_scan(_result("DE1", PDF_A, *offers), packs=packs), NOW)
        self.built = built
        return {p["kl_nr"]: p for p in built["catalog"]["products"].values()}

    def test_quantity_from_the_leaflet(self) -> None:
        products = self._products(MILK, OAT_DRINK, packs={MILK: 12})
        assert products["1"]["pack"] == {"count": 12, "source": "leaflet", "each": "0.67"}
        assert "pack" not in products["4"]
        assert "pack_unknown" not in products["4"]

    def test_kauflands_message_wins(self) -> None:
        offer = replace(SAUCE, multi_buy=("3 Stück", "entspr. pro Glas 1.00"))
        products = self._products(offer, packs={offer: 3})
        assert products["2"]["pack"] == {"count": 3, "source": "kaufland", "each": "1.00"}

    def test_conflict_is_kept_and_reported(self) -> None:
        offer = replace(SAUCE, multi_buy=("3 Stück", "entspr. pro Glas 1.00"))
        products = self._products(offer, packs={offer: 4})
        assert products["2"]["pack"]["conflict"] == 4
        assert any("quantity differs: 2" in line for line in catalog_lines(self.built))

    def test_multi_buy_category_without_a_quantity(self) -> None:
        products = self._products(MILK)
        assert products["1"]["pack_unknown"] is True
        assert "pack" not in products["1"]
        assert any("no quantity: 1" in line for line in catalog_lines(self.built))

    def test_limit_message_is_no_pack(self) -> None:
        offer = replace(OAT_DRINK, multi_buy=("LIMITIERT:", "max. 4 Stück zum Aktionspreis 1.79"))
        assert "pack" not in self._products(offer)["4"]
