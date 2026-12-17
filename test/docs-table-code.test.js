/*
 * docs-theme/unescape_pipes.py, the pass the Pages workflow runs over the built site: code in
 * a table cell gets <wbr> break points, so a long key can wrap at its punctuation while a
 * short word like `boolean` never breaks mid-word (#619).
 * Run with `npm test`.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { check } = require('./check');

const script = path.join(__dirname, '..', 'docs-theme', 'unescape_pipes.py');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcp-619-'));
const page = path.join(dir, 'Page.html');
const nested = path.join(dir, 'sub', 'Nested.html');
fs.mkdirSync(path.dirname(nested));

const html = [
  '<table><tbody>',
  '<tr><td><code class="language-plaintext highlighter-rouge">boolean</code></td><td>Yes or no</td></tr>',
  '<tr><td><span class="key" id="k-x"></span><code>views[].sections[].decluttering_defaults</code></td><td>x</td></tr>',
  '<tr><td><code>[[name|with:k=v,k2=v2]]</code></td><td><code>a/b</code></td></tr>',
  '<tr><td><code title="a.b_c">x&amp;y.z</code></td><td><code>[[room\\|slug]]</code></td></tr>',
  '<tr><td><code>:to</code> <code>__merge__</code> <code>name: x</code></td></tr>',
  '<tr><th><code>my_key</code></th><td><pre><code>keep.this_one</code></pre></td></tr>',
  '</tbody></table>',
  '<p><code>outside.a_table</code></p>',
  '<pre><code>block.code_here: 1</code></pre>',
].join('\n');
fs.writeFileSync(page, html);
fs.writeFileSync(nested, '<table><tr><td><code>a.b</code></td></tr></table>');

const run = spawnSync('python3', ['-I', script, dir], { encoding: 'utf8' });
const out = fs.readFileSync(page, 'utf8');
const line = (n) => out.split('\n')[n];
const nestedOut = fs.readFileSync(nested, 'utf8');
fs.rmSync(dir, { recursive: true, force: true });

check('the pass runs', run.status, 0);
check(
  'a short word in a table is left whole',
  line(1).includes('<code class="language-plaintext highlighter-rouge">boolean</code>'),
  true,
);
check(
  'a long key breaks after . and _ and between ] and .',
  line(2).includes('<code>views[]<wbr>.<wbr>sections[]<wbr>.<wbr>decluttering_<wbr>defaults</code>'),
  true,
);
check(
  'a placeholder breaks after : and , but not after | (the workflow greps [[name|step]])',
  line(3).includes('<code>[[name|with:<wbr>k=v,<wbr>k2=v2]]</code>'),
  true,
);
check('a break after /', line(3).includes('<code>a/<wbr>b</code>'), true);
check('attributes and entities are not split', line(4).includes('<code title="a.b_c">x&amp;y.<wbr>z</code>'), true);
check('escaped pipes are still unescaped', line(4).includes('<code>[[room|slug]]</code>'), true);
check(
  'no break at the start or end, nor inside a run',
  line(5),
  '<tr><td><code>:to</code> <code>__merge__</code> <code>name: x</code></td></tr>',
);
check('a header cell gets break points too', line(6).includes('<th><code>my_<wbr>key</code></th>'), true);
check('a code block inside a cell is left alone', line(6).includes('<pre><code>keep.this_one</code></pre>'), true);
check('code outside a table is left alone', line(8), '<p><code>outside.a_table</code></p>');
check('a code block outside a table is left alone', line(9), '<pre><code>block.code_here: 1</code></pre>');
check('pages in subfolders are done too', nestedOut, '<table><tr><td><code>a.<wbr>b</code></td></tr></table>');
check(
  'taking the <wbr> out gives the original text back',
  out.replace(/<wbr>/g, ''),
  html.replace('[[room\\|slug]]', '[[room|slug]]'),
);
