"""Starts the server: python3 -m app."""

import os
import signal
import sys

import uvicorn


def main() -> None:
    # After a clean shutdown Uvicorn repeats the signal that stopped it, which would end the process
    # with an error code. Home Assistant then shows an app that was simply stopped as failed.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    uvicorn.run(
        "app.main:app",
        host=os.environ.get("HOST", "0.0.0.0"),
        port=int(os.environ.get("PORT", "8099")),
        access_log=False,
        proxy_headers=False,  # access is checked against the real peer address
        server_header=False,
        timeout_graceful_shutdown=5,
    )


if __name__ == "__main__":
    main()
