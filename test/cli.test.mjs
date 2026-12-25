import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const { auditHtml } = require('../src/audit');
const { HINT_LINE, maybeHint } = require('../bin/agentseo-check');

const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'agentseo-check.js');

const VALID_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Static HTML Technical SEO Audit Reference Page</title>
  <meta name="description" content="A complete example page with valid canonical, Open Graph image, structured JSON-LD data, and a single heading for deterministic CLI testing.">
  <link rel="canonical" href="https://example.com/guide">
  <meta property="og:title" content="Static HTML Technical SEO Audit Reference Page">
  <meta property="og:image" content="https://example.com/og.png">
  <script type="application/ld+json">
    {"@context":"https://schema.org","@type":"TechArticle","headline":"SEO Guide"}
  </script>
</head>
<body>
  <!-- <h1>Commented out heading should be ignored</h1> -->
  <h1>Technical SEO Audit Guide</h1>
  <p>Clean static markup.</p>
</body>
</html>`;

function writeTempHtml(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentseo-check-'));
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, content, 'utf8');
  return { dir, filePath };
}

function runCli(args, envOverrides = {}) {
  const env = { ...process.env };
  delete env.CI;
  delete env.NO_UPDATE_NOTIFIER;
  delete env.AGENTSEO_CHECK_NO_HINT;
  Object.assign(env, envOverrides);
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    env,
  });
}

test('1. valid HTML passes with score 100 and zero findings', () => {
  const report = auditHtml(VALID_HTML, { target: 'valid.html', targetType: 'file' });
  assert.equal(report.score, 100);
  assert.equal(report.summary.errors, 0);
  assert.equal(report.summary.warnings, 0);
  assert.equal(report.meta.h1Count, 1);
  assert.equal(report.meta.jsonLdCount, 1);
  assert.equal(report.meta.noindex, false);
});

test('2. detects missing meta, multiple H1, relative canonical/og:image, invalid & unbalanced JSON-LD, and stray noindex', () => {
  const badHtml = `<!doctype html>
<html>
<head>
  <link rel="canonical" href="/relative/path">
  <meta property="og:image" content="/images/card.png">
  <meta name="robots" content="index, noindex">
  <script type="application/ld+json">{bad json}</script>
  <script type="application/ld+json">{"@context":"https://schema.org"}
</head>
<body>
  <h1>First</h1>
  <h1>Second</h1>
</body>
</html>`;
  const report = auditHtml(badHtml, { target: 'bad.html', targetType: 'file' });
  const rules = new Set(report.findings.map((f) => f.rule));
  for (const expected of [
    'title-missing',
    'description-missing',
    'h1-multiple',
    'canonical-not-absolute',
    'og-title-missing',
    'og-image-not-absolute',
    'jsonld-invalid',
    'jsonld-unbalanced',
    'meta-robots-noindex',
  ]) {
    assert.ok(rules.has(expected), `expected finding rule: ${expected}`);
  }
  assert.ok(report.score < 100);
});

test('3. CLI returns exit 0 on valid HTML and pure JSON on piped stdout', () => {
  const { dir, filePath } = writeTempHtml('ok.html', VALID_HTML);
  try {
    const res = runCli([filePath, '--json']);
    assert.equal(res.status, 0);
    assert.equal(res.stderr, '');
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.score, 100);
    assert.equal(parsed.summary.errors, 0);

    // Default format when piped (non-TTY) is valid JSON and stderr is silent.
    const piped = runCli([filePath]);
    assert.equal(piped.status, 0);
    assert.equal(piped.stderr, '');
    const parsedPiped = JSON.parse(piped.stdout);
    assert.equal(parsedPiped.score, 100);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('4. CLI exit codes: 1 for error/warning thresholds, 0 for --fail-on never, 2 for usage/read errors', () => {
  const warnOnlyHtml = VALID_HTML.replace(
    'Static HTML Technical SEO Audit Reference Page</title>',
    'Short</title>',
  );
  const { dir, filePath } = writeTempHtml('warn.html', warnOnlyHtml);
  try {
    assert.equal(runCli([filePath, '--fail-on', 'error']).status, 0);
    assert.equal(runCli([filePath, '--fail-on', 'warning']).status, 1);
    assert.equal(runCli([filePath, '--max-warnings', '0']).status, 1);
    assert.equal(runCli([filePath, '--fail-on', 'never']).status, 0);
    assert.equal(runCli([filePath, '--only', 'canonical', '--fail-on', 'warning']).status, 0);
    assert.equal(runCli([filePath, '--only', 'bogus']).status, 2);
    assert.equal(runCli([path.join(dir, 'does-not-exist.html')]).status, 2);
    assert.equal(runCli([]).status, 2);
    assert.equal(runCli(['--unknown-flag']).status, 2);
    assert.equal(runCli(['--version']).status, 0);
    assert.equal(runCli(['--help']).status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5. CLI supports SARIF format on stdout without contamination', () => {
  const { dir, filePath } = writeTempHtml('sarif.html', '<html><body></body></html>');
  try {
    const res = runCli([filePath, '--format', 'sarif']);
    assert.equal(res.status, 1);
    assert.equal(res.stderr, '');
    const sarif = JSON.parse(res.stdout);
    assert.equal(sarif.version, '2.1.0');
    assert.ok(Array.isArray(sarif.runs[0].results));
    assert.ok(sarif.runs[0].results.length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('6. CLI audits single HTTP URL including robots.txt and llms.txt checks', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(VALID_HTML);
    } else if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('User-agent: *\nDisallow: /\n');
    } else if (req.url === '/llms.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('# Example Site\n\n> Summary line.\n');
    } else {
      res.writeHead(404);
      res.end('not found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const res = await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, `${baseUrl}/`, '--json']);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    assert.equal(res.status, 1);
    assert.equal(res.stderr, '');
    const report = JSON.parse(res.stdout);
    const rules = report.findings.map((f) => f.rule);
    assert.ok(rules.includes('robots-txt-disallow-all'));
    assert.ok(!rules.includes('llms-txt-missing'));
    assert.ok(!rules.includes('llms-txt-no-heading'));
  } finally {
    server.close();
  }
});

test('7. maybeHint honors length, single-line, stderr-only, EPIPE safety, and all silence conditions', () => {
  const cleanLine = HINT_LINE.replace(/\n$/, '');
  assert.ok(cleanLine.length <= 100, `hint too long: ${cleanLine.length}`);
  assert.equal(HINT_LINE.endsWith('\n'), true);
  assert.equal(cleanLine.includes('\n'), false);
  assert.doesNotMatch(cleanLine, /\x1b\[/);

  const makeBuf = () => {
    const chunks = [];
    return {
      chunks,
      write(s) { chunks.push(s); },
    };
  };

  // Positive case: TTY stdout, clean env, not quiet
  const ttyOut = makeBuf();
  assert.equal(maybeHint({ quiet: false }, {}, true, ttyOut), true);
  assert.equal(ttyOut.chunks.join(''), HINT_LINE);

  // All 5 silence conditions
  for (const [label, opts, env, isTTY] of [
    ['--quiet', { quiet: true }, {}, true],
    ['NO_UPDATE_NOTIFIER=1', { quiet: false }, { NO_UPDATE_NOTIFIER: '1' }, true],
    ['CI=true', { quiet: false }, { CI: 'true' }, true],
    ['CI=1', { quiet: false }, { CI: '1' }, true],
    ['AGENTSEO_CHECK_NO_HINT=1', { quiet: false }, { AGENTSEO_CHECK_NO_HINT: '1' }, true],
    ['non-TTY stdout', { quiet: false }, {}, false],
  ]) {
    const buf = makeBuf();
    assert.equal(maybeHint(opts, env, isTTY, buf), false, `expected silence for ${label}`);
    assert.equal(buf.chunks.length, 0, `expected empty stderr for ${label}`);
  }

  // EPIPE safety
  const brokenStderr = {
    write() {
      const err = new Error('broken pipe');
      err.code = 'EPIPE';
      throw err;
    },
  };
  assert.equal(maybeHint({ quiet: false }, {}, true, brokenStderr), false);
});

test('8. CLI subprocess stays silent on stderr for --quiet, CI=true, NO_UPDATE_NOTIFIER=1, and non-TTY piped stdout', () => {
  const { dir, filePath } = writeTempHtml('quiet.html', VALID_HTML);
  try {
    for (const [args, env] of [
      [[filePath, '--quiet', '--json'], {}],
      [[filePath, '-q', '--format', 'text'], {}],
      [[filePath, '--json'], { CI: 'true' }],
      [[filePath, '--json'], { NO_UPDATE_NOTIFIER: '1' }],
      [[filePath, '--json'], { AGENTSEO_CHECK_NO_HINT: '1' }],
      [[filePath], {}], // piped stdout (non-TTY)
    ]) {
      const res = runCli(args, env);
      assert.equal(res.status, 0);
      assert.equal(res.stderr, '');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('9. package.json is zero-dependency with 15 keywords and README respects SKU boundaries', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies, {});
  assert.equal(pkg.keywords.length, 15);
  assert.equal(pkg.bin['agentseo-check'], 'bin/agentseo-check.js');

  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /\$29 Solo \/ \$79 Agency/);
  assert.doesNotMatch(readme, /\$(?:19|39|199)\b/);
  assert.doesNotMatch(readme, /v1\/render|workflow-seo-skills|locafact\.com\/workflows/i);
  assert.doesNotMatch(readme, /\b(?:wpexport|foundnow|lantern|pdffields)\b/i);
});
