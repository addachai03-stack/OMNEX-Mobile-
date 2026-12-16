# Freefall Brain is pinned to an audited upstream source commit.
# Update this SHA deliberately after reviewing upstream changes.
FROM python:3.11-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HOME=/home/freefall

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/freefall

RUN pip install --no-cache-dir "git+https://github.com/walidboulanouar/freefall.git@4ddb9ab5ba59b7576f63ae4d8a7423344bd25bee"

# Brain server only; no native macOS app or desktop executor.
RUN useradd --system --uid 10001 --create-home freefall
USER freefall
EXPOSE 8765

CMD ["sh", "-lc", "exec freefall serve --host 0.0.0.0 --port 8765 --provider \"$FREEFALL_PROVIDER\" --decider \"$FREEFALL_DECIDER\""]
