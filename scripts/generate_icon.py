#!/usr/bin/env python3
"""Generate MacBox's original app icon PNGs (requires Pillow)."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / "MacBox" / "Assets.xcassets" / "AppIcon.appiconset"
S = 2048
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

# Soft rounded-square body with vertical gradient.
margin = int(S * 0.08)
radius = int(S * 0.22)
body = Image.new("RGBA", (S, S), (0, 0, 0, 0))
bd = ImageDraw.Draw(body)
for y in range(margin, S - margin):
    t = (y - margin) / (S - 2 * margin)
    r = int(30 + 20 * (1 - t))
    g = int(36 + 26 * (1 - t))
    b = int(54 + 44 * (1 - t))
    bd.line([(margin, y), (S - margin, y)], fill=(r, g, b, 255))
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([margin, margin, S - margin, S - margin], radius=radius, fill=255)
img.paste(body, (0, 0), mask)

# Subtle film perforation columns on both sides.
perf = Image.new("RGBA", (S, S), (0, 0, 0, 0))
pd = ImageDraw.Draw(perf)
col_w = int(S * 0.058)
col_h = int(S * 0.105)
gap = int(S * 0.055)
for side_x in (margin + int(S * 0.075), S - margin - int(S * 0.075) - col_w):
    y = margin + int(S * 0.09)
    while y + col_h < S - margin - int(S * 0.07):
        pd.rounded_rectangle([side_x, y, side_x + col_w, y + col_h], radius=int(col_w * 0.32), fill=(255, 255, 255, 26))
        y += col_h + gap
img.alpha_composite(perf)

# Warm amber play badge in the center.
cx, cy = S // 2, S // 2
bw, bh = int(S * 0.48), int(S * 0.48)
badge = Image.new("RGBA", (S, S), (0, 0, 0, 0))
bdraw = ImageDraw.Draw(badge)
for y in range(cy - bh // 2, cy + bh // 2):
    t = (y - (cy - bh // 2)) / bh
    r = int(255 - 22 * t)
    g = int(182 - 56 * t)
    b = int(72 - 36 * t)
    bdraw.line([(cx - bw // 2, y), (cx + bw // 2, y)], fill=(r, g, b, 255))
bmask = Image.new("L", (S, S), 0)
ImageDraw.Draw(bmask).rounded_rectangle([cx - bw // 2, cy - bh // 2, cx + bw // 2, cy + bh // 2], radius=int(S * 0.125), fill=255)
shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
shadow.paste(Image.new("RGBA", (S, S), (0, 0, 0, 115)), (0, int(S * 0.025)), bmask)
shadow = shadow.filter(ImageFilter.GaussianBlur(int(S * 0.028)))
img.alpha_composite(shadow)
img.paste(badge, (0, 0), bmask)

# Play triangle.
tri = [(cx - int(S * 0.065), cy - int(S * 0.13)), (cx + int(S * 0.13), cy), (cx - int(S * 0.065), cy + int(S * 0.13))]
tgl = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(tgl).polygon(tri, fill=(19, 22, 31, 242))
img.alpha_composite(tgl)

for size in (16, 32, 64, 128, 256, 512, 1024):
    img.resize((size, size), Image.LANCZOS).save(OUT / f"icon_{size}.png")
print("Generated icons in", OUT)
