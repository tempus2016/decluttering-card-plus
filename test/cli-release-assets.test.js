/*
 * The command-line linter ships on every GitHub release as two files, dcp-lint.js and
 * cli-lint.cjs, so `releases/latest/download/<file>` always fetches the newest released copy.
 * Checks that the release config attaches them, and that the two files on their own, copied
 * into a folder outside the repo, are the whole tool.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { check } = require('./check');

const root = path.join(__dirname, '..');

const saved = process.env.RELEASE_NOTES_CHECK;
delete process.env.RELEASE_NOTES_CHECK;
const configPath = require.resolve('../release.config.js');
delete require.cache[configPath];
const config = require(configPath);
if (saved !== undefined) process.env.RELEASE_NOTES_CHECK = saved;

const github = config.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === '@semantic-release/github');
const assets = github ? github[1].assets : [];
check(
  'the GitHub release carries the card bundle and both linter files',
  ['dist/*.js', 'dist/*.js.map', 'bin/dcp-lint.js', 'bin/cli-lint.cjs'].map((asset) => assets.includes(asset)),
  [true, true, true, true],
);

const bin = path.join(root, 'bin', 'cli-lint.cjs');
test(
  'the two release files run on their own outside the repo',
  { skip: fs.existsSync(bin) ? false : 'bin/cli-lint.cjs is built by rollup' },
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcp-lint-'));
    try {
      fs.copyFileSync(path.join(root, 'bin', 'dcp-lint.js'), path.join(dir, 'dcp-lint.js'));
      fs.copyFileSync(bin, path.join(dir, 'cli-lint.cjs'));
      const templates = 'decluttering_templates:\n  t:\n    card:\n      type: markdown\n      content: hi\n';
      fs.writeFileSync(
        path.join(dir, 'ok.yaml'),
        `${templates}views:\n  - cards:\n      - type: custom:decluttering-card-plus\n        template: t\n`,
      );
      fs.writeFileSync(
        path.join(dir, 'bad.yaml'),
        `${templates}views:\n  - cards:\n      - type: custom:decluttering-card-plus\n        template: t\n      - type: custom:decluttering-card-plus\n        template: missing\n`,
      );
      const run = (file) =>
        spawnSync(process.execPath, [path.join(dir, 'dcp-lint.js'), 'lint', path.join(dir, file)], {
          cwd: dir,
          encoding: 'utf8',
        });
      const ok = run('ok.yaml');
      assert.equal(ok.status, 0, ok.stdout + ok.stderr);
      const bad = run('bad.yaml');
      assert.equal(bad.status, 1, bad.stdout + bad.stderr);
      assert.match(bad.stdout, /missing/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
