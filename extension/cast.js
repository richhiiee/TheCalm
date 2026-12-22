/* Offscreen, extension-owned document. No desktop or microphone fallback. */
(() => {
  "use strict";
  const port = chrome.runtime.connect({ name: "calmskip-tab" });
  const micros = () => Math.round((performance.timeOrigin + performance.now()) * 1000);
  let closed = false, started = false, outstanding = 0, lastDrain = 0;
  let stream, reader, audio, processor, encoder;

  function finish(code) {
    if (closed) return;
    closed = true;
    if (processor) processor.port.close();
    for (const track of stream?.getTracks() || []) track.stop();
    reader?.cancel().catch(() => {});
    if (encoder && encoder.state !== "closed") encoder.close();
    audio?.close().catch(() => {});
    if (code) {
      try { port.postMessage({ type: "error", code }); } catch { /* Worker already gone. */ }
    }
  }

  function packet(type, at, bytes) {
    if (closed) return;
    if (outstanding >= 18 || (outstanding && performance.now() - lastDrain > 2500)) {
      finish("overload");
      return;
    }
    // Chrome native messaging carries JSON. Bound the number of in-flight
    // chunks and convert in small slices to avoid argument stack overflow.
    let binary = "";
    for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
    if (!outstanding++) lastDrain = performance.now();
    try { port.postMessage({ type, at, data: btoa(binary) }); }
    catch { finish(); }
  }

  async function startAudio() {
    audio = new AudioContext({ sampleRate: 44100, latencyHint: "interactive" });
    await audio.audioWorklet.addModule("pcm.js");
    if (closed) return;
    if (audio.sampleRate !== 44100 || !stream.getAudioTracks().length) throw new Error("Audio unavailable");
    const source = audio.createMediaStreamSource(stream);
    processor = new AudioWorkletNode(audio, "calmskip-pcm", { channelCount: 2, channelCountMode: "explicit", outputChannelCount: [2] });
    processor.onprocessorerror = () => finish("audio");
    processor.port.onmessage = ({ data }) => {
      const at = micros() - Math.round(1000000 * (audio.currentTime - data.start));
      packet("audio", at, new Uint8Array(data.data));
    };
    source.connect(processor).connect(audio.destination);
    await audio.resume();
  }

  async function start({ streamId, width, height, audio: withAudio }) {
    const mandatory = { chromeMediaSource: "tab", chromeMediaSourceId: streamId };
    stream = await navigator.mediaDevices.getUserMedia({
      video: { mandatory: { ...mandatory, maxWidth: width, maxHeight: height, maxFrameRate: 30 } },
      audio: withAudio ? { mandatory } : false,
    });
    if (closed) { for (const track of stream.getTracks()) track.stop(); return; }
    for (const track of stream.getTracks()) track.addEventListener("ended", () => finish("capture"), { once: true });
    if (!globalThis.VideoEncoder || !globalThis.MediaStreamTrackProcessor) return finish("codec");
    const config = {
      codec: "avc1.420029", width, height, framerate: 30, latencyMode: "realtime",
      bitrate: width > 1280 ? 6000000 : 3600000, avc: { format: "annexb" },
    };
    if (!(await VideoEncoder.isConfigSupported(config)).supported) return finish("codec");
    if (closed) return;
    encoder = new VideoEncoder({
      output(chunk) {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        packet("video", chunk.timestamp, bytes);
      },
      error() { finish("codec"); },
    });
    encoder.configure(config);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { alpha: false });
    reader = new MediaStreamTrackProcessor({ track: stream.getVideoTracks()[0], maxBufferSize: 2 }).readable.getReader();
    if (withAudio) {
      try { await startAudio(); } catch { return finish("audio"); }
    }
    let lastKey = 0;
    while (!closed) {
      const { value: frame, done } = await reader.read();
      if (done) break;
      try {
        if (closed || outstanding >= 12 || encoder.encodeQueueSize > 2) continue;
        const at = micros();
        const scale = Math.min(width / frame.displayWidth, height / frame.displayHeight);
        const w = Math.round(frame.displayWidth * scale), h = Math.round(frame.displayHeight * scale);
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(frame, (width - w) / 2, (height - h) / 2, w, h);
        const picture = new VideoFrame(canvas, { timestamp: at });
        const keyFrame = at - lastKey >= 1000000;
        try { encoder.encode(picture, { keyFrame }); } finally { picture.close(); }
        if (keyFrame) lastKey = at;
      } finally { frame.close(); }
    }
    finish("capture");
  }

  port.onDisconnect.addListener(() => finish());
  port.onMessage.addListener(msg => {
    if (msg?.type === "drain") {
      outstanding = Math.max(0, outstanding - 1);
      lastDrain = performance.now();
    } else if (msg?.type === "start" && !started) {
      started = true;
      start(msg).catch(() => finish("capture"));
    }
  });
})();
