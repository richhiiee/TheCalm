// AirPlay's native input uses 44.1 kHz interleaved stereo PCM. Group render
// quanta into ~23 ms blocks so the audio thread never waits on native I/O.
class TabAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Int16Array(2048);
    this.offset = 0;
  }

  process(inputs, outputs) {
    const channels = inputs[0];
    const length = outputs[0][0].length;
    for (let i = 0; i < length; i++) {
      const left = channels[0]?.[i] ?? 0;
      const right = channels[1]?.[i] ?? left;
      this.block[this.offset++] = Math.round(Math.max(-1, Math.min(1, left)) * 32767);
      this.block[this.offset++] = Math.round(Math.max(-1, Math.min(1, right)) * 32767);
      if (this.offset === this.block.length) {
        const start = (currentFrame + i + 1 - this.block.length / 2) / sampleRate;
        this.port.postMessage({ start, data: this.block.buffer }, [this.block.buffer]);
        this.block = new Int16Array(2048);
        this.offset = 0;
      }
    }
    // Leave the local output silent while the TV plays the tab's sound.
    return true;
  }
}
registerProcessor("calmskip-pcm", TabAudio);
