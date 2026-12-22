// Roda na linha de áudio do navegador: entrega o som do microfone em pedaços de cerca de 40 ms.
registerProcessor('captura', class extends AudioWorkletProcessor {
  constructor() { super(); this.size = Math.round(sampleRate * 0.04); this.block = new Float32Array(this.size); this.n = 0; }
  process([[channel]]) {
    if (channel) for (const v of channel) {
      this.block[this.n++] = v;
      if (this.n === this.size) { this.port.postMessage(this.block, [this.block.buffer]); this.block = new Float32Array(this.size); this.n = 0; }
    }
    return true;
  }
});
