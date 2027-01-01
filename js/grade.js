// Colour grading. Layers add up: stage profile + preset + the player's sliders.
const ZERO = { temp: 0, tint: 0, contrast: 0, sat: 0, vib: 0, shadows: 0, highlights: 0, lift: 0, gamma: 0 };
// One profile per stage, in STAGES order: sunny morning, golden hour, night.
const PROFILES = [
  { temp: .08, contrast: .14, vib: .12, highlights: -.08, shadows: .04 },
  { temp: .18, tint: .04, contrast: .18, vib: .08, highlights: -.1, shadows: .06 },
  { temp: -.12, contrast: .08, sat: -.04, shadows: .08, highlights: -.14, lift: .006 }
];
export const PRESETS = {
  natural: {},
  cinematic: { contrast: .18, sat: -.06, vib: .08, highlights: -.08, shadows: .03 },
  vibrant: { contrast: .08, sat: .08, vib: .22 },
  moody: { temp: -.08, contrast: .16, sat: -.18, gamma: -.06, highlights: -.1, shadows: .05 },
  sunset: { temp: .3, tint: .06, contrast: .1, vib: .1 },
  night: { temp: -.3, contrast: .08, sat: -.08, shadows: .06 }
};

export function gradeFor(stage, s) {
  const out = { ...ZERO };
  for (const layer of [PROFILES[stage] || {}, PRESETS[s.preset] || {}]) for (const k in layer) out[k] += layer[k];
  out.temp += s.temp; out.tint += s.tint; out.shadows += s.shadows; out.highlights += s.highlights;
  out.contrast += s.contrast - 1;
  out.sat += s.saturation;
  out.gamma += 1;
  return out;
}
