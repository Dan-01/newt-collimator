"""Generate the synthetic FITS files the UI tests use (run from the source/ folder:
`python test/gen_data.py`). Deterministic, so CI and local runs see the same data."""
from pathlib import Path

import numpy as np
from astropy.io import fits
from scipy import ndimage as ndi

HERE = Path(__file__).resolve().parent


def donut(shape=(600, 800), centre=(300, 400), R=40.0, r_frac=0.4, offset=(0.0, 0.0), flux=20000, bg=800, noise=15, seeing=1.5, rng=None):
    rng = np.random.default_rng(rng)
    yy, xx = np.mgrid[0:shape[0], 0:shape[1]].astype(float)
    cy, cx = centre
    disc = np.hypot(yy - cy, xx - cx) <= R
    sy, sx = cy + offset[1], cx + offset[0]
    hole = np.hypot(yy - sy, xx - sx) <= R * r_frac
    pupil = (disc & ~hole).astype(float)
    pupil[(np.abs(yy - sy) < 1) | (np.abs(xx - sx) < 1)] = 0
    img = ndi.gaussian_filter(pupil, seeing) * flux / max(pupil.sum(), 1) * 200
    return (img + bg + rng.normal(0, noise, shape)).astype(np.float32)


def star_field(shape=(1080, 1920), n=400, fwhm=2.6, tilt=0.0, rng=None):
    rng = np.random.default_rng(rng)
    H, W = shape
    img = np.full(shape, 500.0) + rng.normal(0, 8, shape)
    s0 = fwhm / 2.3548
    for _ in range(n):
        x, y = rng.uniform(15, W - 15), rng.uniform(15, H - 15)
        amp = rng.uniform(300, 8000)
        s = s0 * (1 + tilt * x / W)
        y0, x0 = int(y) - 12, int(x) - 12
        yy, xx = np.mgrid[y0:y0 + 25, x0:x0 + 25]
        img[y0:y0 + 25, x0:x0 + 25] += amp * np.exp(-0.5 * (((xx - x) / s) ** 2 + ((yy - y) / s) ** 2))
    return img.astype(np.float32)


def save(name, data):
    fits.PrimaryHDU(np.clip(data, 0, 65535).astype(np.uint16)).writeto(HERE / name, overwrite=True)


if __name__ == "__main__":
    save("d16.fits", donut(offset=(3, -2), rng=9))
    for i in range(4):
        save(f"small{i}.fits", donut(offset=(1.5, -1), rng=i))
    for i in range(3):
        save(f"live{i}.fits", donut(shape=(2160, 3840), centre=(1080, 1920), R=45, offset=(2, -1.5), rng=i))
    save("field_tilt.fits", star_field(shape=(2160, 3840), n=600, tilt=0.5, rng=3))
    print("test data written to", HERE)
