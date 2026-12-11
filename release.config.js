// The release-notes check in CI runs semantic-release against a throwaway local clone so
// it needs no credentials of any kind. Only the plugins that shape the notes are wanted
// there: the publishing ones would be verifying an access it deliberately does not have,
// and none of them contribute a line to the notes.
const notesOnly = process.env.RELEASE_NOTES_CHECK === '1';

const plugins = [
  [
    '@semantic-release/commit-analyzer',
    {
      preset: 'conventionalcommits',
      // The version is about the card people install. The command-line linter is a side
      // tool, so a feat(cli) alone makes a patch release, not a minor. A rule that matches
      // replaces the default ones for that commit, hence the breaking rule beside it.
      releaseRules: [
        { breaking: true, release: 'major' },
        { type: 'feat', scope: 'cli', release: 'patch' },
      ],
    },
  ],
  [
    '@semantic-release/release-notes-generator',
    {
      preset: 'conventionalcommits',
      presetConfig: {
        types: [
          { type: 'feat', section: 'Features' },
          { type: 'fix', section: 'Bug Fixes' },
          { type: 'doc', hidden: false, section: 'Documentation' },
          { type: 'docs', hidden: false, section: 'Documentation' },
          { type: 'chore', hidden: true, section: 'Chores' },
        ],
      },
    },
  ],
  [
    '@semantic-release/npm',
    {
      npmPublish: false,
    },
  ],
  [
    // Rebuild once the new version is in package.json, so the bundle that is committed
    // and attached to the release carries it too.
    '@semantic-release/exec',
    {
      // Rebuild once the new version is in package.json, and record the size the
      // release ships at so the bundle budget measures from it.
      prepareCmd: 'npm run build && node scripts/check-bundle-size.js --record',
    },
  ],
  [
    '@semantic-release/git',
    {
      assets: [
        'README.md',
        'package.json',
        'package-lock.json',
        'dist/*.js',
        'dist/*.js.map',
        'scripts/bundle-size.json',
        'docs-theme/assets/js/builder.js',
        'docs-theme/assets/js/playground.js',
        // Carries the version in the report it writes, like the two above.
        'docs-theme/assets/js/try-template.js',
      ],
    },
  ],
  [
    '@semantic-release/github',
    {
      // The command-line linter rides along, so releases/latest/download/<file> always
      // fetches the newest released copy. cli-lint.cjs carries no version, so the release
      // build leaves it as committed.
      assets: ['dist/*.js', 'dist/*.js.map', 'bin/dcp-lint.js', 'bin/cli-lint.cjs'],
      // Commit messages cite issue numbers from the upstream repository, which do not
      // exist here; the comment step fails the whole run trying to resolve them.
      successComment: false,
      failComment: false,
    },
  ],
];

module.exports = {
  plugins: notesOnly
    ? plugins.filter((plugin) =>
        ['@semantic-release/commit-analyzer', '@semantic-release/release-notes-generator'].includes(
          Array.isArray(plugin) ? plugin[0] : plugin,
        ),
      )
    : plugins,
  preset: 'conventionalcommits',
  // Only main releases. A prerelease channel would need a branch of its own under the
  // ruleset, and .github/workflows/release.yml would have to admit it as well.
  branches: [{ name: 'main' }],
};
