/* Leafio themes. A theme is DATA, never CSS: a preset id from a fixed list plus an optional #rrggbb accent.
   The page maps it to CSS custom properties through the CSSOM, so no style string from the database is ever parsed.
   Pure (no DOM) so it is unit-tested. */
export const PRESETS = {
  default:  { label: 'Leafio (default)', vars: {} },
  midnight: { label: 'Midnight', vars: { '--bg-0': '#04060D', '--bg-1': '#080B16', '--bg-2': '#0D1222', '--bg-3': '#131A30', '--bg-4': '#1A2340', '--amber': '#6E9BFF', '--amber-2': '#4F7FE0' } },
  forest:   { label: 'Forest', vars: { '--bg-0': '#060B08', '--bg-1': '#0A120D', '--bg-2': '#0F1A13', '--bg-3': '#15231A', '--bg-4': '#1C2E22', '--amber': '#6FCF97', '--amber-2': '#4FB37A' } },
  plum:     { label: 'Plum', vars: { '--bg-0': '#0C060C', '--bg-1': '#130A14', '--bg-2': '#1B0F1D', '--bg-3': '#251428', '--bg-4': '#301A34', '--amber': '#E58BD0', '--amber-2': '#C86BB4' } },
  contrast: { label: 'High contrast', vars: { '--bg-0': '#000000', '--bg-1': '#000000', '--bg-2': '#0A0A0A', '--bg-3': '#141414', '--bg-4': '#1E1E1E',
              '--text': '#FFFFFF', '--text-2': '#E6E6E6', '--text-3': '#BDBDBD', '--hair': 'rgba(255,255,255,0.35)', '--hair-2': 'rgba(255,255,255,0.55)', '--amber': '#FFD54A', '--amber-2': '#FFB300' } }
};
export const PRESET_IDS = Object.keys(PRESETS);
export const ALL_VARS = [...new Set([...Object.values(PRESETS).flatMap(p => Object.keys(p.vars)), '--amber', '--amber-2'])];

const HEX = /^#[0-9a-fA-F]{6}$/;
export const accentOk = c => typeof c === 'string' && HEX.test(c);

const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
export function luminance(hex) {
  const [r, g, b] = rgb(hex).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
export function shade(hex, f) {                       // f in [-1, 1]: negative darkens, positive lightens
  const c = rgb(hex).map(v => Math.max(0, Math.min(255, Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f))));
  return '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
}

/** {preset, accent} (+ forced for the global theme) or null. Anything else is dropped. */
export function cleanTheme(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
  const preset = (typeof t.preset === 'string' && Object.prototype.hasOwnProperty.call(PRESETS, t.preset)) ? t.preset : null;
  const accent = accentOk(t.accent) ? t.accent.toLowerCase() : null;
  if ((!preset || preset === 'default') && !accent) return null;
  const out = { preset: preset || 'default', accent };
  if (t.forced === true) out.forced = true;
  return out;
}
/** The owner's `forced` theme wins; otherwise your own choice; otherwise the owner's default; otherwise the built-in look. */
export function effectiveTheme(globalT, selfT) {
  const g = cleanTheme(globalT), s = cleanTheme(selfT);
  if (g && g.forced) return g;
  return s || g || { preset: 'default', accent: null };
}
/** CSS custom properties to set. An accent that would be unreadable on the preset's background (contrast < 3:1) is ignored. */
export function themeVars(t) {
  const vars = { ...(PRESETS[t.preset] ? PRESETS[t.preset].vars : {}) };
  const bg = vars['--bg-0'] || '#07080C';
  if (t.accent && contrast(t.accent, bg) >= 3) { vars['--amber'] = t.accent; vars['--amber-2'] = shade(t.accent, -0.15); }
  return vars;
}

/* Global thread background (owner-wide, set with `create-user.js theme bg <id>`). The database holds only the id; the
   gradients below are constants in this file, so no CSS ever comes from stored data. */
export const BACKGROUNDS = {
  dusk:   { label: 'Dusk',   css: 'linear-gradient(180deg, rgba(60,40,90,0.35), rgba(10,10,20,0) 70%)' },
  aurora: { label: 'Aurora', css: 'radial-gradient(ellipse at 20% 0%, rgba(60,200,150,0.22), transparent 60%), radial-gradient(ellipse at 90% 10%, rgba(90,120,255,0.20), transparent 55%)' },
  ember:  { label: 'Ember',  css: 'linear-gradient(0deg, rgba(255,120,40,0.20), rgba(0,0,0,0) 65%)' },
  grid:   { label: 'Grid',   css: 'linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px)' }
};
export const BACKGROUND_IDS = Object.keys(BACKGROUNDS);
/** the background id from the owner's config/theme document, or null */
export function cleanBg(t) {
  return (t && typeof t === 'object' && typeof t.bg === 'string' && Object.prototype.hasOwnProperty.call(BACKGROUNDS, t.bg)) ? t.bg : null;
}
