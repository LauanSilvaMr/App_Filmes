import type { AudioDspSettings, LuminaAudioPreset } from '../shared/types';

export function getAudioPreset(preset: LuminaAudioPreset): AudioDspSettings {
  const base: AudioDspSettings = {
    preset,
    normalize: false,
    dialogueBoost: 0,
    bass: 0,
    mid: 0,
    treble: 0,
    balance: 0,
    dynamicRangeCompression: false,
  };

  switch (preset) {
    case 'cinema':
      return { ...base, normalize: true, dialogueBoost: 25, bass: 4, mid: 1, treble: 2, dynamicRangeCompression: false };
    case 'dialogue':
      return { ...base, normalize: true, dialogueBoost: 75, bass: -2, mid: 4, treble: 2, dynamicRangeCompression: true };
    case 'night':
      return { ...base, normalize: true, dialogueBoost: 55, bass: -4, mid: 2, treble: -1, dynamicRangeCompression: true };
    case 'headphones':
      return { ...base, normalize: true, dialogueBoost: 20, bass: 2, mid: 0, treble: 3, dynamicRangeCompression: false };
    case 'tv':
      return { ...base, normalize: true, dialogueBoost: 45, bass: 1, mid: 3, treble: 2, dynamicRangeCompression: true };
    case 'laptop':
      return { ...base, normalize: true, dialogueBoost: 50, bass: 2, mid: 3, treble: 4, dynamicRangeCompression: true };
    case 'music':
      return { ...base, normalize: false, dialogueBoost: 0, bass: 3, mid: -1, treble: 3, dynamicRangeCompression: false };
    default:
      return base;
  }
}

/**
 * Lumina Audio Engine — Real Web Audio API DSP graph:
 * MediaElementAudioSourceNode -> Bass(120Hz) -> Mid(1200Hz) -> Dialogue(2800Hz) -> Treble(8000Hz)
 * -> DynamicsCompressorNode -> StereoPannerNode -> AudioContext.destination.
 *
 * IMPORTANT CORS SAFETY: Browsers silence MediaElementAudioSourceNode on cross-origin videos without
 * Access-Control-Allow-Origin. We therefore ONLY attach the Web Audio graph when the stream is same-origin
 * or CORS-compatible (blob:, /api/, or video.crossOrigin === 'anonymous'), keeping native audio 100% safe otherwise.
 */
export class LuminaAudioEngine {
  private ctx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private bassFilter: BiquadFilterNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private dialogueFilter: BiquadFilterNode | null = null;
  private trebleFilter: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private panner: StereoPannerNode | null = null;
  private attachedVideo: HTMLVideoElement | null = null;
  public active = false;
  public corsRestricted = false;

  attach(video: HTMLVideoElement, streamUrl: string): boolean {
    const isSameOrigin =
      streamUrl.startsWith('/') ||
      streamUrl.startsWith('blob:') ||
      (typeof window !== 'undefined' && streamUrl.startsWith(window.location.origin));
    const canAttachSafely = isSameOrigin || Boolean(video.crossOrigin);

    if (!canAttachSafely) {
      this.corsRestricted = true;
      this.active = false;
      return false;
    }

    this.corsRestricted = false;
    if (this.attachedVideo === video && this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      this.active = true;
      return true;
    }

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return false;

      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(video);

      const bass = ctx.createBiquadFilter();
      bass.type = 'lowshelf';
      bass.frequency.value = 120;

      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1200;
      mid.Q.value = 1.0;

      const dialogue = ctx.createBiquadFilter();
      dialogue.type = 'peaking';
      dialogue.frequency.value = 2800;
      dialogue.Q.value = 1.4;

      const treble = ctx.createBiquadFilter();
      treble.type = 'highshelf';
      treble.frequency.value = 8000;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 24;
      comp.ratio.value = 1;
      comp.attack.value = 0.005;
      comp.release.value = 0.25;

      const panner = ctx.createStereoPanner();
      panner.pan.value = 0;

      source
        .connect(bass)
        .connect(mid)
        .connect(dialogue)
        .connect(treble)
        .connect(comp)
        .connect(panner)
        .connect(ctx.destination);

      this.ctx = ctx;
      this.sourceNode = source;
      this.bassFilter = bass;
      this.midFilter = mid;
      this.dialogueFilter = dialogue;
      this.trebleFilter = treble;
      this.compressor = comp;
      this.panner = panner;
      this.attachedVideo = video;
      this.active = true;
      return true;
    } catch {
      this.active = false;
      return false;
    }
  }

  applySettings(settings: AudioDspSettings): void {
    if (!this.active || !this.ctx) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    const now = this.ctx.currentTime;
    if (this.bassFilter) this.bassFilter.gain.setTargetAtTime(settings.bass, now, 0.04);
    if (this.midFilter) this.midFilter.gain.setTargetAtTime(settings.mid, now, 0.04);
    if (this.dialogueFilter) {
      const dGain = (settings.dialogueBoost / 100) * 8;
      this.dialogueFilter.gain.setTargetAtTime(dGain, now, 0.04);
    }
    if (this.trebleFilter) this.trebleFilter.gain.setTargetAtTime(settings.treble, now, 0.04);

    if (this.compressor) {
      const enabled = settings.normalize || settings.dynamicRangeCompression;
      this.compressor.threshold.setTargetAtTime(settings.dynamicRangeCompression ? -26 : enabled ? -18 : -6, now, 0.05);
      this.compressor.ratio.setTargetAtTime(settings.dynamicRangeCompression ? 6 : enabled ? 2.5 : 1, now, 0.05);
    }

    if (this.panner) {
      this.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, settings.balance)), now, 0.04);
    }
  }

  destroy(): void {
    try {
      this.sourceNode?.disconnect();
      void this.ctx?.close();
    } catch {
      // ignore
    }
    this.ctx = null;
    this.sourceNode = null;
    this.attachedVideo = null;
    this.active = false;
  }
}
