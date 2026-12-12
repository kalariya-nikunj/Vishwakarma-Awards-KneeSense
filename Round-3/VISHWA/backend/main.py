"""Entry point to start the local KneeSense Python FastAPI + Bleak BLE backend."""

from __future__ import annotations

import os
import uvicorn


def main() -> None:
    host = os.environ.get("KNEESENSE_BLE_HOST", "127.0.0.1")
    port = int(os.environ.get("KNEESENSE_BLE_PORT", "8001"))
    uvicorn.run("kneesense_ble.app:app", host=host, port=port, reload=False)


if __name__ == "__main__":
    main()
