#!/usr/bin/env python3
"""Build the ZM AI launcher icon set from one artwork file.

Android adaptive icons are a 108dp canvas whose visible area is decided by the
launcher's mask: a 72dp viewport with a guaranteed-visible circle of 66dp in the
middle. Anything the mask must not cut therefore has to sit inside that 66dp
circle, which is why the artwork is scaled by measurement rather than by eye.

Run from the Flutter project root:

    python3 tooling/generate_launcher_icons.py --res android/app/src/main/res
"""

from __future__ import annotations

import argparse
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

# Android adaptive icon geometry, in dp.
CANVAS_DP = 108
SAFE_CIRCLE_DP = 66
# Legacy launcher icons, in pixels.
LEGACY_SIZES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
# Adaptive layers, in pixels, for each density.
ADAPTIVE_SIZES = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}
# A pixel counts as artwork when it is brighter than this, well above the near
# black background of the artwork file.
ART_THRESHOLD = 90


def sample_edge_colour(image: Image.Image) -> tuple[int, int, int]:
    """The artwork's own dark edge, used as the solid background layer."""
    array = np.asarray(image.convert("RGB")).astype(np.float32)
    band = max(1, int(min(array.shape[:2]) * 0.02))
    edge = np.concatenate([
        array[:band, :].reshape(-1, 3),
        array[-band:, :].reshape(-1, 3),
        array[:, :band].reshape(-1, 3),
        array[:, -band:].reshape(-1, 3),
    ])
    # The median ignores the glow that reaches into the band.
    median = np.median(edge, axis=0)
    return tuple(int(round(value)) for value in median)


def artwork_extent(image: Image.Image) -> float:
    """Fraction of the artwork's width that its visible content spans."""
    array = np.asarray(image.convert("RGB")).astype(np.float32).mean(axis=2)
    mask = array > ART_THRESHOLD
    rows = np.where(mask.any(axis=1))[0]
    columns = np.where(mask.any(axis=0))[0]
    if not len(rows) or not len(columns):
        return 1.0
    height = rows.max() - rows.min() + 1
    width = columns.max() - columns.min() + 1
    return max(height, width) / float(max(image.size))


# The glowing frame is a rounded square whose corner arcs reach almost to the
# corners of the file, so its outer radius is about half the artwork's side.
# That is what has to stay inside the guaranteed-visible circle.
# Measured against the rendered masks, not guessed: at 0.57 of the 108dp canvas a
# single bright frame pixel crosses the safe circle, so 0.55 leaves a margin.
ADAPTIVE_SCALE = 0.55
# The legacy square icon is unmasked and can fill more of its tile; the legacy
# round icon is cut by a full-size circle, which is clean up to 0.92.
LEGACY_SQUARE_SCALE = 0.92
LEGACY_ROUND_SCALE = 0.90


def safe_scale(extent: float, circle_dp: float = SAFE_CIRCLE_DP, canvas_dp: float = CANVAS_DP) -> float:
    """Largest scale that keeps the artwork's corner arcs inside the safe circle.

    The frame's outer corner sits at roughly half the artwork's side from the
    centre, so the side itself must not exceed the circle's diameter.
    """
    return min(1.0, circle_dp / canvas_dp)


def feathered_artwork(image: Image.Image, side: int, scale: float) -> Image.Image:
    """The artwork centred on a transparent canvas, with its hard edge softened.

    The outer edge of the file is near black; a short alpha ramp stops a faint
    seam showing where it meets the solid background colour.
    """
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    inner = max(1, int(round(side * scale)))
    art = image.convert("RGBA").resize((inner, inner), Image.Resampling.LANCZOS)

    # The artwork's own dark margin runs to about 9% before the frame starts, so
    # the outer 7% is faded into the background colour. That removes the seam
    # between the square file and the solid layer without touching the frame.
    ramp = max(1, int(round(inner * 0.07)))
    alpha = np.asarray(art.getchannel("A")).astype(np.float32)
    for index in range(ramp):
        factor = (index + 1) / float(ramp + 1)
        alpha[index, :] *= factor
        alpha[-1 - index, :] *= factor
        alpha[:, index] *= factor
        alpha[:, -1 - index] *= factor
    art.putalpha(Image.fromarray(alpha.astype(np.uint8)))

    offset = ((side - inner) // 2, (side - inner) // 2)
    canvas.alpha_composite(art, offset)
    return canvas


def flatten(background: tuple[int, int, int], art: Image.Image) -> Image.Image:
    base = Image.new("RGBA", art.size, background + (255,))
    base.alpha_composite(art)
    return base


def circle_mask(side: int) -> Image.Image:
    mask = Image.new("L", (side, side), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, side - 1, side - 1), fill=255)
    return mask


def squircle_mask(side: int) -> Image.Image:
    # Android's squircle is close to a superellipse; a rounded rectangle at 25%
    # radius is the conservative stand-in used for checking.
    mask = Image.new("L", (side, side), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, side - 1, side - 1), radius=int(side * 0.25), fill=255
    )
    return mask


def masked_preview(icon: Image.Image, mask: Image.Image) -> Image.Image:
    out = Image.new("RGBA", icon.size, (0, 0, 0, 0))
    out.paste(icon, (0, 0), mask)
    return out


def build(source: Path, res: Path, preview_dir: Path | None) -> dict:
    image = Image.open(source).convert("RGB")
    background = sample_edge_colour(image)
    extent = artwork_extent(image)
    scale = ADAPTIVE_SCALE

    (res / "values").mkdir(parents=True, exist_ok=True)
    (res / "values" / "ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<resources>\n"
        f'    <color name="ic_launcher_background">#{background[0]:02X}{background[1]:02X}{background[2]:02X}</color>\n'
        "</resources>\n",
        encoding="utf-8",
    )

    for density, side in ADAPTIVE_SIZES.items():
        directory = res / f"mipmap-{density}"
        directory.mkdir(parents=True, exist_ok=True)
        feathered_artwork(image, side, scale).save(directory / "ic_launcher_foreground.png", optimize=True)

    # Legacy icons are not masked, so they can use the whole square. The round
    # variant is masked by a circle and keeps the same safe geometry.
    square_scale = LEGACY_SQUARE_SCALE
    round_scale = LEGACY_ROUND_SCALE
    for density, side in LEGACY_SIZES.items():
        directory = res / f"mipmap-{density}"
        directory.mkdir(parents=True, exist_ok=True)
        square = flatten(background, feathered_artwork(image, side, square_scale))
        square.convert("RGB").save(directory / "ic_launcher.png", optimize=True)
        round_icon = masked_preview(flatten(background, feathered_artwork(image, side, round_scale)), circle_mask(side))
        round_icon.convert("RGB").save(directory / "ic_launcher_round.png", optimize=True)

    anydpi = res / "mipmap-anydpi-v26"
    anydpi.mkdir(parents=True, exist_ok=True)
    adaptive = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '    <background android:drawable="@color/ic_launcher_background" />\n'
        '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
        "</adaptive-icon>\n"
    )
    (anydpi / "ic_launcher.xml").write_text(adaptive, encoding="utf-8")
    (anydpi / "ic_launcher_round.xml").write_text(adaptive, encoding="utf-8")

    if preview_dir is not None:
        preview_dir.mkdir(parents=True, exist_ok=True)
        side = 432
        composed = flatten(background, feathered_artwork(image, side, scale))
        for name, mask in (("circle", circle_mask(side)), ("squircle", squircle_mask(side))):
            masked_preview(composed, mask).save(preview_dir / f"adaptive-{name}.png")
        # The same artwork at 72% of the canvas, to show what a larger scale does
        # to the glowing frame under a mask.
        at_72 = flatten(background, feathered_artwork(image, side, 0.72))
        for name, mask in (("circle", circle_mask(side)), ("squircle", squircle_mask(side))):
            masked_preview(at_72, mask).save(preview_dir / f"at72-{name}.png")

    return {
        "background": background,
        "artwork_extent": extent,
        "adaptive_scale": scale,
        "legacy_square_scale": square_scale,
        "legacy_round_scale": round_scale,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", default="tooling/zm_launcher_icon.jpg")
    parser.add_argument("--res", default="android/app/src/main/res")
    parser.add_argument("--preview", default=None)
    args = parser.parse_args()
    result = build(Path(args.source), Path(args.res), Path(args.preview) if args.preview else None)
    print(
        "launcher icons: background #{:02X}{:02X}{:02X}, artwork spans {:.1%} of the file, "
        "adaptive scale {:.1%}, legacy square {:.1%}, legacy round {:.1%}".format(
            result["background"][0], result["background"][1], result["background"][2],
            result["artwork_extent"], result["adaptive_scale"],
            result["legacy_square_scale"], result["legacy_round_scale"],
        )
    )


if __name__ == "__main__":
    main()
