// Text colour for a temperature: dark blue at 13 °C and below, yellow halfway,
// red at 30 °C and above. Interpolated in OKLCH, so blue reaches yellow through
// green instead of grey. The yellow is a dark one to stay legible on white.
export const COLD_C = 13;
export const HOT_C = 30;

const COLD = [0.38, 0.15, 262]; // lightness, chroma, hue
const MID = [0.6, 0.123, 85];
const HOT = [0.55, 0.21, 28];

export function tempColor(celsius) {
  const t = Math.min(1, Math.max(0, (celsius - COLD_C) / (HOT_C - COLD_C))) * 2;
  const [from, to, k] = t < 1 ? [COLD, MID, t] : [MID, HOT, t - 1];
  const [l, c, h] = from.map((v, i) => +(v + (to[i] - v) * k).toFixed(3));
  return `oklch(${l} ${c} ${h})`;
}
