"""Mobius Approve icon: the Mobius loop (same mark as the Mobius Agent icon) with the twist that the agent dot riding
the loop has become a green approval badge with a check.

    python3 tool/make_icons.py      → iOS AppIcon set, Android mipmaps, assets/logo.png
"""
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "..", "..", "drivers", "mobiusagent-driver", "ios-agent"))
import brand  # noqa: E402  (the Mobius loop and gradient)

S = brand.S


def icon():
    base = brand.gradient()
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    brand.loop(ImageDraw.Draw(glow), S / 2 - 40, S / 2 + 10, 330, (167, 139, 250, 150), glow=True)
    glow = glow.filter(ImageFilter.GaussianBlur(28))
    base.paste(glow, (0, 0), glow)
    mark = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    brand.loop(ImageDraw.Draw(mark), S / 2 - 40, S / 2 + 10, 330, (255, 255, 255, 255))
    base.paste(mark, (0, 0), mark)
    # The twist: the agent dot is now an approval badge (green disc, dark ring, white check), glowing.
    cx, cy, r = S / 2 + 268, S / 2 + 10, 120
    halo = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(halo).ellipse((cx - r - 40, cy - r - 40, cx + r + 40, cy + r + 40), fill=(52, 211, 153, 160))
    halo = halo.filter(ImageFilter.GaussianBlur(40))
    base.paste(halo, (0, 0), halo)
    d = ImageDraw.Draw(base)
    d.ellipse((cx - r - 16, cy - r - 16, cx + r + 16, cy + r + 16), fill=(24, 20, 74))
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(52, 211, 153))
    d.line([(cx - 52, cy + 2), (cx - 12, cy + 44), (cx + 58, cy - 40)], fill=(255, 255, 255), width=34, joint="curve")
    for x, y in [(cx - 52, cy + 2), (cx - 12, cy + 44), (cx + 58, cy - 40)]:
        d.ellipse((x - 17, y - 17, x + 17, y + 17), fill=(255, 255, 255))
    return base


def rounded(img, radius_ratio=0.22):
    m = Image.new("L", img.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, img.size[0], img.size[1]), radius=int(img.size[0] * radius_ratio), fill=255)
    out = img.convert("RGBA")
    out.putalpha(m)
    return out


if __name__ == "__main__":
    big = icon()
    # iOS: every file the AppIcon set lists (opaque, iOS rounds the corners itself).
    ios = os.path.join(ROOT, "ios", "Runner", "Assets.xcassets", "AppIcon.appiconset")
    for im in json.load(open(os.path.join(ios, "Contents.json")))["images"]:
        if "filename" not in im:
            continue
        px = round(float(im["size"].split("x")[0]) * float(im["scale"].rstrip("x")))
        big.resize((px, px), Image.LANCZOS).save(os.path.join(ios, im["filename"]))
    # Android: legacy launcher icons, rounded.
    for folder, px in [("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)]:
        rounded(big).resize((px, px), Image.LANCZOS).save(os.path.join(ROOT, "android", "app", "src", "main", "res", f"mipmap-{folder}", "ic_launcher.png"))
    rounded(big).resize((256, 256), Image.LANCZOS).save(os.path.join(ROOT, "assets", "logo.png"))
    big.save(os.path.join(HERE, "icon-1024.png"))
    print("icons written")
