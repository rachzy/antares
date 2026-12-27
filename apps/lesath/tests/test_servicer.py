"""The Lesath servicer's translation between proto and library calls."""

from __future__ import annotations

import dataclasses
import threading

import grpc
import numpy as np
import pytest
from antares.lesath.v1 import lesath_pb2, lesath_pb2_grpc
from google.protobuf.json_format import MessageToDict
from lesath import api
from lesath import swing as library_swing
from lesath.types import Velocities

from lesath_service import servicer as servicer_module
from lesath_service.server import build_server
from lesath_service.servicer import LesathServicer

BIG_ID = 5505717481529404416
CANDIDATE = {"period_days": 4.95912, "t0_bjd": 2458492.78078}


@pytest.fixture
def client(tmp_path):
    server, port = build_server("127.0.0.1:0", tmp_path)
    server.start()
    with grpc.insecure_channel(f"127.0.0.1:{port}") as channel:
        yield lesath_pb2_grpc.LesathStub(channel)
    server.stop(None).wait()


def request(tic_id=291555748, **values):
    candidate = lesath_pb2.Candidate(**(CANDIDATE | values))
    return lesath_pb2.CheckCandidatesRequest(tic_id=tic_id, candidates=[candidate])


def star_result(candidates, source_id=BIG_ID, **numbers):
    warning = api.CheckResult(api.Answer.WARNING, "it swings", numbers)
    quiet = api.CheckResult(api.Answer.NOTHING_FOUND, "no orbit")
    unknown = api.CheckResult(api.Answer.NOT_ENOUGH_DATA, "too faint")
    return api.StarResult(
        star="TIC291555748",
        gaia_source_id=source_id,
        gaia_release="Gaia DR4",
        rules_version="2",
        candidates=tuple(
            api.CandidateResult(c, api.Answer.WARNING, quiet, warning, unknown) for c in candidates
        ),
    )


@pytest.fixture
def check(monkeypatch):
    """Replaces the library call. Set `run` to change what it does; `calls` records its input."""

    class Check:
        run = staticmethod(lambda candidates, progress: star_result(candidates))

        def __call__(self, tic_id, candidates, *, cache_dir=None, progress=None):
            self.calls.append((tic_id, list(candidates), cache_dir))
            return self.run(candidates, progress)

    fake = Check()
    fake.calls = []
    monkeypatch.setattr(servicer_module, "check_star", fake)
    return fake


def test_get_version_reports_what_answers_depend_on(client):
    r = client.GetVersion(lesath_pb2.GetVersionRequest())
    assert r.library_version
    assert r.service_version
    assert (r.rules_version, r.gaia_release) == (api.RULES_VERSION, api.GAIA_RELEASE)


def test_every_input_reaches_the_library(client, check, tmp_path):
    values = {
        "duration_hours": 2.5,
        "depth": 0.007,
        "period_error_days": 0.0002,
        "t0_error_days": 0.001,
    }
    list(client.CheckCandidates(request(**values)))
    want = api.Candidate(4.95912, 2458492.78078, 2.5, 0.007, 0.0002, 0.001)
    assert check.calls == [(291555748, [want], tmp_path)]


def test_values_left_out_are_unknown_and_zero_errors_are_kept(client, check):
    list(client.CheckCandidates(request(t0_error_days=0.0)))
    c = check.calls[0][1][0]
    assert (c.duration_hours, c.depth, c.period_error, c.t0_error) == (None, None, None, 0.0)


def test_streams_progress_and_then_one_result(client, check):
    def run(candidates, progress):
        progress(api.ProgressEvent("downloading", "Looking up the star"))
        progress(api.ProgressEvent("downloading", "Downloading Gaia files", 0.5))
        return star_result(candidates, swing_km_s=33.7, visits=31, gaia_source_id=str(BIG_ID))

    check.run = run
    first, second, last = client.CheckCandidates(request())
    assert (first.progress.message, first.progress.has_fraction) == ("Looking up the star", False)
    assert (second.progress.has_fraction, second.progress.fraction) == (True, 0.5)

    r = last.result
    assert (r.star, r.gaia_source_id) == ("TIC291555748", str(BIG_ID))
    assert (r.gaia_release, r.rules_version) == ("Gaia DR4", "2")
    assert r.library_version
    c = r.candidates[0]
    assert [c.answer, c.orbit.answer, c.swing.answer, c.neighbour.answer] == [
        lesath_pb2.ANSWER_WARNING,
        lesath_pb2.ANSWER_NOTHING_FOUND,
        lesath_pb2.ANSWER_WARNING,
        lesath_pb2.ANSWER_NOT_ENOUGH_DATA,
    ]
    assert c.swing.reason == "it swings"
    assert MessageToDict(c.swing.numbers) == {
        "swing_km_s": 33.7,
        "visits": 31,
        "gaia_source_id": str(BIG_ID),
    }


def test_a_star_missing_from_gaia_has_an_empty_id(client, check):
    check.run = lambda candidates, progress: star_result(candidates, source_id=None)
    assert list(client.CheckCandidates(request()))[-1].result.gaia_source_id == ""


def test_a_value_json_cannot_hold_travels_as_null(client, check):
    check.run = lambda candidates, progress: star_result(candidates, significance=float("inf"))
    numbers = list(client.CheckCandidates(request()))[-1].result.candidates[0].swing.numbers
    assert MessageToDict(numbers) == {"significance": None}


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (api.ArchiveError("no usable reply"), grpc.StatusCode.UNAVAILABLE),
        (PermissionError("cache is read-only"), grpc.StatusCode.INTERNAL),
        (ZeroDivisionError("bug"), grpc.StatusCode.INTERNAL),
    ],
)
def test_a_failure_is_an_error_after_the_progress_and_never_a_result(client, check, error, code):
    def run(candidates, progress):
        progress(api.ProgressEvent("downloading", "Looking up the star"))
        raise error

    check.run = run
    seen = []
    with pytest.raises(grpc.RpcError) as raised:
        seen.extend(client.CheckCandidates(request()))
    assert [e.WhichOneof("event") for e in seen] == ["progress"]
    assert raised.value.code() == code
    assert str(error) in raised.value.details()


@pytest.mark.parametrize(
    "bad",
    [
        request(tic_id=0),
        request(t0_bjd=1492.78),
        request(period_days=0),
        lesath_pb2.CheckCandidatesRequest(tic_id=1),
    ],
    ids=["no TIC number", "shortened date", "no period", "no candidates"],
)
def test_impossible_requests_are_refused_before_any_download(client, check, bad):
    with pytest.raises(grpc.RpcError) as raised:
        list(client.CheckCandidates(bad))
    assert raised.value.code() == grpc.StatusCode.INVALID_ARGUMENT
    assert check.calls == []


def test_a_client_that_leaves_stops_the_check(client, check):
    stopped = threading.Event()

    def run(candidates, progress):
        try:
            while True:
                progress(api.ProgressEvent("downloading", "waiting"))
                stopped.wait(0.01)
        finally:
            stopped.set()

    check.run = run
    stream = client.CheckCandidates(request())
    next(stream)
    stream.cancel()
    assert stopped.wait(5)


def test_the_version_answers_while_every_check_is_busy(client, check):
    release = threading.Event()

    def run(candidates, progress):
        progress(api.ProgressEvent("downloading", "waiting"))
        release.wait(10)
        return star_result(candidates)

    check.run = run
    streams = [client.CheckCandidates(request()) for _ in range(servicer_module.CHECK_SLOTS)]
    for stream in streams:
        next(stream)
    try:
        assert client.GetVersion(lesath_pb2.GetVersionRequest(), timeout=5).library_version
    finally:
        release.set()
    assert all(list(stream)[-1].HasField("result") for stream in streams)


def test_one_check_too_many_is_told_to_come_back(client, check):
    release = threading.Event()

    def run(candidates, progress):
        progress(api.ProgressEvent("downloading", "waiting"))
        release.wait(10)
        return star_result(candidates)

    check.run = run
    streams = [client.CheckCandidates(request()) for _ in range(servicer_module.CHECK_SLOTS)]
    for stream in streams:
        next(stream)
    try:
        with pytest.raises(grpc.RpcError) as raised:
            list(client.CheckCandidates(request()))
        assert raised.value.code() == grpc.StatusCode.RESOURCE_EXHAUSTED
    finally:
        release.set()
    for stream in streams:
        list(stream)
    assert list(client.CheckCandidates(request()))[-1].HasField("result")


def test_the_servicer_works_without_a_cache(check):
    class Context:
        def add_callback(self, _):
            return True

    list(LesathServicer(None).CheckCandidates(request(), Context()))
    assert check.calls[0][2] is None


ROUND = {"swing_km_s": 33.7, "significance": 40.0, "chance": 0.005}
STRETCHED = {
    "elongated_swing_km_s": 24.7,
    "elongated_significance": 12.0,
    "elongated_chance": 0.004,
    "elongated_margin": 2.0,
}


@pytest.mark.parametrize(
    ("changed", "fit"),
    [
        ({}, "round"),
        ({"elongated_margin": 1.4}, "round"),
        ({"swing_km_s": 0.9}, "elongated"),
        ({"significance": 4.9}, "elongated"),
        ({"chance": 0.02}, "elongated"),
        ({"swing_km_s": 0.9, "elongated_significance": 5.9}, None),
        ({"swing_km_s": 0.9, "elongated_swing_km_s": 1.5}, None),
        ({"swing_km_s": 0.9, "elongated_chance": 0.006}, None),
        ({"swing_km_s": 0.9, "elongated_margin": 1.4}, None),
    ],
)
def test_a_swing_warning_names_the_orbit_that_caused_it(client, check, changed, fit):
    numbers = {"planet_limit_km_s": 1.55} | ROUND | STRETCHED | changed
    check.run = lambda candidates, progress: star_result(candidates, **numbers)
    swing = list(client.CheckCandidates(request()))[-1].result.candidates[0].swing
    assert MessageToDict(swing.numbers).get("warning_fit") == fit


@pytest.mark.parametrize(
    ("speeds", "fit"),
    [
        (lambda phase: -30 * np.sin(2 * np.pi * phase), "round"),
        (lambda phase: 10 * np.exp(-((np.minimum(phase, 1 - phase) / 0.08) ** 2)), "elongated"),
        (lambda phase: 0.3 * np.cos(2 * np.pi * phase), None),
    ],
    ids=["round", "stretched", "steady"],
)
def test_the_library_itself_warns_from_the_named_orbit(client, check, speeds, fit):
    t = np.sort(np.random.default_rng(1).uniform(2456900, 2458900, 30))
    velocities = Velocities(t, speeds(((t - 2458000.0) / 10.0) % 1), np.full(30, 0.5))
    swing = library_swing.check(api.Candidate(10.0, 2458000.0, None, None), velocities, "TIC1")
    assert (swing.answer is api.Answer.WARNING) == (fit is not None)

    def run(candidates, progress):
        quiet = api.CheckResult(api.Answer.NOTHING_FOUND, "nothing")
        result = api.CandidateResult(candidates[0], swing.answer, quiet, swing, quiet)
        return dataclasses.replace(star_result(candidates), candidates=(result,))

    check.run = run
    sent = list(client.CheckCandidates(request()))[-1].result.candidates[0].swing
    assert MessageToDict(sent.numbers).get("warning_fit") == fit
