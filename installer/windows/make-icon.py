# Draws SprintDesk.ico (every size Windows asks for) and logo.png (Setup's header) from the favicon's shapes
# (web/public/favicon.svg): a dark rounded square, three bars fading out, a dot. Needs Python with Pillow:
#   python3 installer/windows/make-icon.py
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).parent
S = 1024  # drawn large, then scaled down per size


def draw():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    k = S / 32
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(8 * k), fill=(0x14, 0x17, 0x1C, 255))
    width = int(3.2 * k)
    for x, top, alpha in ((8, 8, 1.0), (13.5, 13, 0.65), (19, 18, 0.4)):
        layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        ld.line([(x * k, top * k), (x * k, 24 * k)], fill=(0xED, 0xEB, 0xE4, int(255 * alpha)), width=width)
        r = width / 2
        for y in (top * k, 24 * k):
            ld.ellipse([x * k - r, y - r, x * k + r, y + r], fill=(0xED, 0xEB, 0xE4, int(255 * alpha)))
        img = Image.alpha_composite(img, layer)
    d = ImageDraw.Draw(img)
    r = 3.2 * k
    d.ellipse([24.5 * k - r, 21.5 * k - r, 24.5 * k + r, 21.5 * k + r], fill=(0xF2, 0xF2, 0xF2, 255))
    return img


big = draw()
big.resize((256, 256), Image.LANCZOS).save(HERE / "SprintDesk.ico", sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)])
big.resize((96, 96), Image.LANCZOS).save(HERE / "logo.png")
print("SprintDesk.ico, logo.png")
