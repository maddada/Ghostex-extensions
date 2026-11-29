// The look settings a community theme may carry, and how each value must read.
//
// Ghostex checks the same list again before it shows or applies a theme (gxserver,
// server/src/theme/community_rules.rs), and leaves out any theme it cannot read, so this file and
// that one change together. A theme is colours and a few look choices: nothing here can name a
// file, a font, a size or anything outside Settings > Themes.

/** Theme colours, set as `dark.<colour>` or `light.<colour>`. */
export const THEME_COLOURS = [
  'border',
  'divider',
  'text',
  'mutedText',
  'accent',
  'link',
  'surface',
  'control',
  'menu',
  'selection',
  'hover',
  'focusRing',
  'userMessage',
  'chatBox',
  'codeBlock',
  'success',
  'warning',
  'danger',
];

const COLOUR_PRESETS = [
  'gray',
  'slate',
  'midnight',
  'blue',
  'indigo',
  'teal',
  'green',
  'forest',
  'olive',
  'amber',
  'orange',
  'red',
  'rose',
  'pink',
  'purple',
  'custom',
];
// The Animated backgrounds a theme may name ("video" needs a file on the computer).
const LIVE_STYLES = ['aurora', 'ink', 'drift', 'nebula', 'silk', 'bokeh', 'waves', 'mesh'];

// Window colours a theme may not use as they are: the ones Ghostex's removed built-in presets
// wrote. Every Ghostex (computer and phone) takes "Custom with exactly this colour" to mean
// "still on a removed preset" and puts that appearance back to Default, so a theme with one would
// undo itself. Change the colour by one step (#181921 to #181922); nobody can see the difference.
export const RESERVED_WINDOW_COLOURS = new Set([
  '#002934', '#121d20', '#141c21', '#161414', '#171820', '#171a23', '#171b23', '#181921',
  '#181924', '#181a22', '#181a23', '#191a22', '#1a1a1a', '#1a1a22', '#1a1b22', '#1c1c2c',
  '#1d1d26', '#202234', '#222538', '#222639', '#262626', '#262834', '#2b3339', '#2c323e',
  '#2e3244', '#d7d8df', '#e6e4d6', '#eaecf2', '#eee6a6', '#efecde', '#f8f3e5', '#faecb4',
  '#fcf3da', '#fdfaeb', '#fffae4',
]);

const number = (min, max) => ({ type: 'number', min, max });
const choice = (...values) => ({ type: 'choice', values });
const colour = { type: 'colour' };
// The window colour of a Custom dark or light mode.
const windowColour = { type: 'colour', notReserved: true };
// A terminal palette is one of the names Settings > Themes lists; Ghostex checks it against its own list.
const palette = { type: 'name', maxLength: 80 };
// One of Ghostex's own artworks by id, or none. A theme's own artwork is its `artwork` file instead.
const builtInArtwork = { type: 'name', maxLength: 40, pattern: /^[a-z0-9-]+$/ };

/** Settings a theme of either mode may set. */
const SHARED = {
  themeSidebarContrast: number(-100, 100),
  themeWorkAreaContrast: number(-100, 100),
  windowArtDim: number(0, 90),
  windowArtBlur: number(0, 40),
  windowArtStyle: choice('picture', 'ascii', 'dither'),
  windowArtMonochrome: { type: 'boolean' },
  windowGlass: choice('auto', 'frosted', 'opaque'),
  windowGlassSource: choice('desktopAndWindows', 'wallpaper', 'live'),
  windowGlassLiveSpeed: number(0, 4),
  windowGlassLiveBrightness: number(0, 100),
  sessionChatTheme: choice('app', 'system', 'light', 'dark'),
  terminalColorScheme: choice('app', 'system', 'light', 'dark'),
  terminalBackgroundMode: choice('pure', 'theme', 'custom'),
  workspaceBackgroundColor: { type: 'colour', allowEmpty: true },
  terminalBackgroundOpacity: number(0, 100),
};

/** Settings only a dark theme may set. */
const DARK = {
  darkThemePreset: choice('black', ...COLOUR_PRESETS),
  customSidebarTitlebarBackgroundTintColor: windowColour,
  customSidebarTitlebarBackgroundDarknessPercent: number(85, 100),
  windowArt: builtInArtwork,
  windowGlassLiveStyleDark: choice(...LIVE_STYLES),
  windowGlassSidebarOpacityDark: number(0, 100),
  windowGlassWorkAreaTintDark: number(0, 100),
  terminalGhosttyTheme: palette,
};

/** Settings only a light theme may set. */
const LIGHT = {
  lightThemePreset: choice('white', ...COLOUR_PRESETS),
  customSidebarTitlebarLightBackgroundTintColor: windowColour,
  customSidebarTitlebarLightBackgroundLightnessPercent: number(80, 100),
  windowArtLight: builtInArtwork,
  windowGlassLiveStyleLight: choice(...LIVE_STYLES),
  windowGlassSidebarOpacityLight: number(0, 100),
  windowGlassWorkAreaTintLight: number(0, 100),
  terminalGhosttyLightTheme: palette,
};

/** The most settings one theme may carry. */
export const MAX_SETTINGS = 80;

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;
// A theme colour: an opacity of the text colour (6%), a step off the window colour (base+4%,
// base-10%, base+4%/80%), a colour (#7dd3fc, or #7dd3fc80 with its opacity), or default.
const THEME_COLOUR_VALUE =
  /^(default|\d{1,3}(\.\d+)?%|base[+-]\d{1,3}(\.\d+)?%(\/\d{1,3}(\.\d+)?%)?|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/;

/** The rule for `key` in a theme of `mode`, or a sentence saying why the key is refused. */
function ruleFor(key, mode) {
  const dot = key.indexOf('.');
  if (dot !== -1) {
    const appearance = key.slice(0, dot);
    const role = key.slice(dot + 1);
    if (appearance !== 'dark' && appearance !== 'light') return `${key} is not a setting a theme may carry`;
    if (!THEME_COLOURS.includes(role)) return `${key}: "${role}" is not a theme colour`;
    if (appearance !== mode) return `${key}: a ${mode} theme sets ${mode}.<colour> only`;
    return { type: 'themeColour' };
  }
  if (key in SHARED) return SHARED[key];
  const own = mode === 'dark' ? DARK : LIGHT;
  const other = mode === 'dark' ? LIGHT : DARK;
  if (key in own) return own[key];
  if (key in other) return `${key} belongs to ${mode === 'dark' ? 'light' : 'dark'} mode, and this is a ${mode} theme`;
  return `${key} is not a setting a theme may carry`;
}

/**
 * Checks a theme's settings (`{ key: "value" }`, every value written as text the way
 * `ghostex theme set key=value` takes it). Returns the problems; none means it reads.
 */
export function validateThemeSettings(settings, mode) {
  const errors = [];
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
    return ['settings must be an object of key: "value" pairs'];
  }
  const keys = Object.keys(settings);
  if (keys.length === 0) errors.push('settings is empty');
  if (keys.length > MAX_SETTINGS) errors.push(`settings holds more than ${MAX_SETTINGS} entries`);
  for (const key of keys) {
    const value = settings[key];
    if (typeof value !== 'string') {
      errors.push(`${key}: write the value as text ("${String(value)}")`);
      continue;
    }
    const rule = ruleFor(key, mode);
    if (typeof rule === 'string') {
      errors.push(rule);
      continue;
    }
    const text = value.trim();
    switch (rule.type) {
      case 'themeColour':
        if (!THEME_COLOUR_VALUE.test(text)) errors.push(`${key}: "${value}" is not a theme colour value`);
        break;
      case 'colour':
        if (!(rule.allowEmpty && text === '') && !HEX_COLOUR.test(text)) {
          errors.push(`${key}: "${value}" is not a colour like #1a1b23`);
        } else if (rule.notReserved && RESERVED_WINDOW_COLOURS.has(text.toLowerCase())) {
          errors.push(`${key}: "${value}" is a removed preset's colour, which Ghostex resets to Default; change it by one step`);
        }
        break;
      case 'number': {
        const parsed = Number(text);
        if (text === '' || !Number.isFinite(parsed) || parsed < rule.min || parsed > rule.max) {
          errors.push(`${key}: "${value}" must be a number from ${rule.min} to ${rule.max}`);
        }
        break;
      }
      case 'boolean':
        if (text !== 'true' && text !== 'false') errors.push(`${key}: "${value}" must be true or false`);
        break;
      case 'choice':
        if (!rule.values.includes(text)) errors.push(`${key}: "${value}" must be one of ${rule.values.join(', ')}`);
        break;
      case 'name':
        if (text === '' || text.length > rule.maxLength || /[\u0000-\u001f]/.test(text) || (rule.pattern && !rule.pattern.test(text))) {
          errors.push(`${key}: "${value}" is not a name Ghostex lists`);
        }
        break;
      default:
        errors.push(`${key} has no rule`);
    }
  }
  return errors;
}

/** `key=value` lines (a "Community theme" issue's Values box) as a settings object. */
export function parseSettingsLines(text) {
  const settings = {};
  const errors = [];
  for (const [index, raw] of String(text).split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('```')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) {
      errors.push(`line ${index + 1}: "${line}" is not key=value`);
      continue;
    }
    const key = line.slice(0, equals).trim();
    if (key in settings) errors.push(`line ${index + 1}: ${key} is set twice`);
    settings[key] = line.slice(equals + 1).trim();
  }
  return { settings, errors };
}
