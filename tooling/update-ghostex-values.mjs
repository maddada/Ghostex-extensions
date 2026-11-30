#!/usr/bin/env node

// Refreshes tooling/ghostex-values.json from a Ghostex checkout:
//
//   node tooling/update-ghostex-values.mjs <path to the Ghostex repository>
//
// The file holds what only Ghostex knows about the settings a theme may carry: the terminal
// palette names it lists, its own artworks, and each number's range and step. The theme check
// (tooling/theme-settings.mjs) reads it, so a misspelled palette or a number off its step is
// refused here instead of being left out by Ghostex without a word. Run it when Ghostex adds a
// palette, an artwork or changes a range; an older file only refuses what is new, never the
// other way round.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ghostex = process.argv[2];
if (!ghostex) {
  console.error('Usage: node tooling/update-ghostex-values.mjs <path to the Ghostex repository>');
  process.exit(1);
}
const catalogPath = join(resolve(ghostex), 'server/src/ghostex_cli/guide/settings-catalog.json');
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
const byKey = new Map(catalog.settings.map((entry) => [entry.key, entry]));
const options = (key) => (byKey.get(key)?.options ?? []).map((option) => option.value);

const { NUMBER_KEYS } = await import('./theme-settings.mjs');
const numbers = {};
for (const key of NUMBER_KEYS) {
  const entry = byKey.get(key);
  if (!entry) throw new Error(`Ghostex's settings catalog has no ${key}`);
  const range = {};
  for (const field of ['min', 'max', 'step']) if (typeof entry[field] === 'number') range[field] = entry[field];
  numbers[key] = range;
}
const values = {
  source: 'Ghostex server/src/ghostex_cli/guide/settings-catalog.json, written by tooling/update-ghostex-values.mjs',
  palettes: {
    terminalGhosttyTheme: options('terminalGhosttyTheme'),
    terminalGhosttyLightTheme: options('terminalGhosttyLightTheme'),
  },
  // "yourImage" is the person's own picture, which a theme cannot name.
  artworks: options('windowArt').filter((id) => id !== 'yourImage'),
  numbers,
};
const output = join(dirname(fileURLToPath(import.meta.url)), 'ghostex-values.json');
writeFileSync(output, `${JSON.stringify(values, null, 2)}\n`);
console.log(
  `Wrote ${output}: ${values.palettes.terminalGhosttyTheme.length} dark and ${values.palettes.terminalGhosttyLightTheme.length} light palettes, ${values.artworks.length} artworks, ${Object.keys(numbers).length} numbers.`
);
