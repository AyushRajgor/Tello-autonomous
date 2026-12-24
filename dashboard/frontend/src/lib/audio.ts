import captureUrl from "./capture-worklet.js?url&no-inline";

export type AudioFrameHandler = (frame: ArrayBuffer) => void;

const TARGET_SAMPLE_RATE = 16000;

export function downsampleBuffer(
  buffer: Float32Array,
  inputSampleRate: number,
  outputSampleRate = TARGET_SAMPLE_RATE
): Float32Array {
  if (inputSampleRate === outputSampleRate) {
    return buffer;
  }
  if (inputSampleRate < outputSampleRate) {
    return buffer;
  }

  const ratio = inputSampleRate / outputSampleRate;
  const outputLength = Math.round(buffer.length / ratio);
  const output = new Float32Array(outputLength);

  for (let index = 0; index < outputLength; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.min(Math.floor((index + 1) * ratio), buffer.length);
    let sum = 0;
    let samples = 0;

    for (let sourceIndex = start; sourceIndex < end; sourceIndex += 1) {
      sum += buffer[sourceIndex] ?? 0;
      samples += 1;
    }

    output[index] = samples > 0 ? sum / samples : 0;
  }

  return output;
}

export function floatTo16BitPcm(buffer: Float32Array): Int16Array {
  const output = new Int16Array(buffer.length);

  for (let index = 0; index < buffer.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, buffer[index] ?? 0));
    output[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }

  return output;
}

// One instance per press. A cancelled permission prompt must never start a
// later turn, even if the user has already reconnected to another socket.
export class PushToTalkAudio {
  private context?: AudioContext;
  private stream?: MediaStream;
  private source?: MediaStreamAudioSourceNode;
  private worklet?: AudioWorkletNode;
  private fallback?: ScriptProcessorNode;
  private finishFlush?: () => void;
  private stopping?: Promise<void>;

  async start(onFrame: AudioFrameHandler, onInterrupted: () => void) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone access requires HTTPS or localhost.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true, autoGainControl: true }
    });
    if (this.stopping) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    try {
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      const context = new AudioContextCtor({ latencyHint: "interactive" });
      this.context = context;
      const source = context.createMediaStreamSource(stream);
      this.source = source;
      const emit = (input: Float32Array) => {
        const pcm = floatTo16BitPcm(downsampleBuffer(input, context.sampleRate));
        if (pcm.length) onFrame(pcm.buffer as ArrayBuffer);
      };
      if (context.audioWorklet && typeof AudioWorkletNode !== "undefined") {
        try {
          await context.audioWorklet.addModule(captureUrl);
          if (this.stopping) return;
          this.worklet = new AudioWorkletNode(context, "mic-capture");
        } catch {
          // Some browsers expose the API but block worklet module loading.
        }
      }
      if (this.stopping) return;
      if (this.worklet) {
        this.worklet.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
          if (data === null) this.finishFlush?.();
          else emit(data);
        };
        this.worklet.onprocessorerror = onInterrupted;
        source.connect(this.worklet);
        this.worklet.connect(context.destination);
      } else {
        const fallback = context.createScriptProcessor(512, 1, 1);
        this.fallback = fallback;
        fallback.onaudioprocess = (event) => emit(event.inputBuffer.getChannelData(0));
        source.connect(fallback);
        fallback.connect(context.destination);
      }
      stream.getTracks().forEach((track) => { track.onended = onInterrupted; });
      if (context.state === "suspended") await context.resume();
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  stop() {
    return this.stopping ??= this.close();
  }

  private async close() {
    this.stream?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    this.source?.disconnect();
    if (this.fallback) {
      this.fallback.onaudioprocess = null;
      this.fallback.disconnect();
    }
    const node = this.worklet;
    if (node) {
      node.onprocessorerror = null;
      // Do not block a turn indefinitely on a suspended or failed renderer.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 75);
        this.finishFlush = () => { clearTimeout(timer); resolve(); };
        node.port.postMessage("flush");
      });
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    // Audio has been delivered. Device teardown can run behind audio_end.
    if (this.context && this.context.state !== "closed") void this.context.close().catch(() => {});
  }
}

declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}
