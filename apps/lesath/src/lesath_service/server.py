"""gRPC server entrypoint for the Lesath service."""

from __future__ import annotations

import logging
import os
from concurrent import futures
from pathlib import Path

import grpc
from antares.lesath.v1 import lesath_pb2_grpc

from .servicer import CHECK_SLOTS, LesathServicer

logger = logging.getLogger(__name__)

DEFAULT_ADDRESS = "127.0.0.1:50053"
CONTROL_WORKERS = 4


def build_server(address: str, cache_dir: Path | str | None) -> tuple[grpc.Server, int]:
    """Build the server and return it with its bound port.

    The extra workers keep GetVersion answerable while every check slot is busy.
    """
    pool = futures.ThreadPoolExecutor(max_workers=CHECK_SLOTS + CONTROL_WORKERS)
    server = grpc.server(pool)
    lesath_pb2_grpc.add_LesathServicer_to_server(LesathServicer(cache_dir), server)
    return server, server.add_insecure_port(address)


def serve(address: str, cache_dir: Path | str | None) -> None:
    """Run until terminated. Without a cache directory every check downloads its files again."""
    server, _ = build_server(address, cache_dir)
    server.start()
    logger.info("lesath service listening on %s", address)
    server.wait_for_termination()


def main() -> None:
    logging.basicConfig(level=logging.INFO)
    serve(
        os.environ.get("LESATH_SERVICE_ADDRESS", DEFAULT_ADDRESS),
        os.environ.get("LESATH_GAIA_CACHE") or None,
    )


if __name__ == "__main__":
    main()
