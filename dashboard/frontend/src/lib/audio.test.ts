import { afterEach, describe, expect, it, vi } from "vitest";

import { downsampleBuffer, floatTo16BitPcm, PushToTalkAudio } from "./audio";

describe("browser audio helpers", () => {
  it("converts float samples to little-endian pcm16", () => {
    const pcm = floatTo16BitPcm(new Float32Array([-1, 0, 1]));
    const view = new DataView(pcm.buffer);

    expect(view.getInt16(0, true)).toBe(-32768);
    expect(view.getInt16(2, true)).toBe(0);
    expect(view.getInt16(4, true)).toBe(32767);
  });

  it("downsamples by averaging source windows", () => {
    const source = new Float32Array([1, 1, -1, -1]);
    const result = downsampleBuffer(source, 32000, 16000);

    expect(Array.from(result)).toEqual([1, -1]);
  });

  it("returns the original buffer when already at target sample rate", () => {
    const source = new Float32Array([0.25, -0.25]);

    expect(downsampleBuffer(source, 16000, 16000)).toBe(source);
  });
});

describe("push-to-talk capture", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function setup() {
    const track = { stop: vi.fn(), onended: null };
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [track] });
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const port = {
      onmessage: null as ((event: { data: Float32Array | null }) => void) | null,
      postMessage: vi.fn(),
      close: vi.fn()
    };
    class Node {
      connect = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal("AudioWorkletNode", class extends Node { port = port; });
    const addModule = vi.fn().mockResolvedValue(undefined);
    const createScriptProcessor = vi.fn().mockReturnValue(new Node());
    const close = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("AudioContext", class {
      audioWorklet = { addModule };
      createScriptProcessor = createScriptProcessor;
      createMediaStreamSource = () => new Node();
      sampleRate = 48000;
      close = close;
    });
    return { track, port, addModule, close, getUserMedia, createScriptProcessor };
  }

  it("flushes partial packets before resolving stop and closes the mic exactly once", async () => {
    const { track, port, close } = setup();
    const mic = new PushToTalkAudio();
    const lengths: number[] = [];
    await mic.start((frame) => lengths.push(frame.byteLength), vi.fn());
    port.onmessage?.({ data: new Float32Array(960) });
    const stopping = mic.stop();
    expect(port.postMessage).toHaveBeenCalledWith("flush");
    port.onmessage?.({ data: new Float32Array(192) });
    port.onmessage?.({ data: null });
    await stopping;
    await mic.stop();
    expect(lengths).toEqual([640, 128]);
    expect(port.onmessage).toBeNull();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("does not wait indefinitely for a dead worklet", async () => {
    vi.useFakeTimers();
    const { port } = setup();
    const mic = new PushToTalkAudio();
    await mic.start(vi.fn(), vi.fn());
    const stopping = mic.stop();
    await vi.advanceTimersByTimeAsync(75);
    await stopping;
    expect(port.close).toHaveBeenCalledOnce();
  });

  it("discards a permission grant that arrives after cancellation", async () => {
    const { track, addModule } = setup();
    const mic = new PushToTalkAudio();
    const starting = mic.start(vi.fn(), vi.fn());
    await mic.stop();
    await starting;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(addModule).not.toHaveBeenCalled();
  });

  it("falls back to a small capture buffer if the worklet cannot load", async () => {
    const { addModule, createScriptProcessor } = setup();
    addModule.mockRejectedValueOnce(new Error("blocked"));
    const mic = new PushToTalkAudio();
    await mic.start(vi.fn(), vi.fn());
    expect(createScriptProcessor).toHaveBeenCalledWith(512, 1, 1);
    await mic.stop();
  });

  it("closes the device if setup fails after the permission prompt", async () => {
    const { track } = setup();
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("unavailable"); } });
    const mic = new PushToTalkAudio();
    await expect(mic.start(vi.fn(), vi.fn())).rejects.toThrow("unavailable");
    expect(track.stop).toHaveBeenCalledOnce();
  });
});
