"""Conversion from Lesath results to protobuf messages."""

from __future__ import annotations

import math
from importlib.metadata import version

from antares.lesath.v1 import lesath_pb2
from google.protobuf.json_format import ParseDict
from google.protobuf.struct_pb2 import Struct
from lesath.api import Answer, Candidate, CandidateResult, CheckResult, ProgressEvent, StarResult

LIBRARY_VERSION = version("lesath")

_ANSWERS = {
    Answer.WARNING: lesath_pb2.ANSWER_WARNING,
    Answer.NOTHING_FOUND: lesath_pb2.ANSWER_NOTHING_FOUND,
    Answer.NOT_ENOUGH_DATA: lesath_pb2.ANSWER_NOT_ENOUGH_DATA,
}


def from_candidate(message: lesath_pb2.Candidate) -> Candidate:
    """Raises ValueError for a candidate that cannot exist."""

    def known(name: str) -> float | None:
        return getattr(message, name) if message.HasField(name) else None

    return Candidate(
        period_days=message.period_days,
        t0=message.t0_bjd,
        duration_hours=known("duration_hours"),
        depth=known("depth"),
        period_error=known("period_error_days"),
        t0_error=known("t0_error_days"),
    )


def to_progress(event: ProgressEvent) -> lesath_pb2.Progress:
    return lesath_pb2.Progress(
        stage=event.stage,
        message=event.message,
        has_fraction=event.fraction is not None,
        fraction=event.fraction or 0.0,
    )


def to_star_result(result: StarResult) -> lesath_pb2.StarResult:
    source_id = result.gaia_source_id
    return lesath_pb2.StarResult(
        star=result.star,
        gaia_source_id="" if source_id is None else str(source_id),
        gaia_release=result.gaia_release,
        rules_version=result.rules_version,
        library_version=LIBRARY_VERSION,
        candidates=[_to_candidate_result(c) for c in result.candidates],
    )


def _to_candidate_result(result: CandidateResult) -> lesath_pb2.CandidateResult:
    return lesath_pb2.CandidateResult(
        answer=_ANSWERS[result.answer],
        orbit=_to_check_result(result.orbit),
        swing=_to_check_result(result.swing),
        neighbour=_to_check_result(result.neighbour),
    )


def _to_check_result(result: CheckResult) -> lesath_pb2.CheckResult:
    # A Struct cannot carry NaN or infinity back out, so those travel as null.
    numbers = {
        k: None if isinstance(v, float) and not math.isfinite(v) else v
        for k, v in result.numbers.items()
    }
    return lesath_pb2.CheckResult(
        answer=_ANSWERS[result.answer],
        reason=result.reason,
        numbers=ParseDict(numbers, Struct()),
    )
