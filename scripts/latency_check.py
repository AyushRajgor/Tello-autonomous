"""Offline local latency probes. Run python -m scripts.latency_check."""
import asyncio
import statistics
import time
from types import SimpleNamespace

from fastapi.testclient import TestClient

import dashboard.server as server
from config import DASHBOARD
from core.toolkit import TelloToolkit
from voice.gemini_live import LiveAgent


async def release_ms(toolkit):
    async def send(**kwargs):
        pass

    agent = LiveAgent(toolkit, push_to_talk=True)
    agent._session = agent._activity_session = SimpleNamespace(send_realtime_input=send)
    agent._ptt_active = True
    start = time.perf_counter()
    await agent.end_user_turn(wait=True)
    return (time.perf_counter() - start) * 1000


def main():
    toolkit = TelloToolkit(tello=None, simulate=True)
    toolkit.connect()
    server.toolkit = toolkit
    server.use_live = False
    DASHBOARD["token"] = ""  # TestClient runs in process, no network listener.
    def slow_frame():
        time.sleep(0.12)
        return {"success": False}

    toolkit.get_frame = slow_frame
    samples = []
    with TestClient(server.app) as client:
        for _ in range(10):
            with client.websocket_connect("/ws") as ws:
                while ws.receive_json()["type"] != "mode":
                    pass
                ws.send_json({"type": "get_frame"})
                start = time.perf_counter()
                ws.send_json({"type": "operator", "action": "hover"})
                while (msg := ws.receive_json())["type"] != "operator_result":
                    pass
                assert msg["result"]["success"]
                samples.append((time.perf_counter() - start) * 1000)
            time.sleep(0.13)
    releases = [asyncio.run(release_ms(toolkit)) for _ in range(10)]
    for label, values in [("STOP ack behind 120 ms capture", samples), ("PTT release to fake session", releases)]:
        print(f"{label} (n=10) median {statistics.median(values):.2f} ms, max {max(values):.2f} ms")


if __name__ == "__main__":
    main()
