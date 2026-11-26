# -*- coding: utf-8 -*-
"""Иконки «Ритм»: оливковый фон, золотое кольцо и кремовая галочка."""
import os
import sys
from PIL import Image, ImageDraw

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "icons")
SIZE = 1024
SS = 3
S = SIZE * SS


def px(value):
    return int(round(value * SS))


def draw_base(maskable=False):
    scale = 0.82 if maskable else 1.0
    image = Image.new("RGB", (S, S), (10, 11, 14))
    draw = ImageDraw.Draw(image)
    center = S // 2
    radius = px(302 * scale)
    width = px(20 * scale)
    draw.ellipse(
        [center - radius, center - radius, center + radius, center + radius],
        outline=(154, 161, 173),
        width=width,
    )
    points = [
        (center - px(150 * scale), center - px(2 * scale)),
        (center - px(45 * scale), center + px(103 * scale)),
        (center + px(168 * scale), center - px(122 * scale)),
    ]
    draw.line(points, fill=(232, 235, 240), width=px(34 * scale), joint="curve")
    for x, y in points:
        r = px(17 * scale)
        draw.ellipse([x - r, y - r, x + r, y + r], fill=(232, 235, 240))
    return image


def main():
    os.makedirs(OUT, exist_ok=True)
    base = draw_base(False)
    maskable = draw_base(True)
    for size in (180, 192, 512):
        path = os.path.join(OUT, "icon-%d.png" % size)
        base.resize((size, size), Image.LANCZOS).save(path, "PNG", optimize=True)
        print("icon", path, os.path.getsize(path))
    path = os.path.join(OUT, "icon-512-maskable.png")
    maskable.resize((512, 512), Image.LANCZOS).save(path, "PNG", optimize=True)
    print("icon", path, os.path.getsize(path))


if __name__ == "__main__":
    main()
