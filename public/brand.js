// Símbolo desenhado a partir da identidade da marca: folículo, folhas e círculo.
const ART = `
  <path d="M41 104A102 102 0 0 1 158 31M178 38A102 102 0 0 1 239 116" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/>
  <path fill-rule="evenodd" d="M192 2C150 48 143 100 143 146C143 168 160 178 160 199A21 21 0 0 1 118 199C118 178 132 168 133 146C135 92 150 42 192 2ZM139 177C136 186 129 191 129 200A10 10 0 0 0 149 200C149 191 142 186 139 177Z" fill="currentColor"/>
  <g fill="currentColor"><circle cx="122" cy="108" r="3"/><circle cx="118" cy="122" r="3"/><circle cx="115" cy="136" r="3"/><circle cx="111" cy="150" r="3"/><circle cx="106" cy="163" r="3"/><circle cx="99" cy="175" r="3"/><circle cx="166" cy="90" r="3"/><circle cx="164" cy="105" r="3"/><circle cx="162" cy="120" r="3"/><circle cx="161" cy="135" r="3"/><circle cx="162" cy="150" r="3"/><circle cx="165" cy="164" r="3"/><circle cx="171" cy="176" r="3"/></g>
  <path fill="currentColor" d="M10 114C54 130 79 168 78 226C75 192 55 156 26 130C46 160 62 192 68 222C30 202 8 164 10 114ZM268 116C230 128 206 160 206 214C212 180 230 152 252 134C236 160 224 186 218 208C250 192 268 160 268 116ZM86 178C108 194 116 218 110 240C104 220 98 206 90 194C94 212 98 226 101 238C82 226 76 202 86 178ZM196 160C178 178 172 204 178 232C182 212 186 198 192 186C190 204 188 218 185 230C202 216 208 186 196 160ZM280 194C244 190 214 206 198 238C216 222 234 210 254 204C236 216 220 228 208 240C240 238 266 222 280 194Z"/>
  <path fill="currentColor" d="M44 216C70 268 184 282 226 232C184 264 96 258 44 216Z"/>`;
let n = 0;
/** progress: 0 a 1 preenche o símbolo de baixo para cima. */
export function symbol(progress = 1) {
  const id = `fill${n++}`;
  return `<svg class="symbol" viewBox="0 0 290 268" aria-hidden="true" style="--grow:${progress}">
    <clipPath id="${id}"><rect class="symbol-rise" width="290" height="268"/></clipPath>
    <g class="symbol-base">${ART}</g><g class="symbol-ink" clip-path="url(#${id})">${ART}</g></svg>`;
}
