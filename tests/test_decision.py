"""Exercise Decision 2 through the installed SDK, with no external requests."""

import asyncio
import json
import re

import httpx
import pytest

from core.toolkit import TelloToolkit
from vision import decision

FRAME = TelloToolkit(simulate=True).get_frame()["image_base64"]


def answer(p):
    return {"type": "noul", "noul": p, "confidence": max(p, 1 - p)}


@pytest.fixture
def run_check(monkeypatch):
    def run(payload, *, image=FRAME, status=200, delay=0):
        requests = []

        async def respond(request):
            requests.append(request)
            await asyncio.sleep(delay)
            return httpx.Response(status, json=payload)

        async def scenario():
            async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
                with decision._make_client("offline-test-key", httpx_async_client=transport) as client:
                    monkeypatch.setattr(decision, "client", client)
                    async with client.aio:
                        return await decision.check_frame(image)

        return asyncio.run(scenario()), requests

    return run


def test_one_beta_request_with_two_independent_checks(run_check):
    text, requests = run_check({"answers": {"visible": answer(0.99), "obstruction": answer(0.84)}})
    request, = requests
    assert request.method == "POST"
    assert request.url.path == "/v1beta/decisions"
    body = json.loads(request.content)
    assert body["model"] == "gemini-decision-2"
    assert body["input"] == [{"type": "image", "data": FRAME, "mime_type": "image/jpeg", "resolution": "low"}]
    assert {k: q["type"] for k, q in body["questions"].items()} == {"visible": "noul", "obstruction": "noul"}
    assert "possible obstruction" in text
    assert re.search(r"\(\d+ ms\)$", text)


@pytest.mark.parametrize("visible,obstruction,expected", [
    (0.7, 0.01, "obstruction uncertain"),
    (0.1, 0.9, "possible obstruction"),
    (0.99, 0.4, "obstruction uncertain"),
    (1, 0, "no obvious obstruction in this frame"),
])
def test_advisory_wording(run_check, visible, obstruction, expected):
    text, _ = run_check({"answers": {"visible": answer(visible), "obstruction": answer(obstruction)}})
    assert expected in text
    assert "Verify visually" in text


@pytest.mark.parametrize("answers", [
    None, {}, {"visible": answer(1)},
    {"visible": answer(1), "obstruction": answer(-0.01)},
    {"visible": answer(1), "obstruction": {"type": "noul", "noul": 0, "confidence": 0.4}},
])
def test_invalid_results_never_claim_visibility(run_check, answers):
    text, _ = run_check({"answers": answers})
    assert "Obstruction unknown" in text


def test_no_retry_on_service_error(run_check):
    text, requests = run_check({"error": {"message": "sensitive details"}}, status=503)
    assert len(requests) == 1
    assert "Obstruction unknown" in text
    assert "sensitive" not in text


def test_overdue_check_cancelled(run_check, monkeypatch):
    monkeypatch.setattr(decision, "_TIMEOUT_S", 0.05)
    text, _ = run_check({}, delay=1)
    assert "timed out" in text


def test_bad_frame_and_missing_key_do_not_send(run_check, monkeypatch):
    text, requests = run_check({}, image="YWJj")
    assert not requests and "Invalid JPEG" in text
    monkeypatch.setattr(decision, "client", decision._make_client(""))
    assert "GEMINI_API_KEY" in asyncio.run(decision.check_frame(FRAME))
