# Asset scripts

Both scripts write into `site/` and are run by hand; the site itself has no
build step. Install the pinned versions once:

```sh
python3 -m venv .venv && .venv/bin/pip install -r scripts/requirements.txt
```

`.venv/bin/python scripts/<name>.py --check` regenerates in memory and fails if
a committed file differs, so it shows whether someone edited a source and forgot
to rerun the script.

## Images: `prepare-images.py`

The PNGs under `site/` are the sources and stay published as the fallback. The
script writes a smaller copy next to each PNG listed in `IMAGES`:

- `avif`: lossy AVIF at quality 90 with full-resolution colour, for rendered
  photos (steering wheel, DMS bust, voice orbs). The report it prints gives the
  worst PSNR, the largest channel difference and the share of pixels that moved
  by more than 4/255, over white, light grey, black and the dark panel.
- `webp-ll`: lossless WebP that decodes to exactly the PNG's pixels, for art
  where lossy coding saves little (the noise-textured thinking orb).

To add an image:

1. Put the PNG under `site/`, at the size the page needs for 3× screens.
2. Add it to `IMAGES` with `avif` for a photo or render, `webp-ll` for flat art,
   text or noise. Run the script. For `avif`, keep PSNR at 45 dB or more and the
   largest difference at 12/255 or less; if it falls short, use `webp-ll`.
3. Reference both files, modern first:
   - `<img>`: `<picture><source srcset="x.avif" type="image/avif"><img src="x.png" width height alt></picture>`.
     `<picture>` adds a level, so `> img`, `img + img` and `img:nth-child()`
     selectors need `picture` in them (see `site/voice/card.css`).
   - CSS background: keep `url("x.png")` and follow it with
     `background-image:image-set(url("x.avif") type("image/avif"),url("x.png") type("image/png"))`.
     Browsers without `type()` keep the PNG.
4. Give `<img>` its `width` and `height`. Add `loading="lazy"` only when the
   image starts below the fold and never swaps in during an animation.

## Fonts: `prepare-fonts.py`

Splits each Halden face in `site/assets/fonts/halden/` into `<face>-latin.woff2`
and `<face>-ext.woff2`, selected by `unicode-range`, without dropping any glyph,
layout feature, hinting or metric. The latin file also holds the symbols the
site shows (arrows, ≥, ▶, ●, ★, ♡, ⚠); add a code point to `CORE` when the site
starts to show another character often. The script prints the two
`unicode-range` lists; paste them into the `@font-face` rules at the top of
`site/index.html` if they change. The full faces stay in place for older links
and `tests/0xx/prompt-run.html`, but the page no longer loads them.
