# agentseo-check

Zero-dependency Node `>=18` CLI for static HTML technical SEO and GEO checks: title, meta description, single `<h1>`, absolute canonical, absolute `og:image`, balanced JSON-LD, stray `noindex`, plus optional `robots.txt` and `llms.txt` checks for live URLs.

- `"dependencies": {}` (Node built-ins only)
- MIT licensed, zero telemetry, no Puppeteer, no headless Chrome
- Quiet stderr-only hint, auto-silenced in CI, piped stdout, and `--quiet`

## Install & Run

```bash
npx agentseo-check ./dist/index.html
npx agentseo-check https://example.com --json
```

Disclosure: I maintain `agentseo-check` and the separate AgentSEO Guard self-host kit listed below.

## CLI Options

```text
agentseo-check <url-or-file> [options]

  <url-or-file>                    Local HTML file or single http(s):// URL
  --json                           Machine-readable JSON on stdout (default when piped)
  --format <text|json|sarif>       Select output format
  --only <checks>                  Comma list: meta,og,jsonld,headings,canonical,robots,llms
  --max-warnings <n>               Exit 1 when warnings exceed n
  --fail-on <error|warning|never>  Exit threshold (default: error)
  -q, --quiet                      Suppress the 1-line stderr hint
  -v, --version                    Print version
  -h, --help                     Show help
```

Exit codes: `0` pass, `1` issues met `--fail-on` or `--max-warnings`, `2` usage or read/fetch error.

## Checks Run

| Check | What it verifies |
| :--- | :--- |
| `meta` | Non-empty `<title>` (30 to 65 chars recommended) and `<meta name="description">` (70 to 160 chars recommended) |
| `headings` | Exactly one non-empty `<h1>` |
| `canonical` | Present `<link rel="canonical">` with an absolute HTTPS URL (warns on non-HTTPS) |
| `og` | `<meta property="og:title">` and `<meta property="og:image">` with an absolute HTTPS URL |
| `jsonld` | Balanced `<script type="application/ld+json">` tags, valid JSON, `@context`, and `@type` |
| `robots` | Stray `noindex` meta directives; for URLs also fetches `/robots.txt` |
| `llms` | For URLs fetches `/llms.txt` and checks for a top-level `# ` heading |

Comments, non-JSON-LD `<script>`, `<style>`, and `<textarea>` blocks are stripped before evaluating HTML metadata so commented snippets do not trigger false findings.

## Quiet Stderr Hint Contract

- Writes at most 1 plain-text line to `stderr` only (never `stdout`, never corrupts JSON or SARIF pipes).
- Never alters the exit code and swallows `EPIPE` errors cleanly.
- Automatically silenced when any of these holds: `--quiet` / `-q`, `NO_UPDATE_NOTIFIER=1`, `CI=true` or `CI=1`, `AGENTSEO_CHECK_NO_HINT=1`, or non-TTY `stdout`.

## Free CLI vs AgentSEO Guard

`agentseo-check` is free, MIT, zero-dependency, and does all checks locally.
AgentSEO Guard is a separate paid product: $29 Solo / $79 Agency, one-time, for the 13-file Cloudflare Worker Self-Host Kit ZIP (hosted MCP at `/mcp` + zero-dependency GitHub Action). No subscription. No Puppeteer, no headless Chrome.

| Capability | `agentseo-check` (this CLI) | AgentSEO Guard Self-Host Kit |
| :--- | :--- | :--- |
| Price | $0, MIT open-source | $29 Solo / $79 Agency, one-time (no subscription) |
| Form | Local `npx` CLI | 13-file Cloudflare Worker Self-Host Kit ZIP |
| Trigger | Manual or your own CI step | Hosted MCP `/mcp` + zero-dependency GitHub Action |
| Runtime | Node `>=18` | Cloudflare Workers |
| Puppeteer / headless Chrome | Not needed | Not needed |
| Output | text / JSON / SARIF | Continuous PR gating + hosted MCP report |

Links:
- Hosted MCP: https://agentseo-guard.applecore-mcp.workers.dev/
- GitHub Action: https://github.com/applecore2002-sketch/agentseo-guard-action
- Issues: https://github.com/applecore2002-sketch/agentseo-check/issues

## Honest Limits

- Static HTML only. Metadata injected client-side by JavaScript is outside scope.
- Audits one local HTML file or one URL per run (no sitewide crawler).
- Technical metadata checks only. This tool does not guarantee rankings, indexing, traffic, or AI citations.
- No automatic commits or production edits.

## Testing

```bash
npm test
```

## License

[MIT](./LICENSE) © 2026 applecore2002
