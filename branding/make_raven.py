"""Make the Raven theme's logo (#1338) from its logo-contest entry.

    uv run --with pillow --with numpy --with scipy python branding/make_raven.py [sources/raven.png]

The entry is a black raven on a cream crescent moon, inside a cream Gothic arch
with four-pointed stars and a red blood drop at its top, on dusky purple. Given
the entry, this cuts it out first: the purple ground made transparent, the rest
kept, written to branding/raven.png (1024px, like branding/logo.png). Then it
writes the theme's logo files to frontend/public, at the sizes the skull's have
(make_graphics.py), named in frontend/src/logos.ts:

    raven-logo.webp         the loading screen, 512px square
    raven-logo-still.webp   the sign-in page's logo, 384px square, and the glints
    raven-logo-glints.webp  round its stars and drop, which brighten and fade
    raven-mark-rest.png     the header's mark, 96 x 124, in the skull's frame: the
    raven-mark-lit.png      raven on its moon at rest, and the stars that come out
                            round it when it is pointed at

The raven is black, so on Raven's deep purple night it gets a soft rim of the
entry's own dusky purple, as if the sky still showed round it; the cream reads
on the night as it is.
"""

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage as ndi

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "frontend" / "public"
MASTER = ROOT / "branding" / "raven.png"

# The entry's flat colours.
PURPLE = (128, 113, 138)  # the ground
CREAM = (250, 239, 221)
BLACK = (9, 9, 8)
RED = (138, 29, 39)


def cut_out(entry: Image.Image) -> Image.Image:
    """The entry with its purple ground made transparent. Each pixel is taken as
    one of its three inks over the purple (the edges are a mix of the two) and
    given that ink, with the share of it as its alpha. A pixel no single ink over
    purple explains is a mix of two inks, as where a cream feather meets the black
    wing, and stays as it is."""
    a = np.asarray(entry.convert("RGB")).astype(float)
    ground = np.array(PURPLE, float)
    inks = np.array([CREAM, BLACK, RED], float)
    off = a - ground
    best = np.full(a.shape[:2], np.inf)
    alpha = np.zeros(a.shape[:2])
    ink = np.zeros(a.shape[:2], int)
    for i, colour in enumerate(inks):
        way = colour - ground
        share = np.clip(off @ way / (way @ way), 0, 1)
        miss = np.linalg.norm(off - share[..., None] * way, axis=-1)
        closer = miss < best
        best[closer], alpha[closer], ink[closer] = miss[closer], share[closer], i
    alpha[best > 10] = 1
    alpha[alpha < 0.05] = 0  # the ground's own speckle
    rgb = np.where((alpha > 0.999)[..., None], a, inks[ink])
    out = np.dstack([rgb, alpha * 255]).round().clip(0, 255).astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def squared(im: Image.Image, margin: float = 0.02) -> Image.Image:
    """Trimmed to what shows, centred on a transparent square."""
    im = im.crop(im.getchannel("A").getbbox())
    side = int(max(im.size) * (1 + margin))
    square = Image.new("RGBA", (side, side))
    square.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
    return square


def parts(logo: Image.Image) -> tuple[Image.Image, Image.Image, np.ndarray]:
    """The logo in two, each the logo's size: the raven on its moon, and the arch
    with its stars and drop. And where the stars are: the middle of each of the
    three big ones (the bottom one is smaller), left, right and top."""
    rgba = np.asarray(logo)
    solid = rgba[..., 3] > 127
    pieces, _ = ndi.label(solid)
    black = solid & (rgba[..., :3].astype(int).sum(-1) < 60)
    raven = np.bincount(pieces[black]).argmax()
    # Each soft edge pixel goes with the piece it is nearest.
    _, (ys, xs) = ndi.distance_transform_edt(pieces == 0, return_indices=True)
    is_bird = pieces[ys, xs] == raven
    bird, frame = rgba.copy(), rgba.copy()
    bird[~is_bird] = 0
    frame[is_bird] = 0
    # The stars are where the frame is thicker than its lines.
    r = round(logo.width * 24 / 2048)
    y, x = np.ogrid[-r : r + 1, -r : r + 1]
    cores = ndi.binary_opening(frame[..., 3] > 127, structure=x * x + y * y <= r * r)
    found, n = ndi.label(cores)
    sizes = ndi.sum(cores, found, range(1, n + 1))
    big = [int(i) + 1 for i in np.argsort(-sizes)[:3]]
    centres = np.array(ndi.center_of_mass(cores, found, big))[:, ::-1]
    return Image.fromarray(bird, "RGBA"), Image.fromarray(frame, "RGBA"), centres


def stars_of(frame: Image.Image, centres: np.ndarray) -> Image.Image:
    """The stars alone (with the drop in the top one), without the arch: what of
    the frame lies in a four-pointed star's outline (an astroid) round each."""
    rgba = np.asarray(frame).copy()
    h, w = rgba.shape[:2]
    y, x = np.mgrid[0:h, 0:w]
    reach = w * 200 / 2048
    inside = np.zeros((h, w), bool)
    for cx, cy in centres:
        inside |= np.abs(x - cx) ** (2 / 3) + np.abs(y - cy) ** (2 / 3) <= reach ** (2 / 3)
    rgba[~inside] = 0
    return Image.fromarray(rgba, "RGBA")


def rimmed(im: Image.Image, width: float, strength: float = 0.8) -> Image.Image:
    """`im` with a soft rim of the entry's purple round it, `width` pixels."""
    grown = im.getchannel("A").filter(ImageFilter.MaxFilter(2 * round(width) + 1))
    grown = grown.filter(ImageFilter.GaussianBlur(width / 2))
    out = Image.new("RGBA", im.size, (*PURPLE, 0))
    out.putalpha(grown.point(lambda v: round(v * strength)))
    out.alpha_composite(im)
    return out


def glints(stars: Image.Image, width: float) -> Image.Image:
    """A soft glow round the stars, cream, and round the drop, red: the glints."""
    rgba = np.asarray(stars)
    red = (rgba[..., 0].astype(int) - rgba[..., 1] > 60) & (rgba[..., 3] > 127)
    out = Image.new("RGBA", stars.size)
    for colour, mask in ((CREAM, rgba[..., 3]), (RED, red * 255)):
        glow = Image.fromarray(mask.astype(np.uint8)).filter(
            ImageFilter.MaxFilter(2 * round(width / 3) + 1)
        )
        glow = glow.filter(ImageFilter.GaussianBlur(width))
        layer = Image.new("RGBA", stars.size, (*colour, 0))
        layer.putalpha(glow.point(lambda v: min(255, round(v * 1.6))))
        out.alpha_composite(layer)
    return out


def logo_layers(logo: Image.Image, side: int) -> tuple[Image.Image, Image.Image]:
    """The whole logo at `side`, the raven rimmed, and its glints in the same frame."""
    bird, frame, centres = parts(logo)

    def small(im: Image.Image) -> Image.Image:
        return im.resize((side, side), Image.LANCZOS)

    still = small(frame)
    still.alpha_composite(rimmed(small(bird), side / 140))
    return still, glints(small(stars_of(frame, centres)), side / 60)


# The skull's frame for the header's mark (index.css, make_graphics.py): 96 x 124,
# in skull heights 1.559 wide, the skull 0.395 in from the left and 0.840 down.
MARK = (96, 124)
UNIT = MARK[0] / 1.559
MIDDLE = ((0.395 + 0.845 / 2) * UNIT, (0.840 + 0.5) * UNIT)


def mark_layers(logo: Image.Image) -> tuple[Image.Image, Image.Image]:
    """The header's mark: the raven on its moon, a skull's height tall, where the
    skull is; and the three big stars round it, drawn in a little to stay in the
    frame (the arch is too fine at this size), with their glints."""
    bird, frame, centres = parts(logo)
    box = bird.getchannel("A").getbbox()
    assert box
    scale = UNIT / (box[3] - box[1])
    middle = np.array([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])
    # Three times the size the mark shows at, for sharp screens; drawn at four
    # times that, then shrunk, so the stars' points stay crisp.
    big = 4
    side = round(logo.width * scale * big)
    origin = np.array(MIDDLE) * big - middle * scale * big
    rest = Image.new("RGBA", (MARK[0] * big, MARK[1] * big))
    rest.alpha_composite(
        bird.resize((side, side), Image.LANCZOS), tuple(np.round(origin).astype(int))
    )
    rest = rimmed(rest.resize(MARK, Image.LANCZOS), 2)
    # Each star drawn in towards the raven, and a third bigger, to be seen.
    drawn_in = Image.new("RGBA", (MARK[0] * big, MARK[1] * big))
    for c in centres:
        one = stars_of(frame, c[None, :])
        one = one.crop(one.getchannel("A").getbbox())
        zoom = scale * big * 4 / 3
        star = one.resize((round(one.width * zoom), round(one.height * zoom)), Image.LANCZOS)
        to = np.array(MIDDLE) * big + (c - middle) * scale * big * 0.9
        drawn_in.alpha_composite(star, tuple(np.round(to - np.array(star.size) / 2).astype(int)))
    lit = drawn_in.resize(MARK, Image.LANCZOS)
    glow = glints(lit, 2)
    glow.alpha_composite(lit)
    return rest, glow


def main(entry: Path | None) -> None:
    if entry:
        squared(cut_out(Image.open(entry))).resize((1024, 1024), Image.LANCZOS).save(
            MASTER, optimize=True
        )
    logo = Image.open(MASTER).convert("RGBA")

    whole, _ = logo_layers(logo, 512)
    whole.save(PUBLIC / "raven-logo.webp", quality=88, method=6)
    still, glow = logo_layers(logo, 384)
    still.save(PUBLIC / "raven-logo-still.webp", quality=88, method=6)
    glow.save(PUBLIC / "raven-logo-glints.webp", quality=80, method=6)
    rest, lit = mark_layers(logo)
    rest.save(PUBLIC / "raven-mark-rest.png", optimize=True)
    lit.save(PUBLIC / "raven-mark-lit.png", optimize=True)


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else None)
