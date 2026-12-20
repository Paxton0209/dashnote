"""Split each Halden face into a core file and a file with every other glyph.

The browser downloads a face only when the page uses a character in its
unicode-range. The core file holds Latin text plus every other character the
site shows that Halden draws (arrows, ≥, ▶, ●, ★, ♡, ⚠), so today's pages load
only core files. No glyph is dropped: together the two files cover the original
character map, and each keeps every layout feature, hinting and metric of the
source font.

Usage:  python3 scripts/prepare-fonts.py          (versions: scripts/requirements.txt)
        python3 scripts/prepare-fonts.py --check  (fails if the committed files are stale)
Source: site/assets/fonts/halden/<face>.woff2 (the full faces; still published
        so older links and tests/0xx/prompt-run.html keep working, but the page
        no longer references them)
Output: site/assets/fonts/halden/<face>-latin.woff2 and <face>-ext.woff2, and
        the two unicode-range lists used by the @font-face rules in site/index.html.
"""
import io
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

FONTS = Path(__file__).resolve().parent.parent / 'site/assets/fonts/halden'
FACES = [f'{family}-{weight}' for family in ('Halden', 'HaldenDisplay', 'HaldenDark')
         for weight in ('Regular', 'Medium', 'SemiBold')]

# Basic Latin, Latin-1, the spacing modifiers and punctuation that Latin text
# uses, the euro and trade marks and the minus sign (the same list as
# DriveScene-Studio), plus the symbols Dashnote shows: arrows, ≥, ▶, ●, ★, ♡, ⚠.
# Add a character here when the site starts to show it often.
CORE = [(0x0000, 0x00FF), (0x0131, 0x0131), (0x0152, 0x0153), (0x02BB, 0x02BC), (0x02C6, 0x02C6),
        (0x02DA, 0x02DA), (0x02DC, 0x02DC), (0x0304, 0x0304), (0x0308, 0x0308), (0x0329, 0x0329),
        (0x2000, 0x206F), (0x20AC, 0x20AC), (0x2122, 0x2122), (0x2190, 0x2199), (0x2212, 0x2212),
        (0x2215, 0x2215), (0x2265, 0x2265), (0x25B6, 0x25B6), (0x25CF, 0x25CF), (0x2605, 0x2605),
        (0x2661, 0x2661), (0x26A0, 0x26A0), (0xFEFF, 0xFEFF), (0xFFFD, 0xFFFD)]

# The ext range lists exactly the characters Halden draws outside CORE, so a
# character Halden lacks (Chinese, emoji, ⏭, ☑, ✕ ...) never downloads it and
# falls back to the system font as before.


def within(cp, ranges):
    return any(a <= cp <= b for a, b in ranges)


def spans(codepoints):
    out = []
    for cp in sorted(codepoints):
        if out and cp == out[-1][1] + 1:
            out[-1][1] = cp
        else:
            out.append([cp, cp])
    return out


def css(ranges):
    return ','.join('U+%04X' % a if a == b else 'U+%04X-%04X' % (a, b) for a, b in ranges)


def options():
    o = subset.Options()
    o.layout_features = ['*']
    o.layout_scripts = ['*']
    o.name_IDs = ['*']
    o.name_languages = ['*']
    o.name_legacy = True
    o.hinting = True
    o.legacy_kern = True
    o.notdef_glyph = True
    o.notdef_outline = True
    o.glyph_names = True
    o.prune_unicode_ranges = False
    o.prune_codepage_ranges = False
    o.recalc_bounds = False
    o.recalc_timestamp = False
    o.recalc_average_width = False
    o.recalc_max_context = False
    o.drop_tables = []
    o.passthrough_tables = True
    o.canonical_order = False
    o.flavor = 'woff2'
    return o


def build(source, codepoints):
    # Keep the source's font-wide bounding box (head, hhea): browsers rasterise
    # against it, so a recomputed box would move edge pixels slightly.
    font = TTFont(source, recalcTimestamp=False, recalcBBoxes=False)
    subsetter = subset.Subsetter(options())
    subsetter.populate(unicodes=codepoints)
    subsetter.subset(font)
    font.flavor = 'woff2'
    out = io.BytesIO()
    font.save(out)
    return out.getvalue()


def main():
    check = '--check' in sys.argv[1:]
    stale, printed = [], None
    for face in FACES:
        source = FONTS / f'{face}.woff2'
        cmap = set(TTFont(source).getBestCmap())
        core = [cp for cp in cmap if within(cp, CORE)]
        ext = [cp for cp in cmap if not within(cp, CORE)]
        for part, codepoints in (('latin', core), ('ext', ext)):
            target = FONTS / f'{face}-{part}.woff2'
            data = build(source, codepoints)
            if check:
                if not target.exists() or target.read_bytes() != data:
                    stale.append(target.name)
            else:
                target.write_bytes(data)
                print(f'{target.name}: {len(data)} bytes')
        ranges = (css(spans(core)), css(spans(ext)))
        if printed and printed != ranges:
            raise SystemExit(f'{source.name} covers different characters from the other faces')
        printed = ranges
    if stale:
        raise SystemExit('Out of date, run python3 scripts/prepare-fonts.py: ' + ', '.join(stale))
    print('latin unicode-range:', printed[0])
    print('ext unicode-range:  ', printed[1])


if __name__ == '__main__':
    main()
