#!/usr/bin/env python3
"""Generate original abstract poster PNGs for the local mock server (Pillow)."""
from __future__ import annotations

import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "MockServer" / "fixtures" / "posters"
OUT.mkdir(parents=True, exist_ok=True)

W, H = 480, 720
POSTERS = {
    "poster_101.png": ((18, 28, 72), (36, 96, 160), (250, 190, 96)),
    "poster_102.png": ((12, 46, 48), (28, 104, 90), (148, 226, 186)),
    "poster_103.png": ((46, 24, 54), (116, 42, 92), (255, 158, 112)),
    "poster_104.png": ((32, 54, 96), (82, 138, 190), (255, 222, 142)),
    "poster_105.png": ((10, 52, 78), (30, 120, 148), (205, 238, 232)),
    "poster_106.png": ((42, 42, 58), (92, 82, 108), (236, 208, 148)),
    "poster_107.png": ((16, 20, 38), (52, 46, 92), (168, 146, 255)),
    "poster_108.png": ((20, 58, 42), (58, 124, 82), (232, 236, 150)),
    "poster_109.png": ((58, 34, 28), (146, 80, 54), (255, 206, 150)),
    "poster_201.png": ((28, 40, 62), (54, 104, 134), (244, 196, 112)),
}


def blend(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


for name, (c1, c2, accent) in POSTERS.items():
    img = Image.new("RGB", (W, H), c1)
    px = img.load()
    for y in range(H):
        t = y / (H - 1)
        col = blend(c1, c2, t ** 0.85)
        for x in range(W):
            # subtle diagonal light sweep
            sweep = 0.06 * math.sin((x / W + t) * math.pi * 2)
            px[x, y] = tuple(max(0, min(255, int(col[i] + 255 * sweep))) for i in range(3))

    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    # Layered hills / horizon geometry, deterministic per poster.
    seed = sum(ord(ch) for ch in name)
    for i in range(3):
        base_y = int(H * (0.52 + i * 0.12))
        amp = 34 + (seed % 37) + i * 8
        freq = 1.4 + i * 0.5 + (seed % 5) * 0.1
        points = [(0, H)]
        for x in range(0, W + 12, 12):
            y = base_y + int(math.sin(x / W * math.pi * freq + seed * 0.13 + i) * amp)
            points.append((x, y))
        points.append((W, H))
        shade = blend(c2, accent, 0.12 + i * 0.10)
        d.polygon(points, fill=shade + (150 - i * 22,))

    # Sun / moon disc and thin orbit rings.
    cx = int(W * (0.30 + (seed % 5) * 0.09))
    cy = int(H * 0.30)
    r = int(W * 0.16)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=accent + (215,))
    for j in range(3):
        rr = r + 22 + j * 24
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=accent + (52 - j * 12,), width=3)

    # Film-frame corner marks + grain lines.
    pad = 26
    for (x0, y0, x1, y1) in ((pad, pad, pad + 46, pad + 4), (pad, pad, pad + 4, pad + 46),
                             (W - pad, pad, W - pad - 46, pad + 4), (W - pad, pad, W - pad - 4, pad + 46),
                             (pad, H - pad, pad + 46, H - pad - 4), (pad, H - pad, pad + 4, H - pad - 46),
                             (W - pad, H - pad, W - pad - 46, H - pad - 4), (W - pad, H - pad, W - pad - 4, H - pad - 46)):
        d.line([(x0, y0), (x1, y1)], fill=(255, 255, 255, 70), width=4)

    glow = layer.filter(ImageFilter.GaussianBlur(0.6))
    img = Image.alpha_composite(img.convert("RGBA"), glow).convert("RGB")
    img.save(OUT / name, optimize=True)

print(f"Generated {len(POSTERS)} posters in {OUT}")
