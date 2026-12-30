#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { validateManifest } from './validate.mjs';
import { crossThemeErrors, themeDirectories, validateThemeFolder } from './validate-themes.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extensionsRoot = join(repositoryRoot, 'extensions');
const outputRoot = join(repositoryRoot, 'dist-store');
// Where each extension's folder is browsed on GitHub: its catalog entry's `sourceUrl`, which Ghostex
// 11.8 and newer link from the extension's card with the GitHub mark (older Ghostex ignores it).
const sourceBaseUrl = 'https://github.com/maddada/Ghostex-extensions/tree/main';
const screenshotExtensions = new Set(['.gif', '.jpeg', '.jpg', '.png', '.svg', '.webp']);
const ignoredEntryNames = new Set(['.DS_Store', '.git', 'node_modules']);
const utf8Flag = 0x0800;
const storedMethod = 0;
const dosTime = 0;
const dosDate = (1 << 5) | 1;

function normalizeRelativePath(path) {
  return path.split(sep).join('/');
}

function listFiles(root, current = root) {
  if (!existsSync(current)) return [];
  const files = [];
  for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (ignoredEntryNames.has(entry.name)) continue;
    const absolutePath = join(current, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Symlinks are not publishable extension payloads: ${absolutePath}`);
    }
    if (entry.isDirectory()) {
      files.push(...listFiles(root, absolutePath));
    } else if (entry.isFile()) {
      files.push({
        absolutePath,
        archivePath: normalizeRelativePath(relative(root, absolutePath)),
        mode: lstatSync(absolutePath).mode,
      });
    }
  }
  return files;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZip(entries) {
  if (entries.length > 0xffff) throw new Error('ZIP64 is not supported: too many payload files');

  const localParts = [];
  const centralParts = [];
  let localOffset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.archivePath, 'utf8');
    const data = entry.data;
    if (name.length > 0xffff) throw new Error(`ZIP path is too long: ${entry.archivePath}`);
    if (data.length > 0xffffffff) throw new Error(`ZIP64 is not supported: ${entry.archivePath}`);
    const checksum = crc32(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(utf8Flag, 6);
    localHeader.writeUInt16LE(storedMethod, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, name, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(utf8Flag, 8);
    centralHeader.writeUInt16LE(storedMethod, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((entry.mode & 0xffff) * 0x10000, 38);
    centralHeader.writeUInt32LE(localOffset, 42);
    centralParts.push(centralHeader, name);

    localOffset += localHeader.length + name.length + data.length;
    if (localOffset > 0xffffffff) throw new Error('ZIP64 is not supported: payload is too large');
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function resolveMergeDate() {
  const configured = process.env.PR_MERGE_DATE;
  if (configured) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(configured)) {
      throw new Error('PR_MERGE_DATE must use YYYY-MM-DD');
    }
    return configured;
  }

  const gitDate = spawnSync('git', ['log', '-1', '--format=%cs'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  });
  if (gitDate.status === 0 && /^\d{4}-\d{2}-\d{2}$/.test(gitDate.stdout.trim())) {
    return gitDate.stdout.trim();
  }
  throw new Error('Could not determine PR merge date; set PR_MERGE_DATE to YYYY-MM-DD');
}

function readRequiredFile(extensionDir, fileName) {
  const filePath = join(extensionDir, fileName);
  if (!existsSync(filePath) || !lstatSync(filePath).isFile()) {
    throw new Error(`${relative(repositoryRoot, extensionDir)} is missing ${fileName}`);
  }
  return filePath;
}

function extensionDirectories() {
  if (!existsSync(extensionsRoot)) return [];
  return readdirSync(extensionsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(extensionsRoot, entry.name))
    .sort();
}

// The store screenshots (metadata/*.png and the like), published as files of the store release next to
// the catalogs, so each catalog entry names them by file name and Ghostex finds them the way it finds
// every catalog file: relative to the catalog's address. (Paths inside this repository, which the
// catalogs listed before, pointed into the release where no such file was, so no screenshot showed.)
function publishScreenshots(extensionDir, manifest) {
  const metadataDir = join(extensionDir, 'metadata');
  return listFiles(metadataDir)
    .filter(({ archivePath }) =>
      screenshotExtensions.has(archivePath.slice(archivePath.lastIndexOf('.')).toLowerCase())
    )
    .map(({ absolutePath, archivePath }) => {
      const file = `${manifest.name}-${manifest.version}-screenshot-${archivePath.replaceAll('/', '-')}`;
      writeFileSync(join(outputRoot, file), readFileSync(absolutePath));
      return file;
    });
}

// tooling/store-featured.json: the extensions the store puts first (Ghostex's Staff picks), in order,
// each optionally marked new. Written into their catalog entries as `featured` (1 is first) and
// `new`; Ghostex that does not know the fields ignores them.
function applyStoreFeatured(entries) {
  const path = join(dirname(fileURLToPath(import.meta.url)), 'store-featured.json');
  if (!existsSync(path)) return;
  const featured = JSON.parse(readFileSync(path, 'utf8')).featured ?? [];
  if (!Array.isArray(featured)) throw new Error('tooling/store-featured.json: featured must be a list');
  featured.forEach((item, index) => {
    if (typeof item?.id !== 'string') throw new Error('tooling/store-featured.json: every featured item needs an id');
    const matching = entries.filter((entry) => entry.name === item.id);
    if (matching.length === 0) throw new Error(`tooling/store-featured.json names ${item.id}, which is not an extension here`);
    for (const entry of matching) {
      entry.featured = index + 1;
      if (item.new === true) entry.new = true;
    }
  });
}

function catalogEntry(extensionDir, mergeDate, logicalDir = extensionDir) {
  const id = basename(extensionDir);
  const manifestPath = readRequiredFile(extensionDir, 'ghostex-extension.json');
  const readmePath = readRequiredFile(extensionDir, 'README.md');
  const changelogPath = readRequiredFile(extensionDir, 'CHANGELOG.md');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const errors = validateManifest(manifest, { folderName: id });
  if (errors.length > 0) {
    throw new Error(errors.map((error) => `${relative(repositoryRoot, manifestPath)}: ${error}`).join('\n'));
  }

  const iconPath = resolve(extensionDir, manifest.icon);
  if (!iconPath.startsWith(`${extensionDir}${sep}`)) {
    throw new Error(`${id}: manifest.icon must stay inside the extension folder`);
  }
  readRequiredFile(dirname(iconPath), basename(iconPath));
  if (manifest.server?.static) {
    const staticDirectory = resolve(extensionDir, manifest.server.static);
    if (
      !staticDirectory.startsWith(`${extensionDir}${sep}`) ||
      !existsSync(staticDirectory) ||
      !lstatSync(staticDirectory).isDirectory()
    ) {
      throw new Error(`${id}: manifest.server.static must reference a directory inside the extension`);
    }
  }

  const zipName = `${manifest.name}-${manifest.version}.zip`;
  const archiveEntries = listFiles(extensionDir).map((file) => ({
    archivePath: file.archivePath,
    mode: file.mode,
    data:
      file.absolutePath === changelogPath
        ? Buffer.from(readFileSync(changelogPath, 'utf8').replaceAll('{PR_MERGE_DATE}', mergeDate))
        : readFileSync(file.absolutePath),
  }));
  const archive = createZip(archiveEntries);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  writeFileSync(join(outputRoot, zipName), archive);
  writeFileSync(join(outputRoot, `${zipName}.sha256`), `${sha256}  ${zipName}\n`);

  return {
    ...manifest,
    readme: normalizeRelativePath(relative(repositoryRoot, join(logicalDir, 'README.md'))),
    changelog: normalizeRelativePath(relative(repositoryRoot, join(logicalDir, 'CHANGELOG.md'))),
    screenshots: publishScreenshots(extensionDir, manifest),
    zip: zipName,
    sha256,
    sourceUrl: `${sourceBaseUrl}/${normalizeRelativePath(relative(repositoryRoot, logicalDir))}`,
  };
}

// An extension that draws nothing in the sidebar (kind "sidebar" without sidebar or sidePanel, like
// Work items 0.3.1) fails validation in Ghostex 11.8.0 to 11.11.0, and those read a catalog in one
// piece, so one such entry would make them drop the whole catalog and fall back to catalog.json.
export function drawsNothing(entry) {
  return entry.kind === 'sidebar' && entry.sidebar === undefined && entry.sidePanel === undefined;
}

// A script extension (kind "script": JavaScript gxserver runs for the chat box) is read only by a
// Ghostex with chat extensions, so it goes in catalog-v4.json and newer alone.
export function isScript(entry) {
  return entry.kind === 'script';
}

const SIDEBAR_PAGE_PERMISSIONS = new Set(['spaces.read', 'inbox.read', 'usage.read', 'sessions.manage']);

// What came with sidebars of one's own (`sidebar.page`, `allowedHosts` and their permissions) is
// read only by a Ghostex that has them, so such an extension goes in catalog-v5.json alone.
export function usesSidebarPage(entry) {
  return (
    entry.sidebar?.page !== undefined ||
    entry.allowedHosts !== undefined ||
    (entry.permissions ?? []).some((permission) => SIDEBAR_PAGE_PERMISSIONS.has(permission))
  );
}

// catalog-v2.json's entry for an extension that draws nothing: the version at its pinned commit
// (tooling/v2-pins.json), built the same way as any entry. Throws when it cannot, so a wrong
// catalog-v2.json is never published; a null pin leaves the extension out on purpose.
function pinnedV2Entry(entry, mergeDate) {
  const pins = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'v2-pins.json'), 'utf8')).pins ?? {};
  if (!(entry.name in pins)) {
    throw new Error(
      `${entry.name} draws nothing in the sidebar, so Ghostex 11.8.0 to 11.11.0 cannot read it: pin the commit of its last readable version in tooling/v2-pins.json (or null to leave it out of catalog-v2.json).`
    );
  }
  const ref = pins[entry.name];
  if (ref === null) return null;
  const folder = join(tmpdir(), `ghostex-v2-pin-${entry.name}-${process.pid}`);
  rmSync(folder, { force: true, recursive: true });
  mkdirSync(folder, { recursive: true });
  try {
    const archive = spawnSync('git', ['archive', '--format=tar', ref, `extensions/${entry.name}`], {
      cwd: repositoryRoot,
      maxBuffer: 256 * 1024 * 1024,
    });
    if (archive.status !== 0) {
      throw new Error(`git archive ${ref} extensions/${entry.name} failed: ${String(archive.stderr).trim()} (is the commit fetched? the publish workflow checks out with fetch-depth: 0)`);
    }
    const unpack = spawnSync('tar', ['-x', '-C', folder], { input: archive.stdout });
    if (unpack.status !== 0) throw new Error(`Could not unpack ${ref}: ${String(unpack.stderr).trim()}`);
    const pinned = catalogEntry(join(folder, 'extensions', entry.name), mergeDate, join(extensionsRoot, entry.name));
    if (pinned.name !== entry.name || drawsNothing(pinned) || pinned.version === entry.version) {
      throw new Error(`${entry.name} at ${ref} (${pinned.version}) is not an older version Ghostex 11.8.0 to 11.11.0 can read.`);
    }
    return pinned;
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
}

// One community theme's catalog entry: its manifest, its settings written in (they are small), and
// its pictures as files of the store release, each with the SHA-256 and size Ghostex checks before
// it shows or keeps one.
function themeCatalogEntry(themeDir) {
  const { errors, manifest, settings, previewPath, artworkPath } = validateThemeFolder(themeDir);
  if (errors.length > 0) throw new Error(errors.join('\n'));
  const publish = (path, role) => {
    const data = readFileSync(path);
    const extension = path.slice(path.lastIndexOf('.')).toLowerCase();
    const file = `theme-${manifest.name}-${manifest.version}-${role}${extension}`;
    writeFileSync(join(outputRoot, file), data);
    return { file, sha256: createHash('sha256').update(data).digest('hex'), sizeBytes: data.length };
  };
  const { $schema: _schema, theme, ...fields } = manifest;
  return {
    ...fields,
    sourceUrl: `${sourceBaseUrl}/${normalizeRelativePath(relative(repositoryRoot, themeDir))}`,
    theme: {
      mode: theme.mode,
      settings,
      preview: publish(previewPath, 'preview'),
      ...(artworkPath ? { artwork: publish(artworkPath, 'artwork') } : {}),
    },
  };
}

// catalog-themes.json: the community themes (themes/<id>/), a catalog of its own so the extension
// stores of every Ghostex, which read only the catalogs above, never see an entry of kind "theme".
// Ghostex reads it for Settings > Themes > Community themes.
function buildThemesCatalog(mergeDate) {
  const themes = themeDirectories().map(themeCatalogEntry);
  // themes/order.json lists the ids in the order the page shows them; a theme it does not name
  // follows the listed ones, by id.
  const orderPath = join(repositoryRoot, 'themes', 'order.json');
  const order = existsSync(orderPath) ? JSON.parse(readFileSync(orderPath, 'utf8')) : [];
  if (!Array.isArray(order) || order.some((id) => typeof id !== 'string')) {
    throw new Error('themes/order.json must be a list of theme ids');
  }
  const place = (theme) => (order.includes(theme.name) ? order.indexOf(theme.name) : order.length);
  themes.sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name));
  const ids = new Set();
  for (const theme of themes) {
    if (ids.has(theme.name)) throw new Error(`Two themes share the id ${theme.name}`);
    ids.add(theme.name);
  }
  const across = crossThemeErrors(themes.map((theme) => ({ id: theme.name, title: theme.title })));
  if (across.length > 0) throw new Error(across.join('\n'));
  const catalog = { schemaVersion: 1, publishedAt: mergeDate, themes };
  writeFileSync(join(outputRoot, 'catalog-themes.json'), `${JSON.stringify(catalog, null, 2)}\n`);
  return catalog;
}

export function buildCatalog() {
  const mergeDate = resolveMergeDate();
  rmSync(outputRoot, { force: true, recursive: true });
  mkdirSync(outputRoot, { recursive: true });
  // Five catalogs go to the rolling store release, for what each Ghostex can read. Every Ghostex
  // reads its catalog in one piece and rejects all of it when one entry has a kind it doesn't know.
  // - catalog.json, for 11.7 and older: no sidebar or script extensions.
  // - catalog-v2.json, for 11.8.0 to 11.11.0: sidebar extensions, but an extension that draws
  //   nothing is built from its pinned commit (tooling/v2-pins.json). No script extensions.
  // - catalog-v3.json, for 11.12 up to the Ghostex before chat extensions: every extension at its
  //   newest except script extensions.
  // - catalog-v4.json, from chat extensions up to the Ghostex before sidebar pages: every extension
  //   at its newest except those with a sidebar page.
  // - catalog-v5.json (gxserver's DEFAULT_EXTENSIONS_CATALOG_URL from sidebar pages on): every
  //   extension at its newest.
  const everything = extensionDirectories().map((extensionDir) => catalogEntry(extensionDir, mergeDate));
  applyStoreFeatured(everything);
  const beforePages = everything.filter((entry) => !usesSidebarPage(entry));
  const beforeScripts = beforePages.filter((entry) => !isScript(entry));
  const catalog = {
    schemaVersion: 1,
    publishedAt: mergeDate,
    extensions: beforeScripts.filter((entry) => entry.kind !== 'sidebar'),
  };
  writeFileSync(join(outputRoot, 'catalog.json'), `${JSON.stringify(catalog, null, 2)}\n`);
  const v2 = [];
  for (const entry of beforeScripts) {
    if (!drawsNothing(entry)) v2.push(entry);
    else {
      const pinned = pinnedV2Entry(entry, mergeDate);
      if (pinned) v2.push(pinned);
    }
  }
  const catalogV2 = { schemaVersion: 1, publishedAt: mergeDate, extensions: v2 };
  writeFileSync(join(outputRoot, 'catalog-v2.json'), `${JSON.stringify(catalogV2, null, 2)}\n`);
  const catalogV3 = { schemaVersion: 1, publishedAt: mergeDate, extensions: beforeScripts };
  writeFileSync(join(outputRoot, 'catalog-v3.json'), `${JSON.stringify(catalogV3, null, 2)}\n`);
  const catalogV4 = { schemaVersion: 1, publishedAt: mergeDate, extensions: beforePages };
  writeFileSync(join(outputRoot, 'catalog-v4.json'), `${JSON.stringify(catalogV4, null, 2)}\n`);
  const catalogV5 = { schemaVersion: 1, publishedAt: mergeDate, extensions: everything };
  writeFileSync(join(outputRoot, 'catalog-v5.json'), `${JSON.stringify(catalogV5, null, 2)}\n`);
  const themes = buildThemesCatalog(mergeDate);
  return { ...catalogV5, themes: themes.themes };
}

function main() {
  try {
    const catalog = buildCatalog();
    console.log(
      `Built catalog with ${catalog.extensions.length} extension${catalog.extensions.length === 1 ? '' : 's'} and ${catalog.themes.length} theme${catalog.themes.length === 1 ? '' : 's'}.`
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main();
