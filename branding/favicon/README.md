# STELLA favicon

One icon set for the app (`frontend-ui/public/`) and the docs site (`docs-site/static/`): the sphere from the docs landing page (#133, #857).

The master is `sphere.html`: the landing page's sphere (`docs-site/src/components/landing/SiriOrb.tsx`) at 176 px, the size the hero shows it at, with the component's colours, blur, contrast and shadow for that size, the hero's brightness, and held still at one frame (`--angle: 60deg`, purple with a cyan band along the lower third, for a stronger blue part). `sphere.html?apple=1` puts it on the landing page's dark background as an opaque square.

| File | Made from | Size |
|---|---|---|
| `favicon.ico` | `sphere.html`, one frame each | 16/32/48 |
| `favicon.svg` | `sphere.html` at 128 px, as a PNG inside an SVG (the sphere is blurred gradients, which SVG can't draw the same way) | 128 |
| `icon-192.png`, `icon-512.png` | `sphere.html` | 192, 512 |
| `apple-touch-icon.png` | `sphere.html?apple=1` (opaque; iOS rounds the corners and turns transparency black) | 180 |
| `site.webmanifest` | this folder's copy | |

To render: screenshot `sphere.html` in headless Chrome at a 176×176 window with `--force-device-scale-factor=5.818182` (1024 px out) and `--default-background-color=00000000` for a transparent background, once plain and once with `?apple=1`. Shrink the 1024 px images to each size with Pillow (`Image.resize(..., Image.LANCZOS)`); the sphere has no hard edges, so shrinking doesn't blur it the way it would a line drawing. The `.ico` is the 16, 32 and 48 px images in one file (`Image.save(..., format="ICO", sizes=[...], append_images=[...])`). Copy the results into both `frontend-ui/public/` and `docs-site/static/`.
