#!/usr/bin/env python3
"""Generate a JPEG thumbnail for the setroom file browser (Pillow)."""
import sys

try:
    import warnings
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = 40_000_000
    warnings.simplefilter('error', Image.DecompressionBombWarning)

    src, dst, max_side = sys.argv[1], sys.argv[2], int(sys.argv[3])
    with Image.open(src) as im:
        try:
            im.seek(0)
        except Exception:
            pass
        im = ImageOps.exif_transpose(im)
        if getattr(im, 'is_animated', False):
            im.seek(0)
        if im.mode in ('RGBA', 'LA') or (im.mode == 'P' and 'transparency' in im.info):
            rgba = im.convert('RGBA')
            bg = Image.new('RGB', rgba.size, (242, 239, 230))
            bg.paste(rgba, mask=rgba.split()[-1])
            im = bg
        else:
            im = im.convert('RGB')
        resample = getattr(getattr(Image, 'Resampling', Image), 'LANCZOS')
        im.thumbnail((max_side, max_side), resample)
        im.save(dst, 'JPEG', quality=82, optimize=True)
except Exception as exc:  # pragma: no cover - reported to Node
    sys.stderr.write(str(exc)[:400])
    sys.exit(1)
