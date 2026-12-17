// STUB sound (replaced by the audio builder). Same API, silent.
export class Sound {
  constructor() { this.volume = 0.7; this.muted = false; this.ctx = null; }
  unlock() {}
  handle() {}
  setVolume(v) { this.volume = v; }
  setMuted(m) { this.muted = m; }
}
