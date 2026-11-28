#!/usr/bin/env node
'use strict';

/*
 * Prints the CHANGELOG.md section of one version, for use as GitHub Release notes.
 *
 *   node scripts/release-notes.js 2.1.0          # accepts "v2.1.0" too
 *   node scripts/release-notes.js 2.1.0 > notes.md
 *
 * Exits with 1 when the version has no section or the section is empty, so the
 * release workflow fails before publishing anything with missing notes.
 */

const fs = require('node:fs');
const path = require('node:path');

function extractSection(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const heading = new RegExp('^##\\s+\\[' + version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\](\\s|$)');
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return null;

  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    // next version heading, or the link reference block at the bottom
    if (/^##\s+\[/.test(lines[i]) || /^\[[^\]]+\]:\s+https?:\/\//.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n').trim();
}

function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('usage: release-notes.js <version>');
    process.exit(2);
  }

  const version = arg.replace(/^v/, '');
  const file = path.join(__dirname, '..', 'CHANGELOG.md');
  const section = extractSection(fs.readFileSync(file, 'utf8'), version);

  if (section === null) {
    console.error('CHANGELOG.md has no section for version ' + version);
    process.exit(1);
  }
  if (section === '') {
    console.error('CHANGELOG.md section for version ' + version + ' is empty');
    process.exit(1);
  }

  process.stdout.write(section + '\n');
}

if (require.main === module) main();

module.exports = { extractSection };
