// People Playground WebGL port: master reverb + soft limiter for Unity's Web Audio output.
//
// Unity WebGL plays sounds through the browser's Web Audio API and ignores AudioReverbFilter / AudioReverbZone, but the game
// relies on them: the camera listener has a reverb whose dry level fades out (to -50 dB) as you zoom out, and every map has a
// reverb zone with its own room character. Without them everything sounds dry, bright and harsh.
// This file puts a reverb in front of the real destination. The game drives it each frame (WebAudioReverb_Set in
// Assets/Plugins/WebGL/WebAudioReverb.jslib) with the same numbers the original filter used (millibels, like Unity).
//
// Unity creates its AudioContext and connects every channel to context.destination; the prototype getter is replaced so
// that destination is the input of the effect chain. Any failure falls back to the plain destination.
(function () {
  var AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) { return; }
  var proto = (window.BaseAudioContext && window.BaseAudioContext.prototype) || AC.prototype;
  var desc = Object.getOwnPropertyDescriptor(proto, 'destination') || Object.getOwnPropertyDescriptor(AC.prototype, 'destination');
  if (!desc || typeof desc.get !== 'function') { return; }
  var realGet = desc.get;

  // Until the game says otherwise (menus) the sound stays dry.
  var DEFAULTS = { dryMb: 0, wetMb: -10000, decay: 2.81, decayHF: 0.14, roomHF: -1000 };

  // Impulse response of a dark room: noise with an exponential decay whose high frequencies die faster (decayHF = Unity's
  // DecayHFRatio) and a 21 ms pre-delay. Normalised to unit energy so a wet gain of 1 means "as loud as the dry sound".
  function makeImpulse(ctx, decay, decayHF) {
    var sr = ctx.sampleRate;
    decay = Math.max(0.2, Math.min(decay, 10));
    decayHF = Math.max(0.1, Math.min(decayHF, 2));
    var len = Math.max(Math.floor(sr * Math.min(decay * 1.15 + 0.1, 11)), 256);
    var buf = ctx.createBuffer(2, len, sr);
    var pre = Math.floor(0.021 * sr);
    var energy = 0;
    // High-frequency decay: the low-pass cutoff falls from ~9 kHz to a floor; the lower decayHF is, the faster it falls.
    var hfTime = Math.max(0.05, Math.min(decay * decayHF, decay) * 0.35);
    var floorHz = 300 + 900 * Math.min(decayHF, 1);
    for (var c = 0; c < 2; c++) {
      var d = buf.getChannelData(c);
      var lp = 0;
      var seed = (0x9E3779B9 ^ (c * 7919 + 17)) >>> 0;
      for (var i = pre; i < len; i++) {
        var t = (i - pre) / sr;
        seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0;
        var n = (seed / 4294967296) * 2 - 1;
        var env = Math.exp(-6.9078 * t / decay);
        var fc = 9000 * Math.exp(-t / hfTime) + floorHz;
        var a = Math.exp(-2 * Math.PI * fc / sr);
        lp = a * lp + (1 - a) * n;
        var fade = t < 0.004 ? t / 0.004 : 1;
        var v = lp * env * fade;
        d[i] = v;
        energy += v * v;
      }
    }
    var scale = 1 / Math.sqrt(Math.max(energy / 2, 1e-12));
    for (var k = 0; k < 2; k++) {
      var dd = buf.getChannelData(k);
      for (var j = 0; j < len; j++) { dd[j] *= scale; }
    }
    return buf;
  }

  // Soft limiter: identity up to 80 % of full scale, smooth saturation above. Input is halved first so peaks of two stacked
  // full-scale sounds (amplitude up to 2) fit the WaveShaper's [-1, 1] domain; the curve doubles it back.
  function makeSoftClipCurve() {
    var n = 4097, curve = new Float32Array(n), knee = 0.8;
    for (var i = 0; i < n; i++) {
      var x = ((i / (n - 1)) * 2 - 1) * 2;
      var ax = Math.abs(x);
      var y = ax <= knee ? ax : knee + (1 - knee) * Math.tanh((ax - knee) / (1 - knee));
      curve[i] = x < 0 ? -y : y;
    }
    return curve;
  }

  function build(ctx, destination) {
    var input = ctx.createGain();
    var pre = ctx.createGain(); pre.gain.value = 0.5;
    var shaper = ctx.createWaveShaper(); shaper.curve = makeSoftClipCurve();
    try { shaper.oversample = '2x'; } catch (e) { }
    var dry = ctx.createGain();
    var send = ctx.createGain();
    var wetHF = ctx.createBiquadFilter(); wetHF.type = 'highshelf'; wetHF.frequency.value = 5000;
    var wet = ctx.createGain(); wet.gain.value = 0;
    var mix = ctx.createGain();

    var convs = [ctx.createConvolver(), ctx.createConvolver()];
    var gains = [ctx.createGain(), ctx.createGain()];
    for (var i = 0; i < 2; i++) {
      convs[i].normalize = false;
      send.connect(convs[i]); convs[i].connect(gains[i]); gains[i].connect(wetHF);
      gains[i].gain.value = 0;
    }
    wetHF.connect(wet); wet.connect(mix);
    input.connect(dry); dry.connect(mix);
    input.connect(send);
    mix.connect(pre); pre.connect(shaper); shaper.connect(destination);

    var st = { ctx: ctx, input: input, dry: dry, wet: wet, wetHF: wetHF, convs: convs, gains: gains, active: -1, key: '', cur: null };
    apply(st, { dryMb: DEFAULTS.dryMb, wetMb: DEFAULTS.wetMb, decay: DEFAULTS.decay, decayHF: DEFAULTS.decayHF, roomHF: DEFAULTS.roomHF }, true);
    return st;
  }

  function apply(st, p, force) {
    var ctx = st.ctx, now = ctx.currentTime;
    var dryG = Math.pow(10, Math.max(-10000, Math.min(0, p.dryMb)) / 2000);
    var wetG = Math.pow(10, Math.max(-10000, Math.min(2000, p.wetMb)) / 2000);
    st.dry.gain.setTargetAtTime(dryG, now, 0.04);
    st.wet.gain.setTargetAtTime(wetG, now, 0.04);
    // RoomHF: how much the reverb loses at the HF reference (5 kHz).
    st.wetHF.gain.setTargetAtTime(Math.max(-30, Math.min(0, p.roomHF / 100)), now, 0.1);
    // Rebuild the impulse response only when the room character really changes (rounded so it does not churn).
    var decay = Math.round(p.decay * 10) / 10, decayHF = Math.round(p.decayHF * 20) / 20;
    var key = decay + '/' + decayHF;
    if (force || key !== st.key) {
      st.key = key;
      var prev = st.active;
      var next = prev < 0 ? 0 : 1 - prev;
      st.convs[next].buffer = makeImpulse(ctx, decay, decayHF);
      if (prev >= 0) { st.gains[prev].gain.setTargetAtTime(0, now, 0.08); }
      st.gains[next].gain.setTargetAtTime(1, now, 0.08);
      st.active = next;
      if (prev >= 0) {
        // Release the faded-out impulse response so only one convolver costs CPU.
        setTimeout(function () { if (st.active !== prev) { try { st.convs[prev].buffer = null; } catch (e) { } } }, 900);
      }
    }
    st.cur = p;
  }

  var chains = new WeakMap();
  var liveCtx = null;
  var pending = null;
  function chainFor(ctx) {
    var st = chains.get(ctx);
    if (!st) {
      st = build(ctx, realGet.call(ctx));
      chains.set(ctx, st);
      if (pending) { apply(st, pending, false); }
    }
    return st;
  }

  Object.defineProperty(proto, 'destination', {
    configurable: true,
    enumerable: desc.enumerable,
    get: function () {
      try {
        if (!(this instanceof AC)) { return realGet.call(this); }   // offline contexts keep their own destination
        liveCtx = this;
        return chainFor(this).input;
      } catch (e) { return realGet.call(this); }
    }
  });

  // Escape hatch: open the game with ?reverb=off to keep the sound dry (the soft limiter stays on).
  var reverbOff = false;
  try { reverbOff = /[?&]reverb=off\b/i.test(window.location.search); } catch (e) { }

  // Called by the game every frame. Levels are Unity millibels, decay is seconds, decayHF a ratio.
  window.PPAudio = {
    set: function (dryMb, wetMb, decay, decayHF, roomHF) {
      var p = { dryMb: +dryMb, wetMb: +wetMb, decay: +decay || DEFAULTS.decay, decayHF: +decayHF || DEFAULTS.decayHF, roomHF: +roomHF };
      if (reverbOff) { p.dryMb = 0; p.wetMb = -10000; }
      if (!isFinite(p.dryMb)) { p.dryMb = 0; }
      if (!isFinite(p.wetMb)) { p.wetMb = -10000; }
      if (!isFinite(p.roomHF)) { p.roomHF = DEFAULTS.roomHF; }
      pending = p;
      if (liveCtx) { try { apply(chainFor(liveCtx), p, false); } catch (e) { } }
    },
    // Test/diagnostic helpers.
    state: function () { var st = liveCtx && chains.get(liveCtx); return st ? { key: st.key, cur: st.cur, active: st.active, ctxState: liveCtx.state, sampleRate: liveCtx.sampleRate } : null; },
    _build: build, _apply: apply, _makeImpulse: makeImpulse
  };
})();
