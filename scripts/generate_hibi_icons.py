"""Generates the Hibi brand icons (squircle prism-sun emblem) into assets/hibi/."""
import math
import os

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(ROOT, "assets", "hibi")
os.makedirs(OUT, exist_ok=True)

SS = 1024  # master canvas


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def diagonal_gradient(size, c0, c1, c2):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x * 0.55 + y * 0.95) / (size * 1.5)
            px[x, y] = lerp(c0, c1, t * 2) if t < 0.5 else lerp(c1, c2, (t - 0.5) * 2)
    return img


def squircle_mask(size, inset, n=5.0):
    mask = Image.new("L", (size, size), 0)
    px = mask.load()
    half = size / 2 - inset
    cx = cy = size / 2
    for y in range(size):
        dy = abs(y - cy) / half
        if dy > 1:
            continue
        for x in range(size):
            dx = abs(x - cx) / half
            if dx > 1:
                continue
            if dx ** n + dy ** n <= 1:
                px[x, y] = 255
    return mask.filter(ImageFilter.GaussianBlur(1.2))


def build_master(with_dot=False):
    inset = int(SS * 0.06)
    bg = diagonal_gradient(SS, (91, 62, 255), (126, 87, 255), (34, 211, 238))
    mask = squircle_mask(SS, inset)

    layer = Image.new("RGBA", (SS, SS), (0, 0, 0, 0))
    layer.paste(bg, (0, 0), mask)

    # Specular top glow
    glow = Image.new("RGBA", (SS, SS), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([SS * 0.1, -SS * 0.35, SS * 0.9, SS * 0.45], fill=(255, 255, 255, 70))
    glow = glow.filter(ImageFilter.GaussianBlur(SS * 0.04))
    clipped = Image.new("RGBA", (SS, SS), (0, 0, 0, 0))
    clipped.paste(glow, (0, 0), mask)
    layer = Image.alpha_composite(layer, clipped)

    # Sun disc (Hibi = day) with horizon cut
    sun = Image.new("RGBA", (SS, SS), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sun)
    cx, cy, r = SS / 2, SS * 0.47, SS * 0.215
    sd.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 255, 255, 255))
    # horizon band (transparent cut through the disc)
    band_h = SS * 0.045
    cut = Image.new("L", (SS, SS), 255)
    cd = ImageDraw.Draw(cut)
    cd.rectangle([0, cy + r * 0.28, SS, cy + r * 0.28 + band_h], fill=0)
    sun.putalpha(ImageChops.multiply(sun.getchannel("A"), cut))

    # Horizon base bar
    bar = Image.new("RGBA", (SS, SS), (0, 0, 0, 0))
    bd = ImageDraw.Draw(bar)
    bar_y = cy + r * 0.28 + band_h + SS * 0.05
    bd.rounded_rectangle(
        [SS * 0.28, bar_y, SS * 0.72, bar_y + SS * 0.05], radius=SS * 0.025, fill=(255, 255, 255, 235)
    )
    bd.rounded_rectangle(
        [SS * 0.36, bar_y + SS * 0.09, SS * 0.64, bar_y + SS * 0.135], radius=SS * 0.022, fill=(255, 255, 255, 150)
    )

    # Soft shadow below emblem
    shadow = Image.new("RGBA", (SS, SS), (0, 0, 0, 0))
    shadow.paste((20, 10, 80, 110), (0, int(SS * 0.015)), Image.alpha_composite(sun, bar).getchannel("A"))
    shadow = shadow.filter(ImageFilter.GaussianBlur(SS * 0.018))
    layer = Image.alpha_composite(layer, shadow)
    layer = Image.alpha_composite(layer, sun)
    layer = Image.alpha_composite(layer, bar)

    # Inner hairline
    ring = Image.new("RGBA", (SS, SS), (0, 0, 0, 0))
    ImageDraw.Draw(ring).bitmap((0, 0), mask, fill=(255, 255, 255, 40))
    inner = mask.filter(ImageFilter.MinFilter(9))
    edge = ImageChops.subtract(mask, inner)
    ring = Image.new("RGBA", (SS, SS), (255, 255, 255, 0))
    ring.putalpha(edge.point(lambda v: int(v * 0.28)))
    layer = Image.alpha_composite(layer, ring)

    if with_dot:
        dot = Image.new("RGBA", (SS, SS), (0, 0, 0, 0))
        dd = ImageDraw.Draw(dot)
        dr = SS * 0.17
        dcx, dcy = SS * 0.76, SS * 0.76
        dd.ellipse([dcx - dr - 22, dcy - dr - 22, dcx + dr + 22, dcy + dr + 22], fill=(12, 10, 30, 255))
        dd.ellipse([dcx - dr, dcy - dr, dcx + dr, dcy + dr], fill=(52, 232, 153, 255))
        layer = Image.alpha_composite(layer, dot)
    return layer


def save_png(img, size, name):
    out = img.resize((size, size), Image.LANCZOS)
    out.save(os.path.join(OUT, name), format="PNG")


def main():
    master = build_master(False)
    for size in (512, 256, 128, 32):
        save_png(master, size, f"hibi_icon_{size}.png")
    master.resize((256, 256), Image.LANCZOS).save(
        os.path.join(OUT, "hibi_icon.ico"),
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    save_png(master, 32, "tray_default.png")
    save_png(build_master(True), 32, "tray_mouse_active.png")
    print("Generated Hibi icons in", OUT)


if __name__ == "__main__":
    main()
