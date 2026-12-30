// Runs inside the game's page. Hands a copy of the game's sound to recorder.js.
// Two things are never copied: the player's own microphone and the voices of other players.
(() => {
  const connect = AudioNode.prototype.connect;
  const disconnect = AudioNode.prototype.disconnect;
  const taps = new WeakMap(); // AudioContext -> GainNode that feeds the recording
  const microphones = new WeakSet();
  const open = new Set();

  function tap(ctx) {
    if (taps.has(ctx)) return taps.get(ctx);
    const gain = ctx.createGain();
    const out = ctx.createMediaStreamDestination();
    connect.call(gain, out);
    taps.set(ctx, gain);
    open.add(gain);
    // A media element is the one thing both script worlds can see.
    const carrier = document.createElement('audio');
    carrier.muted = true;
    carrier.srcObject = out.stream;
    document.documentElement.append(carrier);
    carrier.dispatchEvent(new CustomEvent('whole-hog-sound', { bubbles: true }));
    carrier.remove();
    return gain;
  }

  const isOutput = (node) =>
    node instanceof AudioDestinationNode && !(node.context instanceof OfflineAudioContext) && !microphones.has(node.context);

  AudioNode.prototype.connect = function (to, ...rest) {
    const result = connect.call(this, to, ...rest);
    try {
      if (isOutput(to)) connect.call(this, tap(to.context));
    } catch (e) { console.warn('Whole Hog Recorder: sound', e); }
    return result;
  };
  AudioNode.prototype.disconnect = function (...args) {
    const result = disconnect.apply(this, args);
    try {
      if (args[0] instanceof AudioNode && isOutput(args[0]) && taps.has(args[0].context)) disconnect.call(this, taps.get(args[0].context));
    } catch { /* was not connected */ }
    return result;
  };

  const fromStream = AudioContext.prototype.createMediaStreamSource;
  AudioContext.prototype.createMediaStreamSource = function (stream) {
    microphones.add(this);
    return fromStream.call(this, stream);
  };

  // The game decodes other players' voices with AudioDecoder and mixes them into its own sound, where they
  // cannot be taken out again. So the recording goes silent while somebody speaks and for 2 seconds after.
  if (window.AudioDecoder) {
    const decode = AudioDecoder.prototype.decode;
    let until = 0, timer = 0;
    const lift = () => {
      const left = until - performance.now();
      if (left > 0) { timer = setTimeout(lift, left); return; }
      timer = 0;
      for (const g of open) g.gain.setTargetAtTime(1, g.context.currentTime, 0.05);
    };
    AudioDecoder.prototype.decode = function (chunk) {
      until = performance.now() + 2000;
      if (!timer) {
        for (const g of open) { g.gain.cancelScheduledValues(0); g.gain.setValueAtTime(0, g.context.currentTime); }
        timer = setTimeout(lift, 2000);
      }
      return decode.call(this, chunk);
    };
  }
})();
