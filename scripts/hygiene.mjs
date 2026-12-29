// Fails if a tracked or new file, or the git history, holds a dash we do not use, a local path, a personal name or a
// secret, or if a remote URL holds credentials. Extra directories to scan can be given as arguments. With FIRSTCALL_KEYS
// set, it also looks for those keys.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });

// The patterns are written so that this file does not match them.
const patterns = {
  'em dash': /\u2014/,
  'en dash': /\u2013/,
  'local path': /\/[U]sers\//,
  'personal name': /[s]upersw|f-lab-[j]d/i,
  'private key block': /BEGIN [A-Z ]*PRIVATE [K]EY/,
  'access token': /\b(gh[pousr]_|github_[p]at_|xox[abprs]-|sk-[a-zA-Z0-9]{20}|AKIA[0-9A-Z]{16})/,
};
const keys = process.env.FIRSTCALL_KEYS;
if (keys) {
  for (const name of readdirSync(keys)) {
    patterns[`secret key ${name}`] = new RegExp(readFileSync(join(keys, name), 'utf8').trim(), 'i');
  }
}

const texts = [];
const scan = (dir, file) => texts.push([file, `${file}\n${readFileSync(join(dir, file), 'utf8')}`]);
for (const file of git('ls-files', '-co', '--exclude-standard').split('\n').filter(Boolean)) scan('.', file);
for (const dir of process.argv.slice(2)) {
  for (const file of readdirSync(dir, { recursive: true })) {
    if (statSync(join(dir, file)).isFile()) scan(dir, file);
  }
}
const files = texts.length;
const hasCommits = git('for-each-ref', 'refs/heads').length > 0;
if (hasCommits) texts.push(['git log', git('log', '--all', '--format=%an %ae %cn %ce%n%B')]);

const problems = [];
for (const [file, text] of texts) {
  for (const [name, pattern] of Object.entries(patterns)) if (pattern.test(text)) problems.push(`${file}: ${name}`);
}
if (/https?:\/\/[^/\s]*@/.test(git('remote', '-v'))) problems.push('git: a remote URL holds credentials');
if (hasCommits) {
  const authors = new Set(git('log', '--all', '--format=%an <%ae>%n%cn <%ce>').trim().split('\n'));
  authors.delete('crypto-mma <crypto-mma@users.noreply.github.com>');
  for (const author of authors) problems.push(`git log: author ${author}`);
}

for (const problem of problems) console.error(problem);
console.log(`hygiene: ${files} files, ${Object.keys(patterns).length} patterns, ${problems.length} problems`);
process.exit(problems.length ? 1 : 0);
