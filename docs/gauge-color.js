// Colour for the power gauge and reservoir water, interpolated in OKLCH.
// Red is at the dangerous end, yellow halfway and green at the safe end.
const RED = [0.55, 0.21, 28]; // lightness, chroma, hue
const YELLOW = [0.74, 0.155, 82];
const GREEN = [0.56, 0.135, 152];

function mix(from, to, k) {
  const t = Math.min(1, Math.max(0, k));
  const [l, c, h] = from.map((v, i) => +(v + (to[i] - v) * t).toFixed(3));
  return `oklch(${l} ${c} ${h})`;
}

// Power usage: green at 80% and below, yellow at 91%, red at 95% and above.
export function powerColor(usagePercent) {
  if (usagePercent <= 80) return mix(GREEN, GREEN, 0);
  if (usagePercent <= 91) return mix(GREEN, YELLOW, (usagePercent - 80) / 11);
  if (usagePercent <= 95) return mix(YELLOW, RED, (usagePercent - 91) / 4);
  return mix(RED, RED, 0);
}

// Reservoir storage: red at 0%, yellow at 50%, green at 100%.
export function reservoirColor(percent) {
  if (percent <= 0) return mix(RED, RED, 0);
  if (percent <= 50) return mix(RED, YELLOW, percent / 50);
  if (percent <= 100) return mix(YELLOW, GREEN, (percent - 50) / 50);
  return mix(GREEN, GREEN, 0);
}
