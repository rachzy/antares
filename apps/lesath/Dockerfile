FROM python:3.14-slim AS build

# git is required: lesath is installed from its git repository.
RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /build
COPY apps/lesath/pyproject.toml apps/lesath/uv.lock ./
RUN uv sync --frozen --no-install-project

COPY libs/proto ../../libs/proto
COPY apps/lesath/src ./src
RUN mkdir -p src/gen \
    && .venv/bin/python -m grpc_tools.protoc -I ../../libs/proto \
      --python_out=src/gen --grpc_python_out=src/gen \
      antares/lesath/v1/lesath.proto \
    && find src/gen -type d -exec touch {}/__init__.py \;

FROM python:3.14-slim AS runtime

COPY --from=build /build/.venv /app/.venv
COPY --from=build /build/src /app/src

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONPATH="/app/src:/app/src/gen" \
    LESATH_GAIA_CACHE="/var/cache/lesath" \
    LESATH_SERVICE_ADDRESS="0.0.0.0:50053"

VOLUME ["/var/cache/lesath"]
EXPOSE 50053
CMD ["python", "-m", "lesath_service.server"]
