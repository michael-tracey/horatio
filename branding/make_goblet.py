"""Make the Goblet theme's logo (#1339) from its logo-contest entry.

    uv run --with pillow --with numpy --with scipy python branding/make_goblet.py [entry]

with the entry, sources/goblet.png, to clean it again.

The entry is a pencil sketch on white paper: a goblet etched with a skull, the
skull's jaw and fangs drawn in red below a red line, the goblet's blood; two
candles of different heights beside it, their flames drawn in orange. Given the
entry, this cleans it first: the ground made transparent and the specks round it
gone, the pencil made the theme's dark sepia ink, the red a blood red, the
orange a flame's, and the paper inside the drawing a cream, written to
branding/goblet.png (1024px, like branding/logo.png). Then it writes the theme's
logo files to frontend/public, at the sizes the skull's have (make_graphics.py),
named in frontend/src/logos.ts:

    goblet-logo.webp          the loading screen, 512px square
    goblet-logo-still.webp    the sign-in page's logo, 384px square, and its two
    goblet-logo-flames.webp   flames with their glow, which flicker
    goblet-mark-rest.png      the header's mark, 96 x 124, in the skull's frame:
    goblet-mark-lit.png       the goblet alone at rest, and the two candles, lit,
                              that stand beside it when it is pointed at

The theme shows its logo on its desk, a deep sepia, so in the theme's files the
paper inside the drawing stays a cream, as the goblet and the candles' wax,
and the goblet is washed in blood up to its red line, as the sketch means it,
its teeth showing through. The flames, drawn as outlines, are filled and given
a glow. The header's mark is drawn from the shapes alone, to read at a letter's
size: a cream goblet with its blood, on the dark header.
"""

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage as ndi
from scipy.spatial import ConvexHull

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "frontend" / "public"
MASTER = ROOT / "branding" / "goblet.png"

# The theme's ink (index.css), and the logo's own red and orange.
INK = (42, 26, 13)
RED = (128, 20, 14)
FLAME = (230, 106, 24)
INKS = np.array([INK, RED, FLAME], float)
# The paper inside the drawing, in the master; the goblet's blood; a flame's heart.
CREAM = (245, 233, 208)
WASH = (160, 30, 20)
CORE = (255, 214, 120)


def cut_out(entry: Image.Image) -> Image.Image:
    """The entry cleaned: its ground transparent (it already is, round the
    drawing), the specks gone, each pencil colour made the theme's, and the paper
    inside the drawing cream."""
    a = np.asarray(entry.convert("RGBA")).astype(float)
    rgb, alpha = a[..., :3], a[..., 3]
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    red = (r - g > 30) & (b > g - 12)
    orange = (r - b > 40) & (g - b > 8) & ~red
    # How much pencil is in each pixel, against the white paper.
    strength = np.where(
        red | orange, np.clip((255 - g) / 120, 0, 1), np.clip((255 - rgb.min(-1)) / 170, 0, 1)
    )
    # The drawing is what the cut-out kept in one piece; the specks, each on a
    # scrap of paper of its own, go.
    pieces, n = ndi.label(alpha > 0, structure=np.ones((3, 3)))
    sizes = ndi.sum(alpha > 0, pieces, range(1, n + 1))
    drawing = np.isin(pieces, np.nonzero(sizes > 0.01 * alpha.size)[0] + 1)
    ink = INKS[np.select([red, orange], [1, 2], 0)]
    out_rgb = ink * strength[..., None] + np.array(CREAM) * (1 - strength[..., None])
    out_a = np.where(drawing, alpha, 0)
    out = np.dstack([out_rgb, out_a]).round().clip(0, 255).astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def squared(im: Image.Image, margin: float = 0.04) -> Image.Image:
    """Trimmed to what shows, centred on a transparent square."""
    im = im.crop(im.getchannel("A").getbbox())
    side = int(max(im.size) * (1 + margin))
    square = Image.new("RGBA", (side, side))
    square.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
    return square


def picture(mask: np.ndarray, colour: tuple[int, ...], alpha: float = 1) -> Image.Image:
    out = np.zeros((*mask.shape, 4), np.uint8)
    out[mask] = (*colour[:3], round(alpha * 255))
    return Image.fromarray(out, "RGBA")


class Drawing:
    """The master taken apart: its pencil, by colour, and its paper; where each
    of its three things is (0 the tall candle, 1 the goblet, 2 the short
    candle); the flames; and the goblet's blood."""

    def __init__(self, logo: Image.Image):
        rgba = np.asarray(logo).astype(float)
        self.size = logo.width
        unit = self.size / 1000
        alpha = rgba[..., 3] / 255
        # Each pixel as one of the three inks over the cream, and how much of it.
        off = rgba[..., :3] - np.array(CREAM)
        best = np.full(alpha.shape, np.inf)
        self.share = np.zeros(alpha.shape)
        self.ink = np.zeros(alpha.shape, int)
        for i, colour in enumerate(INKS):
            way = colour - np.array(CREAM)
            share = np.clip(off @ way / (way @ way), 0, 1)
            miss = np.linalg.norm(off - share[..., None] * way, axis=-1)
            closer = miss < best
            best[closer], self.share[closer], self.ink[closer] = miss[closer], share[closer], i
        self.alpha = alpha * self.share
        self.paper = (alpha > 0.8) & (self.share < 0.12)
        drawn = self.alpha > 0.08
        flame_line = drawn & (self.ink == 2)

        # Each enclosed piece of paper goes with the thing it is in: the tall
        # candle's (the biggest piece on the left) and what lies left of its right
        # edge, the short candle's (on the right) and what lies right of its left
        # edge, and the goblet's in between.
        pieces, n = ndi.label(self.paper)
        sizes = ndi.sum(self.paper, pieces, range(1, n + 1))
        centres = np.array(ndi.center_of_mass(self.paper, pieces, range(1, n + 1)))
        boxes = ndi.find_objects(pieces)
        big = sorted(np.argsort(-sizes)[:3], key=lambda i: centres[i][1])
        tall_right = boxes[big[0]][1].stop
        short_left = boxes[big[2]][1].start
        owner = np.select([centres[:, 1] < tall_right, centres[:, 1] > short_left], [0, 2], 1)
        self.bowl = ndi.binary_fill_holes(pieces == big[1] + 1)
        self.papers = [np.isin(pieces, np.nonzero(owner == k)[0] + 1) for k in range(3)]

        # The goblet stands in front: the pencil round its paper is its own. The
        # rest goes with the candle it is nearest, the flames and wicks too.
        goblet = ndi.binary_dilation(self.papers[1], iterations=round(7 * unit))
        _, (ys, xs) = ndi.distance_transform_edt(
            ~(self.papers[0] | self.papers[2]), return_indices=True
        )
        self.thing = np.where(goblet, 1, np.where(self.papers[0][ys, xs], 0, 2))
        self.thing[(alpha < 0.05)] = -1
        shape, _ = ndi.label(
            ndi.binary_fill_holes(ndi.binary_closing(self.thing == 1, iterations=round(4 * unit)))
        )
        self.silhouette = shape == np.bincount(shape[shape > 0]).argmax()

        # The blood: the bowl below its red line. The line is the topmost red
        # across the bowl, column by column, smoothed.
        red = drawn & (self.ink == 1) & self.bowl
        cols = np.nonzero(red.any(0))[0]
        tops = np.array([np.nonzero(red[:, x])[0].min() for x in cols])
        keep = np.ones(len(cols), bool)
        for _ in range(3):
            fit = np.polyfit(cols[keep], tops[keep], 2)
            keep = np.abs(tops - np.polyval(fit, cols)) < 6 * unit
        yy, xx = np.mgrid[0 : self.size, 0 : self.size]
        self.blood = self.bowl & (yy > np.polyval(fit, xx))
        # The teeth: the little pieces of paper the blood holds.
        small = np.isin(pieces, np.nonzero(sizes < 400 * unit**2)[0] + 1)
        self.teeth = small & self.blood

        # The flames: each outline filled, as the hull of its strokes.
        found, n = ndi.label(ndi.binary_dilation(flame_line, iterations=round(14 * unit)))
        self.flames: list[np.ndarray] = []
        for i in range(1, n + 1):
            ys_f, xs_f = np.nonzero(flame_line & (found == i))
            if len(ys_f) < 20 * unit**2:
                continue
            points = np.column_stack([xs_f, ys_f])
            hull = points[ConvexHull(points).vertices]
            shape = Image.new("L", (self.size, self.size))
            ImageDraw.Draw(shape).polygon([tuple(p) for p in hull], fill=255)
            self.flames.append(np.asarray(shape) > 0)
        self.flame_line = flame_line

    def pencil(self, which: set[int], flames: bool = True) -> Image.Image:
        """The pencil of the things named, each line in its pure ink."""
        keep = np.isin(self.thing, list(which))
        if not flames:
            keep &= self.ink != 2
        rgb = INKS[self.ink]
        a = np.where(keep, self.alpha, 0)
        return Image.fromarray(np.dstack([rgb, a * 255]).round().astype(np.uint8), "RGBA")

    def flame_fill(self) -> Image.Image:
        """The flames filled, orange at the edge and a pale yellow at the heart,
        their lines over them."""
        out = Image.new("RGBA", (self.size, self.size))
        for flame in self.flames:
            depth = ndi.distance_transform_edt(flame)
            t = np.clip(depth / max(depth.max(), 1) * 1.4, 0, 1)[..., None]
            rgb = np.array(FLAME) * (1 - t) + np.array(CORE) * t
            out.alpha_composite(
                Image.fromarray(np.dstack([rgb, flame * 255]).round().astype(np.uint8), "RGBA")
            )
        line = picture(self.flame_line, FLAME)
        line.putalpha(
            Image.fromarray(
                (np.where(self.flame_line, self.alpha, 0) * 255).round().astype(np.uint8)
            )
        )
        out.alpha_composite(line)
        return out

    def glow(self, radius: float, strength: float = 1.0) -> Image.Image:
        """A warm glow round the flames, `radius` pixels at the master's size."""
        mask = np.zeros(self.paper.shape, bool)
        for flame in self.flames:
            mask |= flame
        halo = Image.fromarray((mask * 255).astype(np.uint8)).filter(
            ImageFilter.MaxFilter(2 * round(radius / 4) + 1)
        )
        halo = halo.filter(ImageFilter.GaussianBlur(radius))
        out = Image.new("RGBA", (self.size, self.size), (*FLAME, 0))
        out.putalpha(halo.point(lambda v: min(255, round(v * 2.2 * strength))))
        return out

    def layer(self, flames: bool) -> Image.Image:
        """The whole sketch as the theme shows it: the paper cream, the goblet's
        blood washed in over it, its teeth showing; with its flames, filled, or
        without them."""
        out = Image.new("RGBA", (self.size, self.size))
        for k in (0, 1, 2):
            out.alpha_composite(
                picture(ndi.binary_dilation(self.papers[k], iterations=2), CREAM, 0.92)
            )
        out.alpha_composite(picture(self.blood, WASH, 0.85))
        out.alpha_composite(picture(ndi.binary_dilation(self.teeth, iterations=1), CREAM))
        out.alpha_composite(self.pencil({0, 1, 2}, flames=False))
        if flames:
            out.alpha_composite(self.flame_fill())
        return out


# The skull's frame for the header's mark (index.css, make_graphics.py): 96 x 124,
# in skull heights 1.559 wide, the skull 0.395 in from the left and 0.840 down.
MARK = (96, 124)
UNIT = MARK[0] / 1.559
MIDDLE = ((0.395 + 0.845 / 2) * UNIT, (0.840 + 0.5) * UNIT)
# How much bigger the mark's flames are than the sketch's, to be seen.
FLAME_ZOOM = 2.2


def mark_layers(d: Drawing) -> tuple[Image.Image, Image.Image, list[tuple[float, float]]]:
    """The header's mark: the goblet a skull's height tall, where the skull is,
    its shape in cream with its blood, rimmed in ink;
    and the candles beside it as the sketch has them, with their flames bigger.
    And where the middle of each flame is, as fractions of the frame, for the
    CSS that flickers them."""
    box = ndi.find_objects(d.silhouette.astype(int))[0]
    top, bottom, left, right = box[0].start, box[0].stop, box[1].start, box[1].stop
    scale = UNIT / (bottom - top)
    middle = np.array([(left + right) / 2, (top + bottom) / 2])
    stroke = round(2.8 / scale)  # about 2.8 of the mark's pixels
    big = 4

    def placed(im: Image.Image) -> Image.Image:
        side = round(d.size * scale * big)
        origin = np.array(MIDDLE) * big - middle * scale * big
        frame = Image.new("RGBA", (MARK[0] * big, MARK[1] * big))
        frame.alpha_composite(
            im.resize((side, side), Image.LANCZOS), tuple(np.round(origin).astype(int))
        )
        return frame.resize(MARK, Image.LANCZOS)

    def in_frame(point: np.ndarray) -> tuple[float, float]:
        x, y = np.array(MIDDLE) + (point - middle) * scale
        return (float(x / MARK[0]), float(y / MARK[1]))

    # The goblet: its shape in cream with its blood, in a thin rim of ink, its
    # lines inside too fine at this size.
    inside = ndi.binary_erosion(d.silhouette, iterations=stroke // 3)
    rest = picture(inside, CREAM)
    rest.alpha_composite(picture(d.blood & inside, WASH))
    rest.alpha_composite(picture(d.silhouette & ~inside, INK))

    # The candles: wax, outlined, behind the goblet; and their flames, bigger,
    # grown from their base.
    lit = Image.new("RGBA", (d.size, d.size))
    for k in (0, 2):
        body = ndi.binary_closing(
            (d.thing == k) & (d.ink != 2) & (d.alpha > 0.3) | d.papers[k], iterations=4
        )
        body = ndi.binary_fill_holes(body) & ~ndi.binary_dilation(
            d.silhouette, iterations=stroke // 3
        )
        lit.alpha_composite(picture(body, CREAM, 0.9))
        lit.alpha_composite(picture(body & ~ndi.binary_erosion(body, iterations=stroke), INK))
    flames = d.flame_fill()
    where = []
    for flame in d.flames:
        ys, xs = np.nonzero(flame)
        base = np.array([xs.mean(), ys.max()])
        alone = np.asarray(flames).copy()
        alone[~ndi.binary_dilation(flame, iterations=3)] = 0
        grown = Image.fromarray(alone).resize((round(d.size * FLAME_ZOOM),) * 2, Image.LANCZOS)
        corner = np.round(base * FLAME_ZOOM - base).astype(int)
        lit.alpha_composite(grown.crop((*corner, *(corner + d.size))))
        centre = np.array([xs.mean(), ys.mean()])
        where.append(in_frame(base + (centre - base) * FLAME_ZOOM))
    lit = placed(lit)
    # A warm glow round each flame, under it.
    glow = Image.new("RGBA", MARK)
    for fx, fy in where:
        dot = np.zeros((MARK[1], MARK[0]), np.uint8)
        dot[round(fy * MARK[1]), round(fx * MARK[0])] = 255
        halo = (
            Image.fromarray(dot)
            .filter(ImageFilter.MaxFilter(7))
            .filter(ImageFilter.GaussianBlur(4))
        )
        layer = Image.new("RGBA", MARK, (*FLAME, 0))
        layer.putalpha(halo.point(lambda v: min(200, v * 5)))
        glow.alpha_composite(layer)
    glow.alpha_composite(lit)
    return placed(rest), glow, where


def main(entry: Path | None) -> None:
    if entry:
        squared(cut_out(Image.open(entry))).resize((1024, 1024), Image.LANCZOS).save(
            MASTER, optimize=True
        )
    d = Drawing(Image.open(MASTER).convert("RGBA"))

    whole = d.glow(d.size / 40, 0.8)
    whole.alpha_composite(d.layer(flames=True))
    whole.resize((512, 512), Image.LANCZOS).save(PUBLIC / "goblet-logo.webp", quality=88, method=6)
    d.layer(flames=False).resize((384, 384), Image.LANCZOS).save(
        PUBLIC / "goblet-logo-still.webp", quality=88, method=6
    )
    flames = d.glow(d.size / 40)
    flames.alpha_composite(d.flame_fill())
    flames.resize((384, 384), Image.LANCZOS).save(
        PUBLIC / "goblet-logo-flames.webp", quality=85, method=6
    )
    rest, lit, where = mark_layers(d)
    rest.save(PUBLIC / "goblet-mark-rest.png", optimize=True)
    lit.save(PUBLIC / "goblet-mark-lit.png", optimize=True)
    for x, y in where:
        print(f"a flame in the mark's frame, for index.css: {100 * x:.1f}% {100 * y:.1f}%")
    box = rest.getchannel("A").getbbox()
    assert box
    print(
        f"the goblet in the mark's frame, in skull heights: {box[0] / UNIT:.3f}"
        f" to {box[2] / UNIT:.3f} across"
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else None)
