"""Run the local AI server: ``python -m server`` (from the repository root).

Environment:
  HOST  interface to bind (default 127.0.0.1 - keep it local unless you know why)
  PORT  port to listen on (default 8765)
"""

import os
import sys


def main() -> None:
    try:
        import uvicorn
    except ImportError:  # pragma: no cover - depends on the user's install
        sys.stderr.write(
            "uvicorn is not installed. Run: pip install -r server/requirements.txt\n"
        )
        raise SystemExit(1)

    host = os.environ.get("HOST", "127.0.0.1").strip() or "127.0.0.1"
    try:
        port = int(os.environ.get("PORT", "8765"))
    except ValueError:
        sys.stderr.write("PORT must be a number\n")
        raise SystemExit(1)
    if host not in ("127.0.0.1", "localhost", "::1"):
        sys.stderr.write(
            f"WARNING: binding to {host} exposes the server to your network. "
            "Set ZECOMPOSER_TOKEN and ZECOMPOSER_ALLOWED_HOSTS.\n"
        )
    # One process only: jobs and models live in this process's memory.
    uvicorn.run("server.app:app", host=host, port=port, workers=1, log_level="info")


if __name__ == "__main__":
    main()
