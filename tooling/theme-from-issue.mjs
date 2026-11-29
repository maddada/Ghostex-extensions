#!/usr/bin/env node

// Turns an accepted "Community theme" issue into a theme folder.
//
//   node tooling/theme-from-issue.mjs <issue number>          (reads the issue with `gh`)
//   node tooling/theme-from-issue.mjs --body <file> [--id <id>]
//
// Writes themes/<id>/ghostex-theme.json and theme.json from the issue's fields. The theme's
// picture is ours to make: add themes/<id>/preview.webp (and art.webp when the theme has its own
// artwork, then name it as "artwork" in the manifest), put the id in themes/order.json, and run
// `node tooling/validate-themes.mjs`. The submitter's screenshot is only for the review.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSettingsLines, validateThemeSettings } from './theme-settings.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The issue form's answers by their heading ("### Theme name"). */
function sections(body) {
  const answers = {};
  let heading = null;
  for (const line of String(body).split(/\r?\n/)) {
    const match = /^###\s+(.*)$/.exec(line);
    if (match) {
      heading = match[1].trim();
      answers[heading] = [];
    } else if (heading !== null) {
      answers[heading].push(line);
    }
  }
  return Object.fromEntries(
    Object.entries(answers).map(([key, lines]) => {
      const text = lines.join('\n').trim();
      return [key, text === '_No response_' ? '' : text];
    })
  );
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function readIssue() {
  const bodyFile = option('--body');
  if (bodyFile) return readFileSync(resolve(bodyFile), 'utf8');
  const number = process.argv[2];
  if (!/^\d+$/.test(number ?? '')) {
    fail('Usage: node tooling/theme-from-issue.mjs <issue number> | --body <file> [--id <id>]');
  }
  const view = spawnSync('gh', ['issue', 'view', number, '--json', 'body', '--jq', '.body'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  });
  if (view.status !== 0) fail(`gh issue view ${number} failed: ${String(view.stderr).trim()}`);
  return view.stdout;
}

const answers = sections(readIssue());
const title = answers['Theme name'] ?? '';
const author = answers['Your name, as shown on the card'] ?? '';
const about = answers['One line about it'] ?? '';
const mode = (answers['Mode'] ?? '').toLowerCase();
if (!title || !author) fail('The issue has no theme name or author.');
if (mode !== 'dark' && mode !== 'light') fail('The issue names no mode (dark or light).');

const { settings, errors: lineErrors } = parseSettingsLines(answers['Values'] ?? '');
const errors = [...lineErrors, ...validateThemeSettings(settings, mode)];
if (errors.length > 0) fail(`The issue's values were refused:\n${errors.map((error) => `  ${error}`).join('\n')}`);

const id =
  option('--id') ??
  title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) fail(`"${id}" is not a usable id; pass --id <kebab-case-id>.`);
const themeDir = join(repositoryRoot, 'themes', id);
if (existsSync(themeDir)) fail(`themes/${id} already exists; pass --id for another id.`);

mkdirSync(themeDir, { recursive: true });
const manifest = {
  $schema: '../../schemas/ghostex-theme.schema.json',
  name: id,
  kind: 'theme',
  title,
  description: about || `${title}, a ${mode} theme.`,
  author,
  version: '1.0.0',
  categories: ['themes'],
  theme: { mode, settings: 'theme.json', preview: 'preview.webp' },
};
writeFileSync(join(themeDir, 'ghostex-theme.json'), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(join(themeDir, 'theme.json'), `${JSON.stringify(settings, null, 2)}\n`);

console.log(`Wrote themes/${id}/ghostex-theme.json and theme.json (${Object.keys(settings).length} settings, ${mode}).`);
console.log('Left to do:');
console.log(`  1. Add themes/${id}/preview.webp, the picture on the theme's card (ours to make).`);
if ((answers['Artwork (only if your theme has its own picture behind the window)'] ?? '') !== '') {
  console.log(`  2. The issue has an artwork: save it as themes/${id}/art.webp and add "artwork": "art.webp" to the manifest's theme.`);
}
console.log(`  3. Add "${id}" to themes/order.json, then run: node tooling/validate-themes.mjs`);
