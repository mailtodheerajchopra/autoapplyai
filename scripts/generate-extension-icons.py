"""Generate the extension's PNG icons (indigo rounded square + white A).

Run with `npm run extension:icons` (requires Pillow). Output is committed so
loading the unpacked extension needs no Python.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent.parent / "extension" / "icons"
OUT.mkdir(parents=True, exist_ok=True)

INDIGO = (79, 70, 229)
VIOLET = (124, 58, 237)
WHITE = (248, 250, 252)
GREEN = (52, 211, 153)

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\seguisb.ttf",
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]


def load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def render(size: int) -> Image.Image:
    scale = 4  # draw large, downscale for smooth edges
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))

    # Vertical gradient background inside a rounded square.
    gradient = Image.new("RGBA", (s, s))
    gd = ImageDraw.Draw(gradient)
    for y in range(s):
        t = y / max(1, s - 1)
        color = tuple(int(INDIGO[i] + (VIOLET[i] - INDIGO[i]) * t) for i in range(3)) + (255,)
        gd.line([(0, y), (s, y)], fill=color)

    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=255)
    img.paste(gradient, (0, 0), mask)

    draw = ImageDraw.Draw(img)
    font = load_font(int(s * 0.62))
    text = "A"
    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.text(((s - tw) / 2 - bbox[0], (s - th) / 2 - bbox[1] - s * 0.02), text, font=font, fill=WHITE)

    # Small green check dot = "verified / prepared".
    dot_r = int(s * 0.12)
    cx, cy = int(s * 0.79), int(s * 0.79)
    draw.ellipse([cx - dot_r, cy - dot_r, cx + dot_r, cy + dot_r], fill=GREEN)

    return img.resize((size, size), Image.LANCZOS)


for px in (16, 32, 48, 128):
    render(px).save(OUT / f"icon{px}.png")
    print("wrote", OUT / f"icon{px}.png")
