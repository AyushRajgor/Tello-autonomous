// Gather native-rate render quanta into 20 ms packets. Sending only the input
// to the page (leaving the output silent) avoids feeding the mic to speakers.
class MicCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate * 0.02);
    this.samples = new Float32Array(this.size);
    this.used = 0;
    this.finished = false;
    this.port.onmessage = () => {
      this.finished = true;
      if (this.used) this.port.postMessage(this.samples.slice(0, this.used));
      this.port.postMessage(null); // FIFO end marker after the final partial packet
    };
  }

  process(inputs) {
    if (this.finished) return false;
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (let offset = 0; offset < input.length;) {
      const count = Math.min(input.length - offset, this.size - this.used);
      this.samples.set(input.subarray(offset, offset + count), this.used);
      this.used += count;
      offset += count;
      if (this.used === this.size) {
        this.port.postMessage(this.samples, [this.samples.buffer]);
        this.samples = new Float32Array(this.size);
        this.used = 0;
      }
    }
    return true;
  }
}

registerProcessor("mic-capture", MicCapture);
