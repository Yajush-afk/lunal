"""Makes the AVIF copies of the landing page's pictures (src/assets/<name>.avif,
and <name>-sm.avif for phones) from the WebP files next to them, which stay as
the fallback. Run it after changing one of them:

    python3 -m venv /tmp/images && /tmp/images/bin/pip install pillow
    /tmp/images/bin/python scripts/images.py   # from landing/
"""

from pathlib import Path

from PIL import Image

ASSETS = Path(__file__).parent.parent / "src/assets"
# Name: quality, phone width. The ones shown at 11-28% opacity can take far less.
PICTURES = {
    "ceiling": (35, 1000),
    "ceiling-wide": (35, 900),
    "clouds": (35, 1200),
    "ceiling-pink": (55, 800),
    "table": (56, 1000),
    "desk-dark": (55, 960),
    "desk-light": (55, 960),
    "app-ios": (62, 560),  # mobile/app-store/raw/steps.png, 720px wide
}

for name, (quality, small) in PICTURES.items():
    picture = Image.open(ASSETS / f"{name}.webp")
    phone = picture.resize((small, round(picture.height * small / picture.width)), Image.LANCZOS)
    for image, suffix in ((picture, ""), (phone, "-sm")):
        path = ASSETS / f"{name}{suffix}.avif"
        image.save(path, quality=quality, speed=2)
        print(f"{path.name}: {path.stat().st_size / 1024:.0f} KB")
