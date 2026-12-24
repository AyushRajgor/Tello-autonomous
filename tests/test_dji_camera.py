"""Decoder contract tests using no network sockets or physical hardware."""
import threading
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest

import core.toolkit as module
from core.toolkit import TelloToolkit


@pytest.fixture
def camera():
    reader = SimpleNamespace(frame=np.full((8, 12, 3), 160, dtype=np.uint8))
    tello = Mock()
    tello.get_frame_read.return_value = reader
    toolkit = TelloToolkit(tello=tello)
    toolkit.state.is_streaming = True
    return toolkit, reader


def test_concurrent_reads_share_startup_and_encode(camera, monkeypatch):
    toolkit, _ = camera
    reading = threading.Event()
    resume = threading.Event()
    encode = Mock(wraps=module._encode_frame_as_jpeg_b64)
    monkeypatch.setattr(module, "_encode_frame_as_jpeg_b64", encode)

    def open_reader():
        reading.set()
        assert resume.wait(2)
        return toolkit.tello.get_frame_read.return_value

    toolkit.tello.get_frame_read.side_effect = open_reader
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(toolkit.get_frame)
        assert reading.wait(2)
        second = pool.submit(toolkit.get_frame)
        try:
            assert not toolkit.command_in_progress()
        finally:
            resume.set()
    assert first.result()["success"]
    assert first.result() == second.result()
    assert first.result() is not second.result()
    toolkit.tello.get_frame_read.assert_called_once_with()
    assert encode.call_count == 1


def test_unchanged_decoder_expires_and_recovers_even_for_static_scene(camera, monkeypatch):
    toolkit, reader = camera
    clock = Mock(return_value=0.0)
    monkeypatch.setattr(module, "time", SimpleNamespace(monotonic=clock))
    original = toolkit.get_frame()
    assert original["success"]
    clock.return_value = 0.8
    assert toolkit.get_frame() == original
    clock.return_value = 1.1
    failure = toolkit.get_frame()
    assert not failure["success"] and "stalled" in failure["error"]
    # Array replacement means a new decode, even if every pixel is equal.
    reader.frame = reader.frame.copy()
    assert toolkit.get_frame() == original


def test_new_black_frame_or_none_never_reuses_old_image(camera):
    toolkit, reader = camera
    assert toolkit.get_frame()["success"]
    for bad_frame in (np.zeros_like(reader.frame), None):
        reader.frame = bad_frame
        result = toolkit.get_frame()
        assert not result["success"]
        assert "image_base64" not in result


def test_stream_restart_discards_reader_and_cached_jpeg(camera):
    toolkit, reader = camera
    assert toolkit.get_frame()["success"]
    assert toolkit.stream_off()["success"]
    assert not toolkit.get_frame()["success"]
    assert toolkit._last_frame_b64 is None
    assert toolkit._last_frame is None
    new_reader = SimpleNamespace(frame=np.zeros_like(reader.frame))
    toolkit.tello.get_frame_read.return_value = new_reader
    assert toolkit.stream_on()["success"]
    assert not toolkit.get_frame()["success"]
    assert toolkit.tello.get_frame_read.call_count == 2


def test_installed_sdk_publishes_new_arrays_for_identical_decodes(monkeypatch):
    # A change to in-place updates would invalidate the identity cache. Drive
    # the real library's synchronous decoder loop without opening UDP.
    import av
    from djitellopy.tello import BackgroundFrameRead

    stream = Mock()
    monkeypatch.setattr(av, "open", Mock(return_value=stream))
    reader = BackgroundFrameRead(None, "unused")
    assert not reader.frame.any()
    rgb = np.full((8, 12, 3), [10, 25, 32], dtype=np.uint8)
    stream.decode.return_value = [av.VideoFrame.from_ndarray(rgb, format="rgb24")]
    reader.update_frame()
    first = reader.frame
    assert reader.frame is first
    assert np.array_equal(first, rgb)
    reader.update_frame()
    assert reader.frame is not first
    assert np.array_equal(reader.frame, first)


def test_live_encodes_from_drone_rgb_preserving_aspect_ratio_and_bounds(camera, monkeypatch):
    import cv2

    from config import LIVE
    from voice.gemini_live import LiveAgent

    toolkit, reader = camera
    agent = LiveAgent(toolkit, push_to_talk=True)
    first = toolkit.get_frame()
    reader.frame = np.full((720, 960, 3), [253, 0, 0], dtype=np.uint8)
    with monkeypatch.context() as patch:
        patch.setattr(module, "_encode_frame_as_jpeg_b64", Mock(side_effect=AssertionError))
        jpeg = agent._capture_frame_jpeg()
    image = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
    assert image.shape[:2] == (LIVE["video_max_side"] * 3 // 4, LIVE["video_max_side"])
    blue, green, red = image[0, 0]
    assert red > 200 and blue < 80 and green < 80
    assert toolkit.get_frame()["image_base64"] != first["image_base64"]


def test_live_skips_stalled_video(camera):
    import asyncio

    from voice.gemini_live import LiveAgent

    toolkit, reader = camera
    agent = LiveAgent(toolkit, push_to_talk=True)
    toolkit.get_frame()
    toolkit._frame_seen_at -= 2
    agent._session = Mock()
    assert not asyncio.run(agent._push_frame(wait=False))
    agent._session.send_realtime_input.assert_not_called()
