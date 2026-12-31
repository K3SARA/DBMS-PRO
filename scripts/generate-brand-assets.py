"""Regenerate every Rainbow Distributors logo/icon from the master logo.

Usage: python scripts/generate-brand-assets.py   (needs Pillow)
Master: build/rainbow-logo-source.png (1024x1024, round seal on black)

Two versions are made: the whole seal (login, splash), and the red "R" from its centre for places
where the seal would be too small to read (icons, menus, bills).
"""
import glob
import os
from PIL import Image, ImageChops, ImageDraw

os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
BLACK = (0, 0, 0, 255)
CLEAR = (0, 0, 0, 0)
RES = 'android/app/src/main/res'
LANCZOS = Image.LANCZOS

src = Image.open('build/rainbow-logo-source.png').convert('RGB')


def masked(img, radius):
    """Round the corners (radius = fraction of the width, 0.5 = circle)."""
    n = img.width * 4
    m = Image.new('L', (n, n), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, n - 1, n - 1), radius=int(n * radius), fill=255)
    out = img.convert('RGBA')
    out.putalpha(m.resize(img.size, LANCZOS))
    return out


def fit(art, size, scale, bg=CLEAR):
    """Centre art on a canvas, its longest fit taking `scale` of the canvas."""
    w, h = size
    r = min(w * scale / art.width, h * scale / art.height)
    small = art.resize((max(1, round(art.width * r)), max(1, round(art.height * r))), LANCZOS)
    out = Image.new('RGBA', size, bg)
    out.alpha_composite(small, ((w - small.width) // 2, (h - small.height) // 2))
    return out


# The seal sits slightly right of and below the centre: re-centre it on black, then cut a circle
CX, CY, R = 531, 531, 516
square = Image.new('RGB', (2 * R, 2 * R), (0, 0, 0))
square.paste(src, (R - CX, R - CY))
seal = masked(square, 0.5)

# The "R" with its swoosh, without the words and the lorry, on a transparent background
area = Image.new('L', src.size, 0)
d = ImageDraw.Draw(area)
d.rectangle((290, 410, 408, 680), fill=255)
d.rectangle((408, 410, 560, 508), fill=255)
d.rectangle((408, 606, 560, 680), fill=255)
d.rectangle((526, 580, 560, 606), fill=255)
r, g, b = src.split()
light = ImageChops.lighter(ImageChops.lighter(r, g), b)
alpha = light.point(lambda v: 0 if v < 70 else min(255, round((v - 70) * 255 / 150)))
mark = src.convert('RGBA')
mark.putalpha(ImageChops.multiply(alpha, area))
box = mark.getchannel('A').getbbox()
# For white paper: the red only, because the white arc would leave a grey outline
red = ImageChops.subtract(r, ImageChops.lighter(g, b)).point(lambda v: 0 if v < 70 else min(255, round((v - 70) * 255 / 110)))
paper = src.convert('RGBA')
paper.putalpha(ImageChops.multiply(red, area))
paper = paper.crop(box)
mark = mark.crop(box)

fit(seal, (720, 720), 1).save('src/assets/rainbow-logo.png', optimize=True)
fit(seal, (720, 720), 1).save('public/logo.png', optimize=True)
fit(paper, (512, 512), 0.68).save('src/assets/rainbow-mark.png', optimize=True)
tile = masked(fit(mark, (512, 512), 0.74, BLACK), 0.2)
tile.save('src/assets/rainbow-icon.png', optimize=True)
tile.save('public/app-icon.png', optimize=True)
tile.save('build/icon.png', optimize=True)
masked(fit(mark, (64, 64), 0.84, BLACK), 0.2).save('public/favicon.png', optimize=True)

for name, launcher, fg in (('mdpi', 48, 108), ('hdpi', 72, 162), ('xhdpi', 96, 216),
                           ('xxhdpi', 144, 324), ('xxxhdpi', 192, 432)):
    folder = f'{RES}/mipmap-{name}'
    fit(mark, (launcher, launcher), 0.72, BLACK).save(f'{folder}/ic_launcher.png', optimize=True)
    masked(fit(mark, (launcher, launcher), 0.6, BLACK), 0.5).save(f'{folder}/ic_launcher_round.png', optimize=True)
    fit(mark, (fg, fg), 0.42).save(f'{folder}/ic_launcher_foreground.png', optimize=True)

for f in glob.glob(f'{RES}/drawable*/splash.png'):
    size = Image.open(f).size
    side = round(min(size) * 0.6)
    canvas = Image.new('RGBA', size, BLACK)
    canvas.alpha_composite(fit(seal, (side, side), 1), ((size[0] - side) // 2, (size[1] - side) // 2))
    canvas.convert('RGB').save(f, optimize=True)
