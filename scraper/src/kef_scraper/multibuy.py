"""Quantities of multi-buy offers ("12 for 8.00").

Kaufland's offer data gives the total price of such an offer, and the quantity only in a separate
message that is often missing (for the "Ab Do." offers until Thursday, in some weeks for all of
them). The weekly leaflet prints the quantity as a line like

    12 x je 1-l-Packg.
    (1 l = 0.67)

Text in the PDF is not in reading order, so that line cannot be tied to a product name. Its pack
size and base price are the same strings as `unit` and `base_price` of the offer, though.

Offers without a base price have a line without one ("3 x je Stück", "2 x je Packg. 8 x 130
Blatt"). Only the unit ties it to an offer, so it counts for offers of a multi-buy category only.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from decimal import ROUND_CEILING, Decimal, InvalidOperation

from kef_scraper.models import Offer

# "12 x je 1-l-Packg. (1 l = 0.67)"; either part may wrap ("4 x \nje 150 - 180-g- \nDose").
_PACK_LINE = re.compile(r"(?<![\d.,])(\d{1,2})\s*x\s+(je\b.{1,80}?)\(([^()]{1,60})\)", re.DOTALL)
_PIECES = re.compile(r"(\d+) Stück")
_FREE = re.compile(r"(\d+) \+ (\d+) gratis")
_EACH = re.compile(r"entspr\. pro .*?(\d+\.\d\d)")
# For offers without a base price: "je 1-l-Packg." and "(1 l = 0.67)", whitespace removed.
_SIZE = re.compile(r"je(\d+(?:,\d+)?)-(kg|g|l|ml)-")
_BASE = re.compile(r"\(1(kg|l)=(\d+\.\d\d)\)")
_PER_BASE_UNIT = {"kg": ("kg", Decimal(1)), "g": ("kg", Decimal(1000)), "l": ("l", Decimal(1))}
_PER_BASE_UNIT["ml"] = ("l", Decimal(1000))
_CENT = Decimal("0.01")
_SPACE = r"\s*"


@dataclass(frozen=True, slots=True)
class PackLine:
    """One "N x je ..." line of a leaflet; `unit` and `base` without any whitespace."""

    count: int
    unit: str  # e.g. "je1-l-Packg."
    base: str  # e.g. "(1l=0.67)"


def _squash(text: str) -> str:
    return re.sub(r"\s+", "", text)


def parse_pack_lines(text: str) -> list[PackLine]:
    """Every multi-buy line in the text of a leaflet, repeated lines included."""
    lines = []
    for m in _PACK_LINE.finditer(text):
        count = int(m.group(1))
        if count > 1:
            lines.append(PackLine(count, _squash(m.group(2)), f"({_squash(m.group(3))})"))
    return lines


def _adds_up(offer: Offer, line: PackLine) -> bool:
    """For an offer without a base price: the leaflet's base price follows from price / count."""
    size = _SIZE.match(line.unit)
    base = _BASE.fullmatch(line.base)
    if size is None or base is None or offer.price is None:
        return False
    measure, per = _PER_BASE_UNIT[size.group(2)]
    if measure != base.group(1):
        return False
    try:
        amount = Decimal(size.group(1).replace(",", ".")) / per
        each = Decimal(offer.price) / line.count
    except InvalidOperation:
        return False
    return amount > 0 and abs(each / amount - Decimal(base.group(2))) <= _CENT


def pack_counts(lines: Sequence[PackLine], offers: Iterable[Offer]) -> dict[Offer, int]:
    """The quantity of each offer that the leaflet lines identify beyond doubt.

    An offer belongs to a line when its unit and base price are the line's; an offer without a
    base price when the line's base price follows from its price. Lines that fit more offers than
    there are such lines, or that disagree on the quantity, identify nothing.
    """
    groups: dict[tuple[str, str], list[int]] = {}
    for line in lines:
        groups.setdefault((line.unit, line.base), []).append(line.count)
    by_unit: dict[str, list[Offer]] = {}
    for offer in offers:
        if offer.unit and offer.price:
            by_unit.setdefault(_squash(offer.unit), []).append(offer)
    out: dict[Offer, int] = {}
    for (unit, base), counts in groups.items():
        if len(set(counts)) != 1:
            continue
        line = PackLine(counts[0], unit, base)
        same_unit = by_unit.get(unit, [])
        fits = [o for o in same_unit if o.base_price and _squash(o.base_price) == base]
        if not fits:
            fits = [o for o in same_unit if not o.base_price and _adds_up(o, line)]
        if fits and len(fits) <= len(counts):
            out |= dict.fromkeys(fits, line.count)
    return out


def bare_pack_counts(text: str, offers: Iterable[Offer]) -> dict[Offer, int]:
    """Quantities from leaflet lines without a base price, e.g. "3 x je Stück".

    Such a line names an offer of a multi-buy category that has no base price and exactly the
    line's unit. Where the units of several offers fit a line ("je Packg." and "je Packg. 8 x 130
    Blatt"), it is the longest. As in `pack_counts`, lines that fit more offers than there are such
    lines, or that disagree on the quantity, identify nothing.
    """
    by_unit: dict[str, list[Offer]] = {}
    for offer in offers:
        if offer.multi_buy_section and offer.unit and offer.price and not offer.base_price:
            by_unit.setdefault(_squash(offer.unit), []).append(offer)
    if not by_unit:
        return {}
    # The longest unit first: the regex takes the first that fits. Units may wrap anywhere.
    units = sorted(by_unit, key=len, reverse=True)
    names = "|".join(f"(?P<u{i}>{_SPACE.join(map(re.escape, u))})" for i, u in enumerate(units))
    pattern = re.compile(rf"(?<![\d.,])(\d{{1,2}}){_SPACE}x{_SPACE}(?:{names})(?!{_SPACE}\()")
    counts: dict[str, list[int]] = {}
    for m in pattern.finditer(text):
        unit = units[int((m.lastgroup or "u0")[1:])]
        if int(m.group(1)) > 1:
            counts.setdefault(unit, []).append(int(m.group(1)))
    out: dict[Offer, int] = {}
    for unit, found in counts.items():
        if len(set(found)) == 1 and len(by_unit[unit]) <= len(found):
            out |= dict.fromkeys(by_unit[unit], found[0])
    return out


def message_pack(multi_buy: Sequence[str]) -> tuple[int, str | None] | None:
    """Quantity and price per piece from Kaufland's own message, if it describes a multi-buy.

    ("3 Stück", "entspr. pro Beutel 1.34") -> (3, "1.34"); ("2 + 1 gratis", ...) -> 3 pieces.
    Other messages ("LIMITIERT:", "max. 4 Stück zum Aktionspreis 10.99") are not multi-buys.
    """
    if not multi_buy:
        return None
    pieces, free = _PIECES.fullmatch(multi_buy[0]), _FREE.fullmatch(multi_buy[0])
    if pieces:
        count = int(pieces.group(1))
    elif free:
        count = int(free.group(1)) + int(free.group(2))
    else:
        return None
    if count < 2:
        return None
    each = _EACH.search(" ".join(multi_buy[1:]))
    return count, each.group(1) if each else None


def each_price(price: str, count: int) -> str | None:
    """Price per piece, rounded up to the cent as Kaufland does (4.00 / 3 -> "1.34")."""
    try:
        return str((Decimal(price) / count).quantize(_CENT, rounding=ROUND_CEILING))
    except (InvalidOperation, ZeroDivisionError):
        return None
