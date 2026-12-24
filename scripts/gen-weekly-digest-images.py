"""
Draws the pictures in the weekly family digest email (lib/weekly-digest-email.ts)
into public/email/digest/:

  pet-<kind>.png            each pet, ink on transparent, 2x (kid rows)
  feather-award-<kind>.gif  the pet with a gold feather behind its right ear
                            and twinkling sparkles, 3x (the "Feather in your
                            cap" box)
  feather-icon.png          the small feather next to a top earner's name, 2x
  trophy.png                the "New high score" badge icon, 2x

Run from the repo root (needs Pillow):  python3 scripts/gen-weekly-digest-images.py
The pet frames come from lib/pet-stickers/pet-frames.json (the device's art).
"""
import json
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "email" / "digest"
FRAMES = json.loads((ROOT / "lib" / "pet-stickers" / "pet-frames.json").read_text())

INK = (17, 24, 39, 255)
FILL = (245, 158, 11, 255)
SPINE = (180, 83, 9, 255)
TIP = (251, 191, 36, 255)
AWARD_BG = (255, 251, 235, 255)  # the award box's background (#fffbeb)

# Tip top-right, quill bottom-left. '#' vane, 'S' spine.
FEATHER = """
................###.
..............######
.............#######
............########
...........#####S###
..........#####S###.
.........#####S####.
........#####S####..
........####S#####..
.......#.##S#####...
.......###S#####....
......####S####.....
......###S#####.....
.....####S##.##.....
.....###S######.....
....####S#####......
....###S######......
....#.#S#####.......
...###S#####........
...###S####.........
...##S#####.........
...##S####..........
..##S####...........
..#S####............
..#S###.............
..S##...............
.S..................
.S..................
S...................
S...................
""".split()
FW, FH = len(FEATHER[0]), len(FEATHER)

TROPHY = """
.##########.
##.######.##
#..######..#
#..######..#
.#.######.#.
..########..
....####....
.....##.....
.....##.....
....####....
...######...
...######...
""".split()

SPARK = [(2, 0), (0, 2), (1, 2), (2, 2), (3, 2), (4, 2), (2, 4), (2, 1), (2, 3)]
# Sparkle spots relative to the feather's top-left, two alternating sets
SPARKS = [[(24, -3), (-8, 3), (24, 21)], [(-4, -3), (27, 9), (10, 25)]]


def frame(kind, state, i):
    fs = FRAMES[kind][state]
    w, h, hexs = fs["w"], fs["h"], fs["f"][i]
    rb = (w + 7) >> 3
    px = [[0] * w for _ in range(h)]
    for j in range(h):
        for x in range(w):
            b = int(hexs[(j * rb + (x >> 3)) * 2:(j * rb + (x >> 3)) * 2 + 2], 16)
            if (b >> (x & 7)) & 1:
                px[j][x] = 1
    return px


def feather_spot(kind):
    """Where the feather's quill meets the head: just inside the right ear."""
    px = frame(kind, "default", 0)
    w = len(px[0])
    for y, row in enumerate(px):
        xs = [x for x in range(w // 2, w) if row[x]]
        if xs:
            return xs[0] - 1, y + 11
    return w * 3 // 4, 16


def put_feather(img, ox, oy):
    for j, row in enumerate(FEATHER):
        for i, c in enumerate(row):
            if c == "#":
                img.putpixel((ox + i, oy + j), TIP if (j < 5 or (i + j) % 7 == 0) else FILL)
            elif c == "S":
                img.putpixel((ox + i, oy + j), SPINE)


def scale(img, s):
    return img.resize((img.width * s, img.height * s), Image.NEAREST)


def pet_png(kind):
    px = frame(kind, "default", 0)
    img = Image.new("RGBA", (len(px[0]), len(px)), (0, 0, 0, 0))
    for y, row in enumerate(px):
        for x, on in enumerate(row):
            if on:
                img.putpixel((x, y), INK)
    scale(img, 2).save(OUT / f"pet-{kind}.png")


# Every award picture has the same canvas, so the email can give fixed sizes
CANVAS = (82, 71)


def award_gif(kind):
    fs = FRAMES[kind]["default"]
    w, h, n = fs["w"], fs["h"], len(fs["f"])
    bx, by = feather_spot(kind)
    # Feather top-left in pet coordinates; the quill's foot is its bottom-left pixel
    fx, fy = bx, by - (FH - 1)
    # Bounding box of pet + feather + sparkles, then center it on the canvas
    xs = [0, w, fx, fx + FW] + [fx + sx for s in SPARKS for sx, _ in s] + [fx + sx + 5 for s in SPARKS for sx, _ in s]
    ys = [0, h, fy, fy + FH] + [fy + sy for s in SPARKS for _, sy in s]
    left, top = min(xs), min(ys)
    bw, bh = max(xs) - left, max(ys) - top
    ox = (CANVAS[0] - bw) // 2 - left
    oy = CANVAS[1] - bh - top - 1  # sit on the bottom edge
    frames = []
    for k in range(n * 2):
        px = frame(kind, "default", k % n)
        img = Image.new("RGBA", CANVAS, (0, 0, 0, 0))
        put_feather(img, fx + ox, fy + oy)
        for y, row in enumerate(px):
            for x, on in enumerate(row):
                if on and 0 <= x + ox < CANVAS[0] and 0 <= y + oy < CANVAS[1]:
                    img.putpixel((x + ox, y + oy), INK)
        for sx, sy in SPARKS[k % 2]:
            for dx, dy in SPARK:
                x, y = fx + ox + sx + dx, fy + oy + sy + dy
                if 0 <= x < CANVAS[0] and 0 <= y < CANVAS[1]:
                    img.putpixel((x, y), TIP)
        base = Image.new("RGBA", CANVAS, AWARD_BG)
        base.alpha_composite(img)
        frames.append(scale(base, 3).convert("P", palette=Image.ADAPTIVE))
    frames[0].save(OUT / f"feather-award-{kind}.gif", save_all=True, append_images=frames[1:],
                   duration=180, loop=0, disposal=2)


def icons():
    fi = Image.new("RGBA", (FW, FH), (0, 0, 0, 0))
    put_feather(fi, 0, 0)
    scale(fi, 2).save(OUT / "feather-icon.png")
    t = Image.new("RGBA", (12, 12), (0, 0, 0, 0))
    for j, row in enumerate(TROPHY):
        for i, c in enumerate(row):
            if c == "#":
                t.putpixel((i, j), (217, 119, 6, 255))
    scale(t, 2).save(OUT / "trophy.png")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for kind in FRAMES:
        pet_png(kind)
        award_gif(kind)
    icons()
    print("wrote", OUT)
