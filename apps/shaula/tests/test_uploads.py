import grpc
import pytest
from antares.shaula.v1 import shaula_pb2 as pb

from shaula_service.servicer import ShaulaServicer
from tests.test_servicer import _Aborted, _Context


def test_invalid_chunk():
    ctx = _Context()
    with pytest.raises(_Aborted):
        list(ShaulaServicer().ValidateFits([pb.FitsChunk(data=b"x" * 262145)], ctx))
    assert ctx.code == grpc.StatusCode.INVALID_ARGUMENT


def test_malformed_fits():
    events = list(ShaulaServicer().ValidateFits([pb.FitsChunk(data=b"junk")], _Context()))
    assert events == [pb.ValidationEvent(step=1, error="fits")]


def test_stream_a_light_curve(tmp_path):
    import numpy as np
    from astropy.io import fits

    header = fits.PrimaryHDU()
    header.header.update(TELESCOP="TESS", TICID=12345, RA_OBJ=0.0, DEC_OBJ=-20.0, SECTOR=12)
    time = np.arange(1000) / 100.0
    table = fits.BinTableHDU.from_columns(
        [
            fits.Column(name="TIME", format="D", unit="d", array=time),
            fits.Column(
                name="PDCSAP_FLUX",
                format="D",
                array=1 + np.random.default_rng(1).normal(0, 0.001, len(time)),
            ),
        ],
        name="LIGHTCURVE",
    )
    path = tmp_path / "test.fits"
    fits.HDUList([header, table]).writeto(path)
    raw = path.read_bytes()
    chunks = [pb.FitsChunk(data=raw[:512]), pb.FitsChunk(data=raw[512:])]
    service = ShaulaServicer()
    checked = list(service.ValidateFits(chunks, _Context()))
    assert [e.step for e in checked] == [1, 2, 3, 4, 5]
    assert checked[-1].summary.target.designation == "TIC 12345"
    assert checked[-1].summary.observation == "sector 12"
    events = list(service.ExtractFits(chunks, _Context()))
    assert events[0].progress.stage == "reading"
    assert events[-1].result.target == "TIC 12345"
    assert events[-1].result.mission == "TESS"
