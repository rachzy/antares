"""One local FITS operation in a disposable, resource-limited process."""

import contextlib
import os
import resource
import sys
from base64 import b64encode
from dataclasses import asdict


def main(mode, path):
    if sys.platform.startswith("linux"):
        resource.setrlimit(resource.RLIMIT_AS, (2 << 30, 2 << 30))
    budget = 45 if mode == "validate" else 3600
    resource.setrlimit(resource.RLIMIT_CPU, (budget, budget))
    os.environ.update(OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1")

    def emit(event):
        print(b64encode(event.SerializeToString()).decode(), file=sys.__stdout__, flush=True)

    with contextlib.redirect_stdout(sys.stderr):
        from antares.shaula.v1 import shaula_pb2 as pb
        from shaula import FitsError, extract_from_fits, validate_fits

        from .convert import to_struct

        if mode == "validate":

            def passed(step):
                if step < 5:
                    emit(pb.ValidationEvent(step=step))

            try:
                info = validate_fits(path, progress=passed)
            except FitsError as error:
                emit(pb.ValidationEvent(step=error.step, error=error.code))
                return
            data = asdict(info)
            data["target"]["designation"] = info.target.designation
            emit(pb.ValidationEvent(step=5, summary=pb.FitsSummary(**data)))
        else:

            def progress(event):
                emit(
                    pb.ExtractFeaturesEvent(
                        progress=pb.Progress(
                            stage=event.stage,
                            message=event.message,
                            has_fraction=event.fraction is not None,
                            fraction=event.fraction or 0,
                        )
                    )
                )

            result = extract_from_fits(path, progress=progress)
            emit(
                pb.ExtractFeaturesEvent(
                    result=pb.FeatureSet(
                        target=result.target,
                        mission=result.mission,
                        features=[to_struct(row) for row in result.features],
                        library_version=result.shaula_version,
                    )
                )
            )


if __name__ == "__main__":
    main(*sys.argv[1:])
