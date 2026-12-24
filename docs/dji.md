# Tello transport and camera audit

## Library choice

The project uses [DJITelloPy](https://github.com/damiafuentes/DJITelloPy), a community wrapper for the Tello SDK. As checked on 2026-12-24, [PyPI](https://pypi.org/project/djitellopy/2.5.0/) still lists 2.5.0, released 2023-06-09. The [latest upstream commit found](https://github.com/damiafuentes/DJITelloPy/commit/cecf71f5045ba5dc76b8cf85fb3fc8d144519b7a) is a documentation edit dated 2025-01-27. Upstream added a [stop helper](https://github.com/damiafuentes/DJITelloPy/commit/5ca3b98d3df1b21dd8b2201006884fc01c98634b) after the packaged release. TelloAI already sends the raw stop command. Firmware support still needs a physical test.

Keep 2.5.0 pinned until a replacement has been tested against the drone. The integration depends on the response queue, state dictionary replacement and frame object identity. Review those behaviors before upgrading, including when changing PyAV. The offline checks here used PyAV 19.1.0.

## Where the time goes

The installed 2.5.0 source in `djitellopy/tello.py` shows three different waits.

- `send_command_with_return` polls an arrival-ordered UDP response list every 100 ms. A reply can sit for roughly a poll interval before the caller notices it, in addition to actual maneuver and radio time. The SDK also sleeps for the *elapsed* time when commands arrive less than 100 ms apart. This cannot guarantee a full 100 ms interval.
- Operator interrupts use `send_command_without_return` and skip that polling loop. Keep the command lock, stop epoch, reply draining, settle waits and sensor confirmation. Shortening those could associate a delayed reply with the wrong maneuver. Keep one attempt for movement commands to prevent duplicate motion.
- `BackgroundFrameRead` opens the stream with a five-second initial timeout. Two clients could start competing readers. The toolkit now serializes reader creation and shutdown separately from flight commands, and reads only the latest RGB array without a frame queue.

An eventual transport replacement should first demonstrate equal behavior under lost, delayed and reordered replies. Record command issue, reply receipt, observed completion and operator interrupt timestamps separately on hardware before deciding whether replacing the SDK is worth the risk.

## Camera work

The pinned decoder publishes a new RGB array on every decode, even for a stationary scene. Dashboard clients now share one base64 JPEG per array. A repeated array is rejected one second after its first observation. All-black startup placeholders and missing frames also fail. This detects a stalled decoder during polling. It cannot establish the true sensor timestamp of an unseen frame after an idle interval.

Live now encodes directly from the decoder's RGB image at the configured quality and maximum side length, preserving the camera aspect ratio. With a 960 × 720 input, this yields 640 × 480 instead of passing through a 720 × 480 dashboard JPEG and a second lossy resize to 640 × 427. The existing 1 FPS Live cap stays in place. Webcam and simulator behavior is unchanged.

## Reproduce offline

From the repository root, with the project environment active, run

```sh
python -m pytest tests/test_dji_camera.py tests/test_toolkit.py tests/test_safety_core.py -q
python -m scripts.bench_camera
```

One cloud run used 100 seeded 960 × 720 RGB noise arrays after five warmups. The paired reads ask for the same decoder output twice. The Live comparison starts each method with a fresh array.

| Local preparation | Previous median | Updated median | Previous p95 | Updated p95 |
|---|---:|---:|---:|---:|
| Two dashboard reads | 10.148 ms | 5.079 ms | 18.195 ms | 9.773 ms |
| One Live JPEG | 17.774 ms | 4.111 ms | 23.786 ms | 7.802 ms |

A single dashboard consumer reading a fresh frame every time sees little benefit from caching. The synthetic timings exclude the camera, decoder, radio, network and Gemini. Real image complexity and CPU load affect encoding cost. Before flight, check color and framing with the drone grounded, then check that stopping the video stream removes the picture and restarting it restores new frames.
