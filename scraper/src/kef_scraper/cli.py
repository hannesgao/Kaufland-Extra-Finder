"""Command line entry point: `kef-scrape`."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import logging
import sys
from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from kef_scraper.build import (
    MAX_FAILURE_RATE,
    MIN_STORES,
    build_cards,
    build_deals,
    build_extra,
    build_offers,
    offers_problems,
    sanity_problems,
    with_history,
)
from kef_scraper.fetch import MAX_WORKERS, Fetcher, FetchError, HttpFetcher
from kef_scraper.offers import CARD_KEYWORDS
from kef_scraper.output import (
    build_snapshot,
    diff_extra,
    dump_json,
    read_history,
    read_pdf_checks,
    render_history,
    render_pdf_checks,
    render_report,
    render_summary_md,
    update_history,
    write_text_atomic,
)
from kef_scraper.parse import parse_sitemap
from kef_scraper.scan import (
    PDF_DELAY_S,
    PDF_RETRY_DELAY_S,
    PDF_RETRY_PAUSE_S,
    check_pdfs,
    read_packs,
    scan,
)

log = logging.getLogger("kef_scraper")

TZ = ZoneInfo("Europe/Berlin")
EXIT_OK = 0
EXIT_ERROR = 1
EXIT_SANITY = 2


def _workers(value: str) -> int:
    n = int(value)
    if not 1 <= n <= MAX_WORKERS:
        raise argparse.ArgumentTypeError(f"must be between 1 and {MAX_WORKERS}")
    return n


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="kef-scrape",
        description="Find Kaufland stores that currently publish an Extra-Angebote leaflet.",
    )
    p.add_argument(
        "--out", type=Path, default=Path("data"), help="output directory (default: data)"
    )
    p.add_argument(
        "--previous",
        type=Path,
        help="directory with the previous run's extra.json and history.csv (default: --out)",
    )
    p.add_argument("--stores", help="comma-separated store ids to scan instead of all stores")
    p.add_argument(
        "--workers", type=_workers, default=MAX_WORKERS, help="concurrent requests (1-4)"
    )
    p.add_argument("--delay", type=float, default=0.25, help="seconds to wait before each request")
    p.add_argument("--summary", type=Path, help="append a Markdown summary to this file")
    p.add_argument(
        "--offers",
        action="store_true",
        help="also read each store's offer overview; writes cards.json (trading-card offers), "
        "deals.json (offers of the Extra leaflets) and offers/ (every offer of every store)",
    )
    p.add_argument(
        "--skip-pdf-check",
        action="store_true",
        help="do not download new Extra PDFs to check which store they name",
    )
    p.add_argument("--pdf-delay", type=float, default=PDF_DELAY_S, help=argparse.SUPPRESS)
    p.add_argument(
        "--pdf-retry-pause", type=float, default=PDF_RETRY_PAUSE_S, help=argparse.SUPPRESS
    )
    p.add_argument(
        "--pdf-retry-delay", type=float, default=PDF_RETRY_DELAY_S, help=argparse.SUPPRESS
    )
    p.add_argument("--min-stores", type=int, default=MIN_STORES, help=argparse.SUPPRESS)
    p.add_argument(
        "--max-failure-rate", type=float, default=MAX_FAILURE_RATE, help=argparse.SUPPRESS
    )
    return p


def _earlier_stores(
    previous_dir: Path, previous: dict[str, Any] | None, today: dt.date
) -> tuple[list[dict[str, Any]], str]:
    """Store records of earlier runs (oldest first) and the date the history starts.

    An `extra.json` without `history_since` predates the history: its stores are seeded once
    from all snapshots, which keep each day's Extra stores with their leaflets.
    """
    stores = list(previous.get("stores", [])) if previous else []
    if previous and isinstance(previous.get("history_since"), str):
        return stores, previous["history_since"]
    snapshots = sorted((previous_dir / "snapshots").glob("*.json"))
    seeded: list[dict[str, Any]] = []
    for path in snapshots:
        snapshot = _load_json(path)
        if snapshot and isinstance(snapshot.get("extra"), list):
            seeded += snapshot["extra"]
    since = snapshots[0].stem if snapshots else today.isoformat()
    if seeded:
        log.info("seeding the Extra history from %d snapshots since %s", len(snapshots), since)
    return seeded + stores, since


def _load_json(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        log.warning("ignoring unreadable %s: %s", path, e)
        return None
    return data if isinstance(data, dict) else None


def _write_offers(directory: Path, offers: dict[str, Any], *, prune: bool) -> None:
    """Write the offer catalog, the store index and one file per store.

    A full scan also removes the files of stores it no longer has (closed stores). A partial scan
    writes its stores only and leaves the catalog and the index of the last full scan alone:
    they would no longer cover the other stores' files.
    """
    stores = directory / "stores"
    for store_id, record in offers["stores"].items():
        write_text_atomic(stores / f"{store_id}.json", dump_json(record, indent=None))
    if not prune:
        log.info(
            "wrote %d store files to %s (partial scan: no catalog)", len(offers["stores"]), stores
        )
        return
    for path in stores.glob("*.json"):
        if path.stem not in offers["stores"]:
            path.unlink()
    write_text_atomic(directory / "catalog.json", dump_json(offers["catalog"], indent=1))
    write_text_atomic(directory / "index.json", dump_json(offers["index"], indent=1))
    log.info("wrote %s (%d stores)", directory, len(offers["stores"]))


def main(
    argv: Sequence[str] | None = None,
    *,
    fetcher: Fetcher | None = None,
    now: dt.datetime | None = None,
) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s", stream=sys.stderr)
    fetcher = fetcher or HttpFetcher(delay=args.delay)
    out: Path = args.out
    previous_dir: Path = args.previous or out

    try:
        fetcher.preflight()
        stores, list_errors = parse_sitemap(fetcher.sitemap())
    except FetchError as e:
        log.error("cannot load store list: %s", e)
        return EXIT_ERROR
    if not stores:
        log.error("cannot load store list: the sitemap lists no store pages")
        return EXIT_ERROR

    full_scan = not args.stores
    if args.stores:
        wanted = {s.strip() for s in args.stores.split(",") if s.strip()}
        unknown = wanted - {s.id for s in stores}
        if unknown:
            log.error("unknown store ids: %s", ", ".join(sorted(unknown)))
            return EXIT_ERROR
        stores = [s for s in stores if s.id in wanted]
        list_errors = []

    result = scan(
        fetcher,
        stores,
        workers=args.workers,
        full_scan=full_scan,
        list_errors=tuple(list_errors),
        with_offers=args.offers,
    )
    if args.offers and not args.skip_pdf_check:
        result = replace(result, packs=read_packs(fetcher, result, delay=args.pdf_delay))
    now = now or dt.datetime.now(TZ)
    pdf_cache = read_pdf_checks(previous_dir / "pdf_checks.json")
    if args.skip_pdf_check:
        pdf_checks = pdf_cache
    else:
        pdf_checks = check_pdfs(
            fetcher,
            result,
            pdf_cache,
            delay=args.pdf_delay,
            retry_pause=args.pdf_retry_pause,
            retry_delay=args.pdf_retry_delay,
        )
    extra = build_extra(result, now, pdf_checks)
    previous = _load_json(previous_dir / "extra.json")
    earlier, history_since = _earlier_stores(previous_dir, previous, now.date())
    extra = with_history(extra, result, earlier, history_since)
    diff = diff_extra(previous, extra)
    problems = sanity_problems(
        result, min_stores=args.min_stores, max_failure_rate=args.max_failure_rate
    )
    # Trading cards are published separately: a bad offer scan keeps the previous cards.json
    # but does not hold back extra.json.
    card_problems = (
        offers_problems(result, max_failure_rate=args.max_failure_rate) if args.offers else []
    )
    cards = build_cards(result, now, CARD_KEYWORDS) if args.offers and not card_problems else None
    deals = build_deals(result, extra, pdf_checks, now) if cards is not None else None
    offers = build_offers(result, now) if cards is not None else None

    sys.stdout.write(
        render_report(result, extra, diff, cards, card_problems, pdf_checks, deals, offers)
    )
    if args.summary:
        args.summary.parent.mkdir(parents=True, exist_ok=True)
        with args.summary.open("a", encoding="utf-8") as f:
            f.write(
                render_summary_md(
                    result, extra, diff, problems, cards, card_problems, pdf_checks, deals, offers
                )
            )

    if problems:
        for p in problems:
            log.error("sanity check failed: %s", p)
        log.error("not writing any output; previous data stays in place")
        return EXIT_SANITY

    history = update_history(read_history(previous_dir / "history.csv"), extra, now.date())
    write_text_atomic(
        out / "snapshots" / f"{now.date().isoformat()}.json",
        dump_json(build_snapshot(result, extra, now), indent=1),
    )
    write_text_atomic(out / "history.csv", render_history(history))
    write_text_atomic(out / "pdf_checks.json", render_pdf_checks(pdf_checks))
    write_text_atomic(out / "extra.json", dump_json(extra))
    log.info("wrote %s", out / "extra.json")
    for p in card_problems:
        log.warning("offer scan: %s; cards.json, deals.json and offers/ not updated", p)
    if cards is not None:
        write_text_atomic(out / "cards.json", dump_json(cards))
        log.info("wrote %s", out / "cards.json")
    if deals is not None:
        write_text_atomic(out / "deals.json", dump_json(deals))
        log.info("wrote %s", out / "deals.json")
    if offers is not None:
        _write_offers(out / "offers", offers, prune=full_scan)
    return EXIT_OK


def run() -> None:
    sys.exit(main())


if __name__ == "__main__":
    run()
