"""Encode the site's PNG illustrations as AVIF or WebP next to the PNG.

The page asks for the modern file first and keeps the PNG as the fallback
(<picture> for <img>, image-set() for CSS backgrounds), so the PNG stays the
source of truth and stays published.

Each image has one fixed setting in IMAGES:
  avif      lossy AVIF, quality 90, full-resolution colour (4:4:4). Used for the
            rendered photos, where it is about a fifth of the PNG and the
            difference is far below what the eye can see (see the report).
  webp-ll   lossless WebP with exact colours: decodes to the same pixels as the
            PNG. Used where lossy coding saves little (the noise-textured orb).

Usage:  python3 scripts/prepare-images.py          (versions: scripts/requirements.txt)
        python3 scripts/prepare-images.py --check  (fails if a committed file is stale)
The output is byte-for-byte reproducible with the pinned Pillow wheel.

Adding an image: put the PNG under site/, add it to IMAGES with "avif" for a
photo or render, "webp-ll" for flat art, text or noise, run the script, check
that the report shows PSNR >= 45 dB and max difference <= 12, then reference it
the way the existing ones are (see scripts/README.md).
"""
import io
import math
import sys
from pathlib import Path

from PIL import Image

SITE = Path(__file__).resolve().parent.parent / 'site'

IMAGES = {
    'assets/dms-bust-light.png': 'avif',
    'assets/dms-bust-dark.png': 'avif',
    'assets/steer-hands-light.png': 'avif',
    'assets/steer-hands-dark.png': 'avif',
    'voice/orb-user.png': 'avif',
    'voice/orb-reply.png': 'avif',
    'voice/orb-ask.png': 'avif',
    'voice/orb-thinking.png': 'webp-ll',
}

SETTINGS = {
    'avif': ('.avif', 'AVIF', dict(quality=90, subsampling='4:4:4', speed=2, codec='aom', max_threads=1)),
    'webp-ll': ('.webp', 'WEBP', dict(lossless=True, quality=100, method=6, exact=True)),
}

# Backgrounds the images sit on: white and the light stage, black and the dark panel.
BACKDROPS = [(255, 255, 255), (242, 242, 242), (0, 0, 0), (22, 22, 24)]


def encode(png, kind):
    ext, fmt, kw = SETTINGS[kind]
    image = Image.open(png)
    image.load()
    out = io.BytesIO()
    image.save(out, fmt, **kw)
    return png.with_suffix(ext), out.getvalue()


def difference(png, data):
    """Worst PSNR, largest channel difference and share of pixels off by more
    than 4/255, over every backdrop the image is composited on."""
    a = Image.open(png).convert('RGBA')
    b = Image.open(io.BytesIO(data)).convert('RGBA')
    worst = (99.0, 0, 0.0)
    for colour in BACKDROPS:
        bg = Image.new('RGBA', a.size, colour + (255,))
        x = Image.alpha_composite(bg, a).convert('RGB').tobytes()
        y = Image.alpha_composite(bg, b).convert('RGB').tobytes()
        diffs = [abs(p - q) for p, q in zip(x, y)]
        mse = sum(d * d for d in diffs) / len(diffs)
        psnr = 99.0 if mse == 0 else 10 * math.log10(255 * 255 / mse)
        pixels = [max(diffs[i:i + 3]) for i in range(0, len(diffs), 3)]
        share = 100 * sum(p > 4 for p in pixels) / len(pixels)
        worst = (min(worst[0], psnr), max(worst[1], max(diffs)), max(worst[2], share))
    return worst


def main():
    check = '--check' in sys.argv[1:]
    stale = []
    for name, kind in IMAGES.items():
        png = SITE / name
        target, data = encode(png, kind)
        if check:
            if not target.exists() or target.read_bytes() != data:
                stale.append(str(target.relative_to(SITE)))
            continue
        target.write_bytes(data)
        psnr, peak, share = difference(png, data)
        print(f'{target.relative_to(SITE)}: {png.stat().st_size} -> {len(data)} bytes, '
              f'PSNR {psnr:.1f} dB, max diff {peak}/255, {share:.2f}% pixels > 4/255')
    if stale:
        raise SystemExit('Out of date, run python3 scripts/prepare-images.py: ' + ', '.join(stale))


if __name__ == '__main__':
    main()
