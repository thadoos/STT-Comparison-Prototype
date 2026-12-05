const TARGET_RATE = 16000;

export async function resampleTo16k(pcm: Float32Array, fromRate: number): Promise<Float32Array> {
  if (fromRate === TARGET_RATE) return pcm;
  const length = Math.max(1, Math.ceil((pcm.length * TARGET_RATE) / fromRate));
  const ctx = new OfflineAudioContext(1, length, TARGET_RATE);
  const buffer = ctx.createBuffer(1, Math.max(1, pcm.length), fromRate);
  buffer.copyToChannel(new Float32Array(pcm), 0);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start();
  const rendered = await ctx.startRendering();
  return rendered.getChannelData(0).slice();
}
