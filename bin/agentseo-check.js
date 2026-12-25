#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../package.json');
const {
  ALL_CHECKS,
  auditHtml,
  shouldFail,
  formatText,
  formatSarif,
} = require('../src/audit');

const HINT_LINE =
  'agentseo-check: free CLI. PR gating + MCP: https://agentseo-guard.applecore-mcp.workers.dev/\n';

const HELP_TEXT = `Usage: agentseo-check <url-or-file> [options]

Zero-dependency static HTML technical SEO & GEO audit CLI.

Options:
  --json                         Output machine-readable JSON on stdout (default when piped)
  --format <text|json|sarif>     Select output format
  --only <checks>                Comma list: ${ALL_CHECKS.join(',')}
  --max-warnings <n>             Exit 1 when warnings exceed n
  --fail-on <error|warning|never> Exit threshold (default: error)
  -q, --quiet                    Suppress the 1-line stderr hint
  -v, --version                  Print version
  -h, --help                     Show this help message

Exit codes:
  0  Pass
  1  Issues met --fail-on or --max-warnings threshold
  2  Usage error or unreadable target
`;

function maybeHint(opts, env = process.env, stdoutIsTTY = Boolean(process.stdout.isTTY), stderr = process.stderr) {
  if (opts && opts.quiet) return false;
  if (env.NO_UPDATE_NOTIFIER === '1') return false;
  if (env.CI === 'true' || env.CI === '1') return false;
  if (env.AGENTSEO_CHECK_NO_HINT === '1') return false;
  if (!stdoutIsTTY) return false;
  try {
    stderr.write(HINT_LINE);
    return true;
  } catch (_) {
    return false;
  }
}

function parseArgs(argv) {
  const opts = {
    target: null,
    format: null,
    json: false,
    only: null,
    maxWarnings: null,
    failOn: 'error',
    quiet: false,
    version: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '-v' || arg === '--version') {
      opts.version = true;
    } else if (arg === '-q' || arg === '--quiet') {
      opts.quiet = true;
    } else if (arg === '--json') {
      opts.json = true;
      opts.format = 'json';
    } else if (arg === '--format') {
      const next = argv[++i];
      if (!next || !['text', 'json', 'sarif'].includes(next)) {
        throw new Error(`Invalid --format value: ${next || '(missing)'}. Expected text, json, or sarif.`);
      }
      opts.format = next;
    } else if (arg.startsWith('--format=')) {
      const val = arg.slice('--format='.length);
      if (!['text', 'json', 'sarif'].includes(val)) {
        throw new Error(`Invalid --format value: ${val || '(missing)'}. Expected text, json, or sarif.`);
      }
      opts.format = val;
    } else if (arg === '--only') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --only.');
      opts.only = parseOnly(next);
    } else if (arg.startsWith('--only=')) {
      opts.only = parseOnly(arg.slice('--only='.length));
    } else if (arg === '--max-warnings') {
      const next = argv[++i];
      opts.maxWarnings = parseMaxWarnings(next);
    } else if (arg.startsWith('--max-warnings=')) {
      opts.maxWarnings = parseMaxWarnings(arg.slice('--max-warnings='.length));
    } else if (arg === '--fail-on') {
      const next = argv[++i];
      if (!next || !['error', 'warning', 'never'].includes(next)) {
        throw new Error(`Invalid --fail-on value: ${next || '(missing)'}. Expected error, warning, or never.`);
      }
      opts.failOn = next;
    } else if (arg.startsWith('--fail-on=')) {
      const val = arg.slice('--fail-on='.length);
      if (!['error', 'warning', 'never'].includes(val)) {
        throw new Error(`Invalid --fail-on value: ${val || '(missing)'}. Expected error, warning, or never.`);
      }
      opts.failOn = val;
    } else if (arg === '--') {
      if (i + 1 < argv.length) {
        if (opts.target !== null) throw new Error(`Unexpected extra argument: ${argv[i + 1]}`);
        opts.target = argv[++i];
      }
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (opts.target === null) {
      opts.target = arg;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
  }

  return opts;
}

function parseOnly(value) {
  const list = String(value || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.length === 0) {
    throw new Error('Empty --only check list.');
  }
  for (const item of list) {
    if (!ALL_CHECKS.includes(item)) {
      throw new Error(`Unknown check "${item}". Valid checks: ${ALL_CHECKS.join(', ')}.`);
    }
  }
  return list;
}

function parseMaxWarnings(value) {
  if (value === undefined || !/^\d+$/.test(String(value))) {
    throw new Error(`Invalid --max-warnings value: ${value || '(missing)'}. Expected a non-negative integer.`);
  }
  return Number(value);
}

async function fetchWithTimeout(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': `agentseo-check/${pkg.version}`,
        accept: 'text/html,text/plain;q=0.9,*/*;q=0.5',
      },
    });
    const body = await res.text();
    return { status: res.status, ok: res.ok, body, url: res.url || url };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOptional(url) {
  try {
    const res = await fetchWithTimeout(url, 8000);
    if (!res.ok) return { status: res.status, body: null };
    return { status: res.status, body: res.body };
  } catch (_) {
    return { status: 0, body: null };
  }
}

async function runCli(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`agentseo-check: ${err.message}\n`);
    return 2;
  }

  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (opts.version) {
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }

  if (!opts.target) {
    process.stderr.write('agentseo-check: missing <url-or-file> argument. Run with --help for usage.\n');
    return 2;
  }

  const isUrl = /^https?:\/\//i.test(opts.target);
  const checks = opts.only || ALL_CHECKS;
  let report;

  if (isUrl) {
    let parsedUrl;
    try {
      parsedUrl = new URL(opts.target);
    } catch (_) {
      process.stderr.write(`agentseo-check: invalid URL "${opts.target}".\n`);
      return 2;
    }

    let pageRes;
    try {
      pageRes = await fetchWithTimeout(parsedUrl.toString());
    } catch (err) {
      process.stderr.write(`agentseo-check: failed to fetch "${opts.target}": ${err.message}\n`);
      return 2;
    }
    if (!pageRes.ok) {
      process.stderr.write(`agentseo-check: HTTP ${pageRes.status} fetching "${opts.target}".\n`);
      return 2;
    }

    const robotsTxt = checks.includes('robots')
      ? await fetchOptional(new URL('/robots.txt', parsedUrl.origin).toString())
      : null;
    const llmsTxt = checks.includes('llms')
      ? await fetchOptional(new URL('/llms.txt', parsedUrl.origin).toString())
      : null;

    report = auditHtml(pageRes.body, {
      target: opts.target,
      targetType: 'url',
      checks,
      robotsTxt,
      llmsTxt,
    });
  } else {
    const filePath = path.resolve(process.cwd(), opts.target);
    let html;
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) {
        process.stderr.write(`agentseo-check: target is not a file: "${opts.target}".\n`);
        return 2;
      }
      html = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      process.stderr.write(`agentseo-check: cannot read "${opts.target}": ${err.message}\n`);
      return 2;
    }

    report = auditHtml(html, {
      target: opts.target,
      targetType: 'file',
      checks,
    });
  }

  const format = opts.format || (process.stdout.isTTY ? 'text' : 'json');
  maybeHint(opts, process.env, Boolean(process.stdout.isTTY), process.stderr);

  if (format === 'json') {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else if (format === 'sarif') {
    process.stdout.write(formatSarif(report, pkg.version));
  } else {
    process.stdout.write(formatText(report));
  }

  return shouldFail(report, opts.failOn, opts.maxWarnings) ? 1 : 0;
}

if (require.main === module) {
  runCli().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`agentseo-check: unexpected error: ${err && err.message ? err.message : err}\n`);
      process.exitCode = 2;
    },
  );
}

module.exports = {
  HINT_LINE,
  maybeHint,
  parseArgs,
  runCli,
};
