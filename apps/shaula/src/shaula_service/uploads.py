"""Receive only bounded file chunks. The worker never sees a client path."""

import subprocess
import sys
import tempfile
from base64 import b64decode

import grpc
from antares.shaula.v1 import shaula_pb2 as pb


def process(chunks, context, mode):
    event = pb.ValidationEvent if mode == "validate" else pb.ExtractFeaturesEvent
    with tempfile.NamedTemporaryFile(suffix=".fits") as file:
        for chunk in chunks:
            if (
                not chunk.data
                or len(chunk.data) > 256 * 1024
                or file.tell() + len(chunk.data) > 50_000_000
            ):
                context.abort(grpc.StatusCode.INVALID_ARGUMENT, "Invalid FITS size")
            file.write(chunk.data)
        file.flush()
        with subprocess.Popen(
            [sys.executable, "-m", "shaula_service.fits_worker", mode, file.name],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        ) as worker:
            try:
                if not context.add_callback(worker.kill):
                    return
                for line in worker.stdout:
                    yield event.FromString(b64decode(line))
                if worker.wait():
                    context.abort(grpc.StatusCode.INTERNAL, "FITS processing failed")
            finally:
                if worker.poll() is None:
                    worker.kill()
