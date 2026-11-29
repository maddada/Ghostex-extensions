#!/usr/bin/env node

// Validates community themes: themes/<id>/ghostex-theme.json, its settings file and its pictures.
// No third-party dependencies. With no arguments it checks every theme under themes/.

import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { validateThemeSettings } from './theme-settings.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const themesRoot = join(repositoryRoot, 'themes');
export const THEME_MANIFEST = 'ghostex-theme.json';

// Picture limits, the same ones gxserver holds a catalog to (server/src/theme/community_fetch.rs):
// a card picture up to 128 KB, 1280 pixels a side and 1 megapixel (1280 by 720 fits); an artwork
// up to 2 MB, 4096 pixels a side and 12 megapixels (4096 by 2304 fits). A small file can declare a
// huge picture, and the app decodes what it is handed, so the pixels are checked, not only the bytes.
export const PICTURE_LIMITS = {
  preview: { bytes: 128 * 1024, side: 1280, pixels: 1_000_000 },
  artwork: { bytes: 2 * 1024 * 1024, side: 4096, pixels: 12_000_000 },
};
/** The most themes the catalog may hold; gxserver reads no more. */
export const MAX_THEMES = 300;
const MAX_SETTINGS_BYTES = 64 * 1024;
const PICTURE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(webp|png|jpg|jpeg)$/i;

const MANIFEST_FIELDS = new Set([
  '$schema',
  'name',
  'kind',
  'title',
  'description',
  'author',
  'version',
  'categories',
  'credits',
  'theme',
]);
const THEME_FIELDS = new Set(['mode', 'settings', 'artwork', 'preview']);
const THEME_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function text(value, at, maximum, errors, { required = true } = {}) {
  if (value === undefined && !required) return;
  if (typeof value !== 'string' || value.trim().length === 0) {
    errors.push(`${at} must be a non-empty string`);
  } else if (value.length > maximum) {
    errors.push(`${at} must be ${maximum} characters or fewer`);
  } else if (/[\u0000-\u001f]/.test(value)) {
    errors.push(`${at} must be one line`);
  }
}

/**
 * The width and height a WebP, PNG or JPEG file declares, or null when `bytes` are none of them.
 * Reads the header only, the way a decoder sizes its buffers.
 */
export function pictureSize(bytes) {
  // PNG: signature, then the IHDR chunk.
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a) {
    if (bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  // JPEG: walk the segments to the first start-of-frame.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (frame) return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        at += 2;
        continue;
      }
      at += 2 + bytes.readUInt16BE(at + 2);
    }
    return null;
  }
  // WebP: RIFF....WEBP, then a VP8 (lossy), VP8L (lossless) or VP8X (extended) chunk.
  if (bytes.length >= 30 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    const kind = bytes.toString('latin1', 12, 16);
    if (kind === 'VP8 ') {
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    }
    if (kind === 'VP8L') {
      if (bytes[20] !== 0x2f) return null;
      const bits = bytes.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8X') {
      return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
    }
  }
  return null;
}

/** Why `path` is not a picture within `limits`, or null when it is. */
function pictureProblem(path, limits) {
  const size = pictureSize(readFileSync(path));
  if (!size) return 'must be a WebP, PNG or JPEG picture';
  const { width, height } = size;
  if (width < 1 || height < 1 || Math.max(width, height) > limits.side || width * height > limits.pixels) {
    return `is ${width} by ${height} pixels; the most is ${limits.side} a side and ${limits.pixels.toLocaleString('en')} pixels in all`;
  }
  return null;
}

/** The picture `relativePath` names in `themeDir`, checked against `limits`, or null with the reason in `errors`. */
function pictureInside(themeDir, relativePath, at, limits, errors) {
  if (typeof relativePath === 'string' && !PICTURE_NAME.test(relativePath)) {
    errors.push(`${at} ${relativePath} must be a plain file name ending in .webp, .png, .jpg or .jpeg`);
    return null;
  }
  const path = fileInside(themeDir, relativePath, at, limits.bytes, errors);
  if (!path) return null;
  const problem = pictureProblem(path, limits);
  if (problem) {
    errors.push(`${at} ${relativePath} ${problem}`);
    return null;
  }
  return path;
}

/** The file `relativePath` names inside `themeDir`, or null with the reason in `errors`. */
function fileInside(themeDir, relativePath, at, maximumBytes, errors) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    errors.push(`${at} must name a file in the theme folder`);
    return null;
  }
  const path = resolve(themeDir, relativePath);
  if (!path.startsWith(`${themeDir}${sep}`)) {
    errors.push(`${at} must stay inside the theme folder`);
    return null;
  }
  if (!existsSync(path)) {
    errors.push(`${at} ${relativePath} does not exist`);
    return null;
  }
  const stat = lstatSync(path);
  if (!stat.isFile()) {
    errors.push(`${at} ${relativePath} must be a plain file`);
    return null;
  }
  if (stat.size > maximumBytes) {
    errors.push(`${at} ${relativePath} is larger than ${maximumBytes} bytes`);
    return null;
  }
  return path;
}

/**
 * Checks one theme folder. Returns `{ errors, manifest, settings, previewPath, artworkPath }`;
 * the last four are only complete when `errors` is empty.
 */
export function validateThemeFolder(themeDir) {
  const errors = [];
  const folderName = basename(themeDir);
  const manifestPath = join(themeDir, THEME_MANIFEST);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    return { errors: [`${manifestPath}: ${error.message}`] };
  }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { errors: [`${manifestPath}: must be an object`] };
  }
  for (const key of Object.keys(manifest)) {
    if (!MANIFEST_FIELDS.has(key)) errors.push(`manifest.${key} is not allowed`);
  }
  if (typeof manifest.name !== 'string' || !THEME_ID.test(manifest.name) || manifest.name.length > 60) {
    errors.push('manifest.name must be a kebab-case id of 60 characters or fewer');
  } else if (manifest.name !== folderName) {
    errors.push(`manifest.name must match its folder name ${JSON.stringify(folderName)}`);
  }
  if (manifest.kind !== 'theme') errors.push('manifest.kind must be "theme"');
  text(manifest.title, 'manifest.title', 60, errors);
  text(manifest.description, 'manifest.description', 200, errors);
  text(manifest.author, 'manifest.author', 60, errors);
  text(manifest.credits, 'manifest.credits', 200, errors, { required: false });
  if (typeof manifest.version !== 'string' || !SEMVER.test(manifest.version)) {
    errors.push('manifest.version must be a version like 1.0.0');
  }
  if (!Array.isArray(manifest.categories) || manifest.categories.length !== 1 || manifest.categories[0] !== 'themes') {
    errors.push('manifest.categories must be ["themes"]');
  }

  const theme = manifest.theme;
  let settings;
  let previewPath = null;
  let artworkPath = null;
  if (theme === null || typeof theme !== 'object' || Array.isArray(theme)) {
    errors.push('manifest.theme must be an object');
  } else {
    for (const key of Object.keys(theme)) {
      if (!THEME_FIELDS.has(key)) errors.push(`manifest.theme.${key} is not allowed`);
    }
    if (theme.mode !== 'dark' && theme.mode !== 'light') errors.push('manifest.theme.mode must be "dark" or "light"');
    const settingsPath = fileInside(themeDir, theme.settings, 'manifest.theme.settings', MAX_SETTINGS_BYTES, errors);
    if (settingsPath) {
      try {
        settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
        if (theme.mode === 'dark' || theme.mode === 'light') {
          errors.push(...validateThemeSettings(settings, theme.mode).map((error) => `${theme.settings}: ${error}`));
        }
      } catch (error) {
        errors.push(`${theme.settings}: ${error.message}`);
      }
    }
    previewPath = pictureInside(themeDir, theme.preview, 'manifest.theme.preview', PICTURE_LIMITS.preview, errors);
    if (theme.artwork !== undefined) {
      artworkPath = pictureInside(themeDir, theme.artwork, 'manifest.theme.artwork', PICTURE_LIMITS.artwork, errors);
      const artKey = theme.mode === 'light' ? 'windowArtLight' : 'windowArt';
      if (settings && typeof settings === 'object' && artKey in settings) {
        errors.push(`${theme.settings}: ${artKey} is set by the theme's own artwork; take it out`);
      }
    }
  }

  // A theme folder holds its manifest, its settings and its pictures, nothing that could run.
  const expected = new Set([THEME_MANIFEST, theme?.settings, theme?.preview, theme?.artwork].filter(Boolean));
  for (const entry of readdirSync(themeDir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    if (!entry.isFile() || !expected.has(entry.name)) {
      errors.push(`${entry.name} does not belong in a theme folder`);
    }
  }
  return { errors: errors.map((error) => `${manifestPath}: ${error}`), manifest, settings, previewPath, artworkPath };
}

export function themeDirectories() {
  if (!existsSync(themesRoot)) return [];
  return readdirSync(themesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(themesRoot, entry.name))
    .sort();
}

/**
 * What only shows across themes: too many of them, two with one title, or a title that is another
 * theme's id (Ghostex applies by id, and the command line also takes a title, so the two must
 * never be confused). `themes` are `{ id, title }`.
 */
export function crossThemeErrors(themes) {
  const errors = [];
  if (themes.length > MAX_THEMES) errors.push(`themes/ holds ${themes.length} themes; the catalog takes ${MAX_THEMES}`);
  const ids = new Set(themes.map((theme) => theme.id));
  const titles = new Map();
  for (const { id, title } of themes) {
    if (typeof title !== 'string') continue;
    const key = title.trim().toLowerCase();
    if (ids.has(key) && key !== id) errors.push(`themes/${id}: its title "${title}" is the id of another theme`);
    if (titles.has(key)) errors.push(`themes/${id}: its title "${title}" is also the title of themes/${titles.get(key)}`);
    else titles.set(key, id);
  }
  return errors;
}

function main() {
  const given = process.argv.slice(2).map((path) => resolve(path));
  const folders = given.length > 0 ? given.map((path) => (basename(path) === THEME_MANIFEST ? dirname(path) : path)) : themeDirectories();
  const checked = folders.map((folder) => ({ folder, ...validateThemeFolder(folder) }));
  const errors = checked.flatMap((theme) => theme.errors);
  // With no arguments every theme is here, so the checks across themes can run.
  if (given.length === 0) {
    errors.push(...crossThemeErrors(checked.map((theme) => ({ id: basename(theme.folder), title: theme.manifest?.title }))));
  }
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    process.exitCode = 1;
    return;
  }
  console.log(`Validated ${folders.length} theme${folders.length === 1 ? '' : 's'}.`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main();
