"""Regenerate every DBMS Pro logo/icon from the master logo.

Usage: python scripts/generate-brand-assets.py   (needs Pillow)
Master: build/dbms-pro-logo-source.png (transparent PNG, symbol above wordmark)
"""
import glob
import os
from PIL import Image, ImageDraw

os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
WHITE = (255, 255, 255, 255)
RES = 'android/app/src/main/res'
LANCZOS = Image.LANCZOS

src = Image.open('build/dbms-pro-logo-source.png').convert('RGBA')
# Drop the near-transparent noise around the artwork, keep the anti-aliased edges
alpha = src.getchannel('A').point(lambda v: 0 if v < 40 else min(255, round((v - 40) * 255 / 200)))
src.putalpha(alpha)
clean = Image.new('RGBA', src.size, (255, 255, 255, 0))
clean.paste(src, (0, 0), alpha.point(lambda v: 255 if v else 0))

logo = clean.crop(clean.getchannel('A').getbbox())
symbol = clean.crop((0, 0, clean.width, 635))  # above the wordmark
symbol = symbol.crop(symbol.getchannel('A').getbbox())


def fit(art, size, scale, bg=(255, 255, 255, 0)):
    """Centre art on a canvas, its longest fit taking `scale` of the canvas."""
    w, h = size
    r = min(w * scale / art.width, h * scale / art.height)
    small = art.resize((max(1, round(art.width * r)), max(1, round(art.height * r))), LANCZOS)
    out = Image.new('RGBA', size, bg)
    out.alpha_composite(small, ((w - small.width) // 2, (h - small.height) // 2))
    return out


def masked(img, radius):
    """White tile with rounded corners (radius = fraction of the width)."""
    n = img.width * 4
    m = Image.new('L', (n, n), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, n - 1, n - 1), radius=int(n * radius), fill=255)
    out = img.copy()
    out.putalpha(m.resize(img.size, LANCZOS))
    return out


fit(logo, (720, 720), 0.96).save('src/assets/dbms-pro-logo.png', optimize=True)
fit(symbol, (512, 512), 0.72).save('src/assets/dbms-pro-mark.png', optimize=True)
fit(logo, (720, 720), 0.96).save('public/logo.png', optimize=True)
tile = masked(fit(symbol, (512, 512), 0.72, WHITE), 0.2)
tile.save('public/app-icon.png', optimize=True)
tile.save('build/icon.png', optimize=True)
masked(fit(symbol, (64, 64), 0.82, WHITE), 0.2).save('public/favicon.png', optimize=True)

for name, launcher, fg in (('mdpi', 48, 108), ('hdpi', 72, 162), ('xhdpi', 96, 216),
                           ('xxhdpi', 144, 324), ('xxxhdpi', 192, 432)):
    d = f'{RES}/mipmap-{name}'
    fit(symbol, (launcher, launcher), 0.7, WHITE).save(f'{d}/ic_launcher.png', optimize=True)
    masked(fit(symbol, (launcher, launcher), 0.6, WHITE), 0.5).save(f'{d}/ic_launcher_round.png', optimize=True)
    fit(symbol, (fg, fg), 0.44).save(f'{d}/ic_launcher_foreground.png', optimize=True)

for f in glob.glob(f'{RES}/drawable*/splash.png'):
    size = Image.open(f).size
    side = round(min(size) * 0.5)
    canvas = Image.new('RGBA', size, WHITE)
    canvas.alpha_composite(fit(logo, (side, side), 1), ((size[0] - side) // 2, (size[1] - side) // 2))
    canvas.convert('RGB').save(f, optimize=True)
