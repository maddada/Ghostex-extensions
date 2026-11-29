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

/** The largest picture a card shows, and the largest artwork behind the window. */
export const MAX_PREVIEW_BYTES = 512 * 1024;
export const MAX_ARTWORK_BYTES = 4 * 1024 * 1024;
const MAX_SETTINGS_BYTES = 64 * 1024;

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

/** Whether `bytes` start like a WebP, PNG or JPEG picture. */
function isPicture(bytes) {
  const webp = bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
  const png = bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47;
  const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return webp || png || jpeg;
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
    previewPath = fileInside(themeDir, theme.preview, 'manifest.theme.preview', MAX_PREVIEW_BYTES, errors);
    if (previewPath && !isPicture(readFileSync(previewPath))) {
      errors.push(`manifest.theme.preview ${theme.preview} must be a WebP, PNG or JPEG picture`);
    }
    if (theme.artwork !== undefined) {
      artworkPath = fileInside(themeDir, theme.artwork, 'manifest.theme.artwork', MAX_ARTWORK_BYTES, errors);
      if (artworkPath && !isPicture(readFileSync(artworkPath))) {
        errors.push(`manifest.theme.artwork ${theme.artwork} must be a WebP, PNG or JPEG picture`);
      }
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

function main() {
  const given = process.argv.slice(2).map((path) => resolve(path));
  const folders = given.length > 0 ? given.map((path) => (basename(path) === THEME_MANIFEST ? dirname(path) : path)) : themeDirectories();
  const errors = folders.flatMap((folder) => validateThemeFolder(folder).errors);
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    process.exitCode = 1;
    return;
  }
  console.log(`Validated ${folders.length} theme${folders.length === 1 ? '' : 's'}.`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main();
