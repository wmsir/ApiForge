#!/usr/bin/env python3
"""
Generates the ApiForge (棱镜接口) master artwork (512x512 Cobalt-Indigo prism/bolt squircle)
and builds all platform icons:
- assets/icon-master.png (512x512)
- Windows multi-size src-tauri/icons/icon.ico (16/24/32/48/64/128/256)
- macOS Apple HIG squircle src-tauri/icons/icon.icns (128/256/512)
- Tauri PNG icons (32x32.png, 128x128.png, 128x128@2x.png, icon.png)
- Web / in-app icons (public/app-icon.png, public/favicon.svg)
"""

from __future__ import annotations

import io
import math
import os
import struct

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MASTER_PATH = os.path.join(ROOT, "assets", "icon-master.png")
TAURI_ICONS = os.path.join(ROOT, "src-tauri", "icons")
PUBLIC_DIR = os.path.join(ROOT, "public")


def make_squircle_mask(size: int, margin_ratio: float, power: float = 4.6) -> Image.Image:
    """Super-sampled smooth superellipse (Apple-style squircle) alpha mask."""
    ss = 2
    s = size * ss
    mask = Image.new("L", (s, s), 0)
    px = mask.load()
    half = (s / 2.0) * (1.0 - 2.0 * margin_ratio)
    cx = (s - 1) / 2.0
    cy = (s - 1) / 2.0
    inv_half = 1.0 / max(half, 1.0)
    aa = 1.4 * inv_half

    for y in range(s):
        dy = abs(y - cy) * inv_half
        yp = dy ** power
        for x in range(s):
            dx = abs(x - cx) * inv_half
            dist = (dx ** power + yp) ** (1.0 / power)
            if dist <= 1.0 - aa:
                px[x, y] = 255
            elif dist < 1.0 + aa:
                t = (1.0 + aa - dist) / (2.0 * aa)
                t = t * t * (3.0 - 2.0 * t)
                px[x, y] = int(round(255 * t))
    return mask.resize((size, size), Image.Resampling.LANCZOS)


def draw_master_artwork(size: int = 512) -> Image.Image:
    """Renders 2x supersampled Cobalt-Indigo optical prism + precision bolt artwork."""
    s = size * 2
    img = Image.new("RGBA", (s, s), (0, 0, 0, 255))
    px = img.load()

    # Smooth diagonal Cobalt-Indigo gradient with subtle optical top-left glow
    for y in range(s):
        ny = y / (s - 1)
        for x in range(s):
            nx = x / (s - 1)
            diag = 0.55 * nx + 0.45 * ny
            glow = math.exp(-(((nx - 0.28) ** 2 + (ny - 0.22) ** 2) / 0.28))
            r = int(min(255, round(30 + 69 * (1.0 - diag) + 34 * glow)))
            g = int(min(255, round(27 + 58 * (1.0 - diag) + 38 * glow)))
            b = int(min(255, round(95 + 138 * (1.0 - 0.45 * diag) + 30 * glow)))
            px[x, y] = (r, g, b, 255)

    # Subtle precision grid overlay inside tile
    grid = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grid)
    step = s // 12
    for i in range(1, 12):
        pos = i * step
        gd.line([(pos, 0), (pos, s)], fill=(255, 255, 255, 14), width=2)
        gd.line([(0, pos), (s, pos)], fill=(255, 255, 255, 14), width=2)
    img.alpha_composite(grid)

    # Optical refracted rays (left input beam -> right spectrum beams)
    rays = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rays)
    rd.line([(int(s * 0.08), int(s * 0.57)), (int(s * 0.41), int(s * 0.49))], fill=(224, 231, 255, 235), width=22)
    rd.line([(int(s * 0.60), int(s * 0.46)), (int(s * 0.93), int(s * 0.35))], fill=(56, 189, 248, 240), width=18)
    rd.line([(int(s * 0.61), int(s * 0.51)), (int(s * 0.93), int(s * 0.52))], fill=(129, 140, 248, 235), width=16)
    rd.line([(int(s * 0.60), int(s * 0.56)), (int(s * 0.93), int(s * 0.68))], fill=(52, 211, 153, 235), width=18)
    rays_glow = rays.filter(ImageFilter.GaussianBlur(radius=14))
    img.alpha_composite(rays_glow)
    img.alpha_composite(rays)

    # Central crystal prism (equilateral-inspired faceted triangle)
    top = (int(s * 0.50), int(s * 0.16))
    left = (int(s * 0.21), int(s * 0.77))
    right = (int(s * 0.79), int(s * 0.77))
    center = (int(s * 0.50), int(s * 0.54))

    # Drop shadow beneath prism
    shadow_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow_layer)
    sd.polygon([top, right, left], fill=(15, 23, 42, 140))
    shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(radius=22))
    img.alpha_composite(shadow_layer, (0, 18))

    prism = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    pd = ImageDraw.Draw(prism)
    pd.polygon([top, center, left], fill=(238, 242, 255, 238))
    pd.polygon([top, right, center], fill=(199, 210, 254, 224))
    pd.polygon([left, center, right], fill=(165, 180, 252, 216))
    pd.line([top, right, left, top], fill=(255, 255, 255, 250), width=12, joint="curve")
    pd.line([top, center], fill=(255, 255, 255, 180), width=6)
    pd.line([left, center], fill=(99, 102, 241, 120), width=5)
    pd.line([right, center], fill=(67, 56, 202, 130), width=5)
    img.alpha_composite(prism)

    # High-contrast precision lightning bolt carved inside the prism
    bolt = [
        (int(s * 0.53), int(s * 0.30)),
        (int(s * 0.39), int(s * 0.53)),
        (int(s * 0.50), int(s * 0.53)),
        (int(s * 0.45), int(s * 0.72)),
        (int(s * 0.62), int(s * 0.47)),
        (int(s * 0.51), int(s * 0.47)),
    ]
    bolt_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    bd = ImageDraw.Draw(bolt_layer)
    bd.polygon(bolt, fill=(67, 56, 202, 255))
    bd.line(bolt + [bolt[0]], fill=(49, 46, 129, 255), width=6, joint="curve")
    img.alpha_composite(bolt_layer)

    return img.resize((size, size), Image.Resampling.LANCZOS)


def render_tile(master: Image.Image, size: int, margin_ratio: float, add_shadow: bool) -> Image.Image:
    """Crops/scales master artwork cleanly into a masked squircle tile."""
    inner = max(1, int(round(size * (1.0 - 2.0 * margin_ratio))))
    scaled = master.resize((inner, inner), Image.Resampling.LANCZOS).convert("RGBA")

    tile = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    offset = (size - inner) // 2
    tile.paste(scaled, (offset, offset))

    mask = make_squircle_mask(size, margin_ratio)
    masked = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    masked.paste(tile, (0, 0), mask)

    if size >= 32:
        inset = margin_ratio + max(1.0 / size, 0.008)
        inner_mask = make_squircle_mask(size, inset)
        rim_alpha = Image.new("L", (size, size), 0)
        m_px = mask.load()
        i_px = inner_mask.load()
        r_px = rim_alpha.load()
        for y in range(size):
            for x in range(size):
                diff = m_px[x, y] - i_px[x, y]
                if diff > 0:
                    r_px[x, y] = int(diff * 0.24)
        rim = Image.new("RGBA", (size, size), (255, 255, 255, 255))
        rim.putalpha(rim_alpha)
        masked.alpha_composite(rim, (0, 0))

    if add_shadow and size >= 64:
        shadow_alpha = mask.filter(ImageFilter.GaussianBlur(radius=max(2, size * 0.025)))
        shadow_alpha = shadow_alpha.point(lambda a: int(a * 0.34))
        shadow = Image.new("RGBA", (size, size), (15, 23, 42, 255))
        shadow.putalpha(shadow_alpha)
        canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        canvas.alpha_composite(shadow, (0, max(1, int(round(size * 0.018)))))
        canvas.alpha_composite(masked, (0, 0))
        return canvas

    return masked


def png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def build_ico(entries: list[tuple[int, bytes]]) -> bytes:
    header = struct.pack("<HHH", 0, 1, len(entries))
    dir_entries = []
    offset = 6 + 16 * len(entries)
    for size, data in entries:
        dim = 0 if size >= 256 else size
        dir_entries.append(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    return header + b"".join(dir_entries) + b"".join(d for _, d in entries)


def build_icns(entries: list[tuple[bytes, bytes]]) -> bytes:
    chunks = [tag + struct.pack(">I", 8 + len(data)) + data for tag, data in entries]
    total = 8 + sum(len(c) for c in chunks)
    return b"icns" + struct.pack(">I", total) + b"".join(chunks)


FAVICON_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <defs>
    <linearGradient id="bg" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#6366F1"/>
      <stop offset="55%" stop-color="#4F46E5"/>
      <stop offset="100%" stop-color="#312E81"/>
    </linearGradient>
    <linearGradient id="prism" x1="16" y1="12" x2="48" y2="50" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="#C7D2FE"/>
    </linearGradient>
  </defs>
  <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#bg)"/>
  <path d="M6 37L26 31.5" stroke="#E0E7FF" stroke-width="2.5" stroke-linecap="round"/>
  <path d="M39 29.5L58 22.5" stroke="#38BDF8" stroke-width="2.2" stroke-linecap="round"/>
  <path d="M39.5 33L58 33.5" stroke="#A5B4FC" stroke-width="2" stroke-linecap="round"/>
  <path d="M39 36.5L58 43.5" stroke="#34D399" stroke-width="2.2" stroke-linecap="round"/>
  <path d="M32 11L50 49H14L32 11Z" fill="url(#prism)" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/>
  <path d="M34 20L25.5 34H32L29 45.5L39.5 30.5H33L34 20Z" fill="#4338CA"/>
</svg>
"""


def main() -> None:
    for d in (os.path.dirname(MASTER_PATH), TAURI_ICONS, PUBLIC_DIR):
        os.makedirs(d, exist_ok=True)

    master = draw_master_artwork(512)
    master.save(MASTER_PATH, format="PNG", optimize=True)

    win_sizes = [16, 24, 32, 48, 64, 128, 256]
    ico_entries = [(sz, png_bytes(render_tile(master, sz, margin_ratio=0.03, add_shadow=False))) for sz in win_sizes]
    with open(os.path.join(TAURI_ICONS, "icon.ico"), "wb") as f:
        f.write(build_ico(ico_entries))

    render_tile(master, 32, margin_ratio=0.04, add_shadow=False).save(
        os.path.join(TAURI_ICONS, "32x32.png"), optimize=True
    )
    render_tile(master, 128, margin_ratio=0.06, add_shadow=True).save(
        os.path.join(TAURI_ICONS, "128x128.png"), optimize=True
    )
    render_tile(master, 256, margin_ratio=0.06, add_shadow=True).save(
        os.path.join(TAURI_ICONS, "128x128@2x.png"), optimize=True
    )
    render_tile(master, 512, margin_ratio=0.06, add_shadow=True).save(
        os.path.join(TAURI_ICONS, "icon.png"), optimize=True
    )

    mac128 = png_bytes(render_tile(master, 128, margin_ratio=0.095, add_shadow=True))
    mac256 = png_bytes(render_tile(master, 256, margin_ratio=0.095, add_shadow=True))
    mac512 = png_bytes(render_tile(master, 512, margin_ratio=0.095, add_shadow=True))
    with open(os.path.join(TAURI_ICONS, "icon.icns"), "wb") as f:
        f.write(build_icns([(b"ic07", mac128), (b"ic08", mac256), (b"ic09", mac512)]))

    render_tile(master, 128, margin_ratio=0.03, add_shadow=False).save(
        os.path.join(PUBLIC_DIR, "app-icon.png"), optimize=True
    )
    with open(os.path.join(PUBLIC_DIR, "favicon.svg"), "w", encoding="utf-8", newline="\n") as f:
        f.write(FAVICON_SVG)

    print("Generated all ApiForge Cobalt-Indigo prism icons (Master PNG, Windows ICO, macOS ICNS, Tauri PNGs, Web).")


if __name__ == "__main__":
    main()
