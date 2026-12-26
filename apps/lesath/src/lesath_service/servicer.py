"""Translation between the Lesath proto contract and the Lesath library."""

from __future__ import annotations

import logging
import queue
import threading
from pathlib import Path

import grpc
from antares.lesath.v1 import lesath_pb2, lesath_pb2_grpc
from lesath.api import GAIA_RELEASE, RULES_VERSION, ArchiveError, ProgressEvent, check_star

from .convert import LIBRARY_VERSION, from_candidate, to_progress, to_star_result

logger = logging.getLogger(__name__)

SERVICE_VERSION = "0.0.1a0"
# Each check sends up to 4 requests at once to the Gaia archive.
CHECK_SLOTS = 2


class _Cancelled(Exception):
    """Raised from the progress callback to stop a check nobody is reading."""


class LesathServicer(lesath_pb2_grpc.LesathServicer):
    def __init__(self, cache_dir: Path | str | None) -> None:
        self._cache_dir = cache_dir
        self._slots = threading.BoundedSemaphore(CHECK_SLOTS)

    def GetVersion(self, request, context):
        return lesath_pb2.GetVersionResponse(
            library_version=LIBRARY_VERSION,
            service_version=SERVICE_VERSION,
            rules_version=RULES_VERSION,
            gaia_release=GAIA_RELEASE,
        )

    def CheckCandidates(self, request, context):
        try:
            candidates = [from_candidate(c) for c in request.candidates]
        except ValueError as error:
            context.abort(grpc.StatusCode.INVALID_ARGUMENT, str(error))
        if request.tic_id <= 0 or not candidates:
            context.abort(
                grpc.StatusCode.INVALID_ARGUMENT, "a TIC number and a candidate are needed"
            )
        if not self._slots.acquire(blocking=False):
            context.abort(grpc.StatusCode.RESOURCE_EXHAUSTED, "too many Gaia checks are running")

        events: queue.Queue[ProgressEvent | None] = queue.Queue()
        outcome: dict[str, object] = {}
        cancelled = threading.Event()

        def on_progress(event: ProgressEvent) -> None:
            if cancelled.is_set():
                raise _Cancelled
            events.put(event)

        def run() -> None:
            try:
                outcome["result"] = check_star(
                    request.tic_id, candidates, cache_dir=self._cache_dir, progress=on_progress
                )
            except _Cancelled:
                pass
            except Exception as error:  # noqa: BLE001 - surfaced to the client below
                outcome["error"] = error
            finally:
                self._slots.release()
                events.put(None)

        context.add_callback(cancelled.set)
        threading.Thread(target=run, daemon=True).start()
        try:
            while (event := events.get()) is not None:
                yield lesath_pb2.CheckCandidatesEvent(progress=to_progress(event))
        finally:
            cancelled.set()

        error = outcome.get("error")
        if isinstance(error, ArchiveError):
            context.abort(grpc.StatusCode.UNAVAILABLE, str(error))
        if error is not None:
            logger.error("check of TIC %d failed", request.tic_id, exc_info=error)
            context.abort(grpc.StatusCode.INTERNAL, f"{type(error).__name__}: {error}")
        if "result" in outcome:
            yield lesath_pb2.CheckCandidatesEvent(result=to_star_result(outcome["result"]))
