"""Regenerate the synthetic FITS fixtures with the apps/shaula Python environment."""

from pathlib import Path

import numpy as np
from astropy.io import fits

directory = Path(__file__).parent


def write_curve(name, metadata, *, pixels=False):
    primary = fits.PrimaryHDU()
    primary.header.update(RA_OBJ=122.5, DEC_OBJ=-22.25, **metadata)
    time = np.arange(1440) / 48
    flux = 1 + np.random.default_rng(42).normal(0, 0.0005, time.size)
    flux[np.abs(time % 3 - 1.5) < 0.06] -= 0.01
    table = fits.BinTableHDU.from_columns(
        [
            fits.Column(name="TIME", format="D", unit="d", array=time),
            fits.Column(
                name="FLUX" if pixels else "PDCSAP_FLUX",
                format="4E" if pixels else "E",
                array=np.tile(flux[:, None], (1, 4)) if pixels else flux,
            ),
        ],
        name="TARGETTABLES" if pixels else "LIGHTCURVE",
    )
    fits.HDUList([primary, table]).writeto(directory / name, overwrite=True)


kepler = {"TELESCOP": "Kepler", "KEPLERID": 12345678, "QUARTER": 6}
write_curve("kepler_llc.fits", kepler)
write_curve("tess_lc.fits", {"TELESCOP": "TESS", "TICID": 87654321, "SECTOR": 12})
write_curve("pixels.fits", kepler, pixels=True)
write_curve("missing-star.fits", {"TELESCOP": "TESS"})


# Model one ground-based night on a TIC target without claiming a TESS observation.
primary = fits.PrimaryHDU()
primary.header.update(TELESCOP="Ground", TICID=87654321, RA_OBJ=122.5, DEC_OBJ=-22.25)
hours = np.linspace(-2, 2, 76)
relative_flux = 1 - 0.01 * np.exp(-0.5 * (hours / 0.4) ** 2)
night = fits.BinTableHDU.from_columns(
    [
        fits.Column(name="TIME", format="D", unit="d", array=2460000 + hours / 24),
        fits.Column(name="FLUX", format="D", unit="relative", array=relative_flux),
    ],
    name="LIGHTCURVE",
)
fits.HDUList([primary, night]).writeto(directory / "varastro-night.fits", overwrite=True)
