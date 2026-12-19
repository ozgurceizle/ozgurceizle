/**
 * Web oynatıcının tek Web Audio zinciri. Bir `<video>` öğesi Web Audio'ya
 * yalnızca bir kez bağlanabildiği (`createMediaElementSource`) için bütün ses
 * işlemleri bu zincirde durur; kapalı olan halka nötr değerlerle geçirgen kalır:
 *
 *   kaynak → analiz → ses dengeleme → gece modu (EQ + sıkıştırıcı)
 *          → mono → sol/sağ denge → gecikme → yükseltici → sınırlayıcı → çıkış
 */

export interface AudioEffects {
  /** Kaynaklar arası seviye farkını yumuşatır (Ayarlar → Ses dengeleme). */
  normalize: boolean;
  /** Konuşma frekanslarını öne çıkarır, patlamaları bastırır. */
  night: boolean;
  /** Ses gecikmesi (saniye, 0–1). */
  delay: number;
  mono: boolean;
  /** -1 yalnız sol, 0 orta, 1 yalnız sağ. */
  balance: number;
  /** 1 = %100, 3 = %300. */
  boost: number;
}

export const NEUTRAL_EFFECTS: AudioEffects = { normalize: false, night: false, delay: 0, mono: false, balance: 0, boost: 1 };

/** Zincir kurulmadan ses doğrudan çıkar; ancak bir etki açıksa kurmaya değer. */
export function needsGraph(effects: AudioEffects): boolean {
  return effects.normalize || effects.night || effects.delay > 0 || effects.mono || effects.balance !== 0 || effects.boost > 1;
}

const MAX_DELAY = 1;

export class AudioGraph {
  readonly ctx: AudioContext;
  readonly analyser: AnalyserNode;
  private readonly normalizer: DynamicsCompressorNode;
  private readonly makeup: GainNode;
  private readonly lowCut: BiquadFilterNode;
  private readonly speech: BiquadFilterNode;
  private readonly nightCompressor: DynamicsCompressorNode;
  private readonly downmix: GainNode;
  private readonly left: GainNode;
  private readonly right: GainNode;
  private readonly delayNode: DelayNode;
  private readonly booster: GainNode;
  private readonly limiter: DynamicsCompressorNode;

  constructor(readonly video: HTMLVideoElement) {
    const ctx = new AudioContext();
    this.ctx = ctx;
    try {
      // Analiz düğümü yolun üstünde: ses ondan geçerek çıkışa gider (çekilmesi garanti).
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0;

      this.normalizer = ctx.createDynamicsCompressor();
      this.normalizer.knee.value = 24;
      this.normalizer.attack.value = 0.005;
      this.normalizer.release.value = 0.25;
      this.makeup = ctx.createGain();

      // Gece modu: bas gürültüsü azalır, 1–4 kHz (konuşma) öne çıkar, ani sesler sıkışır.
      this.lowCut = ctx.createBiquadFilter();
      this.lowCut.type = 'lowshelf';
      this.lowCut.frequency.value = 150;
      this.speech = ctx.createBiquadFilter();
      this.speech.type = 'peaking';
      this.speech.frequency.value = 2200;
      this.speech.Q.value = 0.8;
      this.nightCompressor = ctx.createDynamicsCompressor();
      this.nightCompressor.knee.value = 12;
      this.nightCompressor.attack.value = 0.003;
      this.nightCompressor.release.value = 0.3;

      // Mono: kanal sayısı 1'e sabitlenince giriş tek kanala indirilir.
      this.downmix = ctx.createGain();
      this.downmix.channelCountMode = 'explicit';
      this.downmix.channelInterpretation = 'speakers';
      // Denge: önce iki kanala aç (mono kaynak iki yana eşit gelsin), sonra kanal başına kazanç.
      const upmix = ctx.createGain();
      upmix.channelCount = 2;
      upmix.channelCountMode = 'explicit';
      upmix.channelInterpretation = 'speakers';
      const splitter = ctx.createChannelSplitter(2);
      this.left = ctx.createGain();
      this.right = ctx.createGain();
      const merger = ctx.createChannelMerger(2);

      this.delayNode = ctx.createDelay(MAX_DELAY);
      this.booster = ctx.createGain();
      // Yükseltilmiş sesin kırpılmaması için tavan.
      this.limiter = ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -1;
      this.limiter.knee.value = 0;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.1;

      this.analyser.connect(this.normalizer);
      this.normalizer.connect(this.makeup);
      this.makeup.connect(this.lowCut);
      this.lowCut.connect(this.speech);
      this.speech.connect(this.nightCompressor);
      this.nightCompressor.connect(this.downmix);
      this.downmix.connect(upmix);
      upmix.connect(splitter);
      splitter.connect(this.left, 0);
      splitter.connect(this.right, 1);
      this.left.connect(merger, 0, 0);
      this.right.connect(merger, 0, 1);
      merger.connect(this.delayNode);
      this.delayNode.connect(this.booster);
      this.booster.connect(this.limiter);
      this.limiter.connect(ctx.destination);
      // Bind only after the full chain is ready. A video can be bound only once.
      ctx.createMediaElementSource(video).connect(this.analyser);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  apply(effects: AudioEffects): void {
    const at = this.ctx.currentTime;
    const set = (param: AudioParam, value: number) => param.setTargetAtTime(value, at, 0.03);

    // Sıkıştırıcının oranı 1 olunca etkisizdir.
    this.normalizer.threshold.value = effects.normalize ? -28 : 0;
    this.normalizer.ratio.value = effects.normalize ? 6 : 1;
    set(this.makeup.gain, effects.normalize ? 1.6 : 1);

    set(this.lowCut.gain, effects.night ? -8 : 0);
    set(this.speech.gain, effects.night ? 6 : 0);
    this.nightCompressor.threshold.value = effects.night ? -30 : 0;
    this.nightCompressor.ratio.value = effects.night ? 8 : 1;

    this.downmix.channelCount = effects.mono ? 1 : 2;
    const balance = Math.min(1, Math.max(-1, effects.balance));
    set(this.left.gain, Math.min(1, 1 - balance));
    set(this.right.gain, Math.min(1, 1 + balance));

    set(this.delayNode.delayTime, Math.min(MAX_DELAY, Math.max(0, effects.delay)));

    const boost = Math.min(3, Math.max(1, effects.boost));
    // Gece modu sıkıştırdığı için kaybolan seviyeyi biraz geri ver.
    set(this.booster.gain, boost * (effects.night ? 1.4 : 1));
    const limiting = boost > 1 || effects.night;
    this.limiter.ratio.value = limiting ? 20 : 1;
  }

  resume(): void {
    if (this.ctx.state !== 'running' && this.ctx.state !== 'closed') void this.ctx.resume().catch(() => {});
  }

  close(): void {
    void this.ctx.close().catch(() => {});
  }
}
