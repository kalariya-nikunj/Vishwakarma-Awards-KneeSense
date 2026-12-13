"""Set the API key in a running local workstation without a browser request or a key file."""

import asyncio
import os
import socket
import stat
import sys
from pathlib import Path

SOCKET_NAME = "ai-control.sock"


def valid_key(data):
    return 1 <= len(data) <= 4096 and all(32 < b < 127 for b in data)


async def listen(home, set_key):
    path = home / SOCKET_NAME
    if not hasattr(socket, "AF_UNIX") or len(os.fsencode(path)) >= 104:
        return None
    # The caller holds the exclusive lock for this private workstation.
    if path.exists() and stat.S_ISSOCK(path.stat().st_mode):
        path.unlink()

    async def receive(reader, writer):
        try:
            line = await asyncio.wait_for(reader.readline(), timeout=3)
            key = line.removesuffix(b"\n")
            if line.endswith(b"\n") and valid_key(key):
                set_key(key.decode("ascii"))
                writer.write(b"OK\n")
                await writer.drain()
        except (ValueError, TimeoutError, OSError):
            pass
        finally:
            writer.close()
            await writer.wait_closed()

    try:
        server = await asyncio.start_unix_server(receive, path=path, limit=4098)
        os.chmod(path, 0o600)
        return server
    except OSError:
        # Even a filesystem that disallows Unix sockets can launch with an environment key.
        return None


def notify_running(home, value):
    path = home / SOCKET_NAME
    if not path.exists():
        return 3
    info = path.lstat()
    if (
        not stat.S_ISSOCK(info.st_mode)
        or info.st_uid != os.getuid()
        or info.st_mode & 0o077
    ):
        return 2
    data = value.encode("utf-8")
    if not valid_key(data):
        return 2
    try:
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(3)
            client.connect(str(path))
            client.sendall(data + b"\n")
            with client.makefile("rb") as reply:
                return 0 if reply.readline(4) == b"OK\n" else 2
    except (ConnectionRefusedError, FileNotFoundError):
        return 3
    except OSError:
        return 2


if __name__ == "__main__":
    root = (
        Path(
            os.environ.get("KNEESENSE_HOME")
            or Path.home() / ".local/share/kneesense-round3"
        )
        .expanduser()
        .resolve()
    )
    sys.exit(notify_running(root, os.environ.get("OPENAI_API_KEY", "")))
