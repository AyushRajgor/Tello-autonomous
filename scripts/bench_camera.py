"""Compare one and two consumers of the same synthetic drone frame, offline.

Run with python -m scripts.bench_camera at the repository root. Times include
RGB validation, resize, color conversion, JPEG and base64. They exclude camera,
decoder, network transfer and model inference.
"""
import statistics
import time
from types import SimpleNamespace

import numpy as np

from core.toolkit import TelloToolkit, _encode_frame_as_jpeg_b64
from voice.gemini_live import LiveAgent, _encode_frame_for_live


def main():
    rng = np.random.default_rng(1234)
    reader = SimpleNamespace(frame=None)
    toolkit = TelloToolkit(tello=SimpleNamespace(get_frame_read=lambda: reader))
    toolkit.state.is_streaming = True
    agent = LiveAgent(toolkit, push_to_talk=True)
    samples = {label: [] for label in (
        "Uncached pair", "First read", "Repeat read", "Cached pair", "Two-pass Live", "Direct Live"
    )}

    for i in range(105):
        reader.frame = rng.integers(0, 256, size=(720, 960, 3), dtype=np.uint8)
        start = time.perf_counter_ns()
        for _ in range(2):
            if not reader.frame.any():
                raise ValueError("Unexpected blank test frame")
            expected = _encode_frame_as_jpeg_b64(reader.frame, input_rgb=True)
        uncached = time.perf_counter_ns()
        first = toolkit.get_frame()
        middle = time.perf_counter_ns()
        second = toolkit.get_frame()
        end = time.perf_counter_ns()
        assert first["image_base64"] == second["image_base64"] == expected
        # Each Live measurement starts with a fresh array, so neither
        # benefits from a preceding dashboard read.
        reader.frame = reader.frame.copy()
        before = time.perf_counter_ns()
        legacy = _encode_frame_for_live(toolkit.get_frame()["image_base64"])
        old_end = time.perf_counter_ns()
        reader.frame = reader.frame.copy()
        now = time.perf_counter_ns()
        direct = agent._capture_frame_jpeg()
        new_end = time.perf_counter_ns()
        assert legacy and direct
        if i >= 5:
            samples["Uncached pair"].append(uncached - start)
            samples["First read"].append(middle - uncached)
            samples["Repeat read"].append(end - middle)
            samples["Cached pair"].append(end - uncached)
            samples["Two-pass Live"].append(old_end - before)
            samples["Direct Live"].append(new_end - now)

    for name, ns in samples.items():
        print(f"{name:14} median {statistics.median(ns) / 1e6:.3f} ms, p95 {sorted(ns)[94] / 1e6:.3f} ms")


if __name__ == "__main__":
    main()
