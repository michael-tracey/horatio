"""Make Horatio's graphics from its logo, branding/logo.png.

    python3 branding/make_graphics.py path/to/Cinzel-Bold.ttf

The logo is a bone-coloured skull in blood-red flames, 1024px on a transparent
background, with no lettering. This writes everything in frontend/public that
shows it: the logo for the loading screen and sign-in page, the header's mark,
favicons and app icons, and the link preview image, which has Horatio's name
beside the logo in Cinzel (the font's file, as Google Fonts has it, is the
argument). Needs Pillow and NumPy. branding/logo-shield.png is the old logo,
kept for reference.
"""

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "frontend" / "public"
NIGHT = (20, 16, 22)  # --color-night
PARCHMENT = (237, 228, 211)  # --color-parchment
MIST = (155, 143, 163)  # --color-mist


def skull_of(im: Image.Image) -> np.ndarray:
    """Where the skull is: the bone-coloured pixels, not the red flames."""
    rgba = np.asarray(im).astype(np.int16)
    r, g, a = rgba[..., 0], rgba[..., 1], rgba[..., 3]
    return (a > 127) & (r - g < 40) & (g > 120)


def skull_area(im: Image.Image) -> tuple[np.ndarray, np.ndarray]:
    """The skull filled in (its eyes, nose and mouth too: the transparent pixels
    the bone encloses, which a flood from the edge doesn't reach), and a rounded
    band about 1% of the logo's side round it, for its outline."""
    skull = skull_of(im)
    h, w = skull.shape
    padded = Image.new("L", (w + 2, h + 2), 0)
    padded.paste(Image.fromarray((skull * 255).astype(np.uint8)), (1, 1))
    ImageDraw.floodfill(padded, (0, 0), 128)
    filled = np.asarray(padded)[1:-1, 1:-1] != 128
    blur = Image.fromarray((filled * 255).astype(np.uint8)).filter(
        ImageFilter.GaussianBlur(w / 160)
    )
    return filled, np.asarray(blur) > 10


def readable(im: Image.Image) -> Image.Image:
    """The logo with the skull's eyes, nose and mouth filled with night, and a
    night outline round it, so the pale skull reads on a light background too
    (a feed reader's page). On the dark themes the night is the page's own."""
    filled, around = skull_area(im)
    rgba = np.asarray(im).copy()
    empty = rgba[..., 3] < 128
    night = (around | filled) & empty
    rgba[night] = (*NIGHT, 255)
    return Image.fromarray(rgba, "RGBA")


def layers(im: Image.Image) -> tuple[Image.Image, Image.Image]:
    """The readable logo in two: the skull alone (with its night eyes and
    outline) and the flames alone, each the logo's size, so one lies on the
    other. The header's mark and the sign-in page's logo move the flames (#1232)."""
    filled, around = skull_area(im)
    rgba = np.asarray(im)
    red = rgba[..., 0].astype(np.int16) - rgba[..., 1] > 60
    skull, flames = rgba.copy(), rgba.copy()
    skull[~(filled | around) | red] = 0
    flames[(filled | around) & ~red] = 0
    return Image.fromarray(skull, "RGBA"), Image.fromarray(flames, "RGBA")


def squared(
    im: Image.Image, margin: float = 0.04, box: tuple[int, int, int, int] | None = None
) -> Image.Image:
    """Trimmed to what shows (or to `box`), centred on a transparent square."""
    im = im.crop(box or im.getchannel("A").getbbox())
    side = int(max(im.size) * (1 + margin))
    square = Image.new("RGBA", (side, side))
    square.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
    return square


def close_up(im: Image.Image) -> Image.Image:
    """A square round the skull, with the flames only at its edges: at 16px the
    whole logo is a smudge, but the skull still reads."""
    ys, xs = np.nonzero(skull_of(im))
    cx, cy = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
    half = (ys.max() - ys.min()) * 0.6
    return im.crop((round(cx - half), round(cy - half), round(cx + half), round(cy + half)))


def tile(art: Image.Image, size: int, scale: float, radius: float) -> Image.Image:
    """`art` on a night square: `scale` of the side, corners rounded by `radius`
    of it (0 for a square the platform rounds itself)."""
    out = Image.new("RGBA", (size, size), (*NIGHT, 255))
    inner = round(size * scale)
    out.alpha_composite(
        art.resize((inner, inner), Image.LANCZOS), ((size - inner) // 2, (size - inner) // 2)
    )
    if radius:
        mask = Image.new("L", (size * 4, size * 4))
        ImageDraw.Draw(mask).rounded_rectangle(
            (0, 0, size * 4 - 1, size * 4 - 1), radius=int(size * 4 * radius), fill=255
        )
        out.putalpha(mask.resize((size, size), Image.LANCZOS))
    return out


def in_circle(logo: Image.Image, diameter: float) -> float:
    """The largest scale at which all of `logo` (a square) fits in a circle of
    `diameter` of the side, centred: Android's safe zone for maskable icons."""
    a = np.asarray(logo.getchannel("A")) > 25
    side = a.shape[0]
    ys, xs = np.nonzero(a)
    reach = np.hypot(xs + 0.5 - side / 2, ys + 0.5 - side / 2).max() / side
    return diameter / 2 / reach


def preview(logo: Image.Image, font: Path) -> Image.Image:
    """Link previews (Discord, Slack, iMessage), 1200 x 630: the logo on night,
    with the name beside it, as the logo has none."""
    out = Image.new("RGBA", (1200, 630), (*NIGHT, 255))
    out.alpha_composite(logo.resize((560, 560), Image.LANCZOS), (60, 35))
    draw = ImageDraw.Draw(out)
    name = ImageFont.truetype(str(font), 104)
    tagline = ImageFont.truetype(str(font), 32)
    draw.text((860, 300), "Horatio", font=name, fill=PARCHMENT, anchor="ms")
    draw.text((860, 356), "MET legacy LARP tools", font=tagline, fill=MIST, anchor="ms")
    return out


def main(font: Path) -> None:
    PUBLIC.mkdir(exist_ok=True)
    source = readable(Image.open(ROOT / "branding" / "logo.png").convert("RGBA"))
    logo = squared(source)

    # The loading screen and sign-in page show it at up to 224px; the feed's logo.
    small = logo.resize((512, 512), Image.LANCZOS)
    small.save(PUBLIC / "logo.webp", quality=88, method=6)
    small.save(PUBLIC / "logo.png", optimize=True)

    # A notification's badge.
    logo.resize((64, 64), Image.LANCZOS).save(PUBLIC / "mark-64.png", optimize=True)
    # The header's mark (#1232): the skull alone at rest, about 20px tall, and the
    # flames that catch round it when pointed at, in the same frame. Three times
    # the size, for sharp screens.
    box = source.getchannel("A").getbbox()
    for name, layer in zip(("skull", "flames"), layers(source)):
        part = layer.crop(box)
        part.resize((96, round(96 * part.height / part.width)), Image.LANCZOS).save(
            PUBLIC / f"mark-{name}.png", optimize=True
        )
        # The sign-in page's logo, up to 192px, its flames flickering round the still
        # skull: in logo.webp's frame, twice the size.
        squared(layer, box=box).resize((384, 384), Image.LANCZOS).save(
            PUBLIC / f"logo-{name}.webp", quality=88, method=6
        )

    # A browser's tab shows the favicon at 16px: the skull, close up, each size
    # made from the full-size logo, not shrunk from the next one up.
    skull = close_up(source)
    icons = [tile(skull, size, 1.0, 0.2) for size in (48, 32, 16)]
    icons[0].save(
        PUBLIC / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)], append_images=icons[1:]
    )
    tile(skull, 32, 1.0, 0.2).save(PUBLIC / "favicon-32.png", optimize=True)

    # App icons are big enough for the whole logo.
    tile(logo, 180, 0.92, 0).save(PUBLIC / "apple-touch-icon.png", optimize=True)
    tile(logo, 192, 0.92, 0.2).save(PUBLIC / "icon-192.png", optimize=True)
    tile(logo, 512, 0.92, 0.2).save(PUBLIC / "icon-512.png", optimize=True)
    # Android crops maskable icons to a circle or squircle: keep the logo
    # inside the middle 80%.
    tile(logo, 512, in_circle(logo, 0.8), 0).save(PUBLIC / "icon-maskable-512.png", optimize=True)

    preview(logo, font).convert("RGB").save(PUBLIC / "preview.jpg", quality=85, optimize=True)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
