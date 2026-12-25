'use strict';

const ALL_CHECKS = Object.freeze([
  'meta',
  'og',
  'jsonld',
  'headings',
  'canonical',
  'robots',
  'llms',
]);

const ENTITY_MAP = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

function decodeEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/gi, (m) => ENTITY_MAP[m.toLowerCase()] || m)
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    });
}

function stripComments(html) {
  return String(html || '').replace(/<!--[\s\S]*?-->/g, ' ');
}

function stripNonRendered(html) {
  return stripComments(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/gi, ' ');
}

function parseAttributes(attrString) {
  const attrs = Object.create(null);
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\`]+)))?/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    const key = m[1].toLowerCase();
    const rawVal = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '';
    attrs[key] = decodeEntities(rawVal).trim();
  }
  return attrs;
}

function parseTags(html, tagName) {
  const re = new RegExp(`<${tagName}\\b([^>]*)>`, 'gi');
  const results = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    results.push({ attrs: parseAttributes(m[1] || ''), index: m.index, raw: m[0] });
  }
  return results;
}

function extractTextContent(htmlFragment) {
  return decodeEntities(String(htmlFragment || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function isAbsoluteHttpUrl(value) {
  if (!value || typeof value !== 'string') return false;
  try {
    const u = new URL(value);
    return (u.protocol === 'https:' || u.protocol === 'http:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function isHttpsUrl(value) {
  if (!isAbsoluteHttpUrl(value)) return false;
  return new URL(value).protocol === 'https:';
}

function checkJsonLd(commentStrippedHtml, findings) {
  const scriptTagRe = /<script\b([^>]*)>|<\/script\s*>/gi;
  const blocks = [];
  let openLdJson = null;
  let unbalancedCount = 0;
  let m;

  while ((m = scriptTagRe.exec(commentStrippedHtml)) !== null) {
    const isClose = m[0].toLowerCase().startsWith('</');
    if (!isClose) {
      const attrs = parseAttributes(m[1] || '');
      const typeVal = (attrs.type || '').toLowerCase().split(';')[0].trim();
      if (openLdJson) {
        unbalancedCount += 1;
        openLdJson = null;
      }
      if (typeVal === 'application/ld+json') {
        openLdJson = { contentStart: m.index + m[0].length };
      }
    } else if (openLdJson) {
      blocks.push(commentStrippedHtml.slice(openLdJson.contentStart, m.index).trim());
      openLdJson = null;
    }
  }

  if (openLdJson) {
    unbalancedCount += 1;
  }

  if (unbalancedCount > 0) {
    findings.push({
      check: 'jsonld',
      rule: 'jsonld-unbalanced',
      severity: 'error',
      message: `Found ${unbalancedCount} unbalanced <script type="application/ld+json"> tag(s).`,
    });
  }

  if (blocks.length === 0 && unbalancedCount === 0) {
    findings.push({
      check: 'jsonld',
      rule: 'jsonld-missing',
      severity: 'warning',
      message: 'No <script type="application/ld+json"> structured data block found.',
    });
    return 0;
  }

  blocks.forEach((raw, idx) => {
    const label = `JSON-LD block #${idx + 1}`;
    if (!raw) {
      findings.push({
        check: 'jsonld',
        rule: 'jsonld-empty',
        severity: 'error',
        message: `${label} is empty.`,
      });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      findings.push({
        check: 'jsonld',
        rule: 'jsonld-invalid',
        severity: 'error',
        message: `${label} contains invalid JSON: ${err.message}`,
      });
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      findings.push({
        check: 'jsonld',
        rule: 'jsonld-invalid-root',
        severity: 'error',
        message: `${label} root value must be a JSON object or array.`,
      });
      return;
    }

    const items = Array.isArray(parsed) ? parsed : [parsed];
    let hasContext = false;
    let hasType = false;
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      if (item['@context']) hasContext = true;
      if (item['@type']) hasType = true;
      if (Array.isArray(item['@graph'])) {
        if (item['@graph'].some((node) => node && typeof node === 'object' && node['@type'])) {
          hasType = true;
        }
      }
    }

    if (!hasContext) {
      findings.push({
        check: 'jsonld',
        rule: 'jsonld-missing-context',
        severity: 'warning',
        message: `${label} is missing @context.`,
      });
    }
    if (!hasType) {
      findings.push({
        check: 'jsonld',
        rule: 'jsonld-missing-type',
        severity: 'warning',
        message: `${label} is missing @type.`,
      });
    }
  });

  return blocks.length;
}

function auditRobotsTxt(content, statusCode) {
  const findings = [];
  if (statusCode === 404 || statusCode === 410 || content === null || content === undefined) {
    findings.push({
      check: 'robots',
      rule: 'robots-txt-missing',
      severity: 'warning',
      message: 'robots.txt was not found (HTTP ' + (statusCode || 'missing') + ').',
    });
    return findings;
  }
  const text = String(content).trim();
  if (!text) {
    findings.push({
      check: 'robots',
      rule: 'robots-txt-empty',
      severity: 'warning',
      message: 'robots.txt is empty.',
    });
    return findings;
  }

  let inWildcardAgent = false;
  let sawDirectiveSinceAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();

    if (key === 'user-agent') {
      if (sawDirectiveSinceAgent) {
        inWildcardAgent = false;
        sawDirectiveSinceAgent = false;
      }
      if (val === '*') {
        inWildcardAgent = true;
      }
    } else if (key === 'disallow') {
      sawDirectiveSinceAgent = true;
      if (inWildcardAgent && val === '/') {
        findings.push({
          check: 'robots',
          rule: 'robots-txt-disallow-all',
          severity: 'error',
          message: 'robots.txt blocks all crawlers under User-agent: * with Disallow: /.',
        });
        break;
      }
    } else {
      sawDirectiveSinceAgent = true;
    }
  }

  return findings;
}

function auditLlmsTxt(content, statusCode) {
  const findings = [];
  if (statusCode === 404 || statusCode === 410 || content === null || content === undefined) {
    findings.push({
      check: 'llms',
      rule: 'llms-txt-missing',
      severity: 'warning',
      message: 'llms.txt was not found (HTTP ' + (statusCode || 'missing') + ').',
    });
    return findings;
  }
  const text = String(content).trim();
  if (!text) {
    findings.push({
      check: 'llms',
      rule: 'llms-txt-empty',
      severity: 'warning',
      message: 'llms.txt is empty.',
    });
    return findings;
  }
  if (!/^#\s+\S+/m.test(text)) {
    findings.push({
      check: 'llms',
      rule: 'llms-txt-no-heading',
      severity: 'warning',
      message: 'llms.txt is missing a top-level Markdown heading (# Site Name).',
    });
  }
  return findings;
}

function computeScore(findings) {
  let score = 100;
  for (const f of findings) {
    if (f.severity === 'error') score -= 15;
    else if (f.severity === 'warning') score -= 5;
  }
  return Math.max(0, Math.min(100, score));
}

function summarize(findings) {
  let errors = 0;
  let warnings = 0;
  for (const f of findings) {
    if (f.severity === 'error') errors += 1;
    else if (f.severity === 'warning') warnings += 1;
  }
  return { errors, warnings, total: errors + warnings };
}

function auditHtml(html, options = {}) {
  const target = options.target || '<inline>';
  const targetType = options.targetType || 'file';
  const enabledChecks = new Set(
    Array.isArray(options.checks) && options.checks.length > 0 ? options.checks : ALL_CHECKS,
  );
  const findings = [];

  const commentStripped = stripComments(html);
  const cleaned = stripNonRendered(html);
  const metaTags = parseTags(cleaned, 'meta');
  const linkTags = parseTags(cleaned, 'link');

  const metaInfo = {
    title: '',
    description: '',
    canonical: '',
    ogTitle: '',
    ogImage: '',
    h1Count: 0,
    jsonLdCount: 0,
    noindex: false,
  };

  // meta: title & description
  const titleMatch = cleaned.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  metaInfo.title = titleMatch ? extractTextContent(titleMatch[1]) : '';
  const descTag = metaTags.find((t) => (t.attrs.name || '').toLowerCase() === 'description');
  metaInfo.description = descTag ? (descTag.attrs.content || '') : '';

  if (enabledChecks.has('meta')) {
    if (!metaInfo.title) {
      findings.push({
        check: 'meta',
        rule: 'title-missing',
        severity: 'error',
        message: 'Missing or empty <title> element.',
      });
    } else if (metaInfo.title.length < 30 || metaInfo.title.length > 65) {
      findings.push({
        check: 'meta',
        rule: 'title-length',
        severity: 'warning',
        message: `<title> length is ${metaInfo.title.length} chars (recommended 30-65).`,
      });
    }

    if (!metaInfo.description) {
      findings.push({
        check: 'meta',
        rule: 'description-missing',
        severity: 'error',
        message: 'Missing or empty <meta name="description"> tag.',
      });
    } else if (metaInfo.description.length < 70 || metaInfo.description.length > 160) {
      findings.push({
        check: 'meta',
        rule: 'description-length',
        severity: 'warning',
        message: `Meta description length is ${metaInfo.description.length} chars (recommended 70-160).`,
      });
    }
  }

  // headings: single non-empty H1
  const h1Matches = [...cleaned.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi)];
  const nonEmptyH1s = h1Matches.map((m) => extractTextContent(m[1])).filter(Boolean);
  metaInfo.h1Count = nonEmptyH1s.length;

  if (enabledChecks.has('headings')) {
    if (nonEmptyH1s.length === 0) {
      findings.push({
        check: 'headings',
        rule: 'h1-missing',
        severity: 'error',
        message: 'Missing or empty <h1> heading.',
      });
    } else if (nonEmptyH1s.length > 1) {
      findings.push({
        check: 'headings',
        rule: 'h1-multiple',
        severity: 'warning',
        message: `Found ${nonEmptyH1s.length} <h1> headings (expected exactly 1).`,
      });
    }
  }

  // canonical: absolute URL
  const canonicalTag = linkTags.find((t) => {
    const rel = (t.attrs.rel || '').toLowerCase().split(/\s+/);
    return rel.includes('canonical');
  });
  metaInfo.canonical = canonicalTag ? (canonicalTag.attrs.href || '') : '';

  if (enabledChecks.has('canonical')) {
    if (!metaInfo.canonical) {
      findings.push({
        check: 'canonical',
        rule: 'canonical-missing',
        severity: 'error',
        message: 'Missing <link rel="canonical"> tag.',
      });
    } else if (!isAbsoluteHttpUrl(metaInfo.canonical)) {
      findings.push({
        check: 'canonical',
        rule: 'canonical-not-absolute',
        severity: 'error',
        message: `Canonical URL must be an absolute http(s):// URL (got "${metaInfo.canonical}").`,
      });
    } else if (!isHttpsUrl(metaInfo.canonical)) {
      findings.push({
        check: 'canonical',
        rule: 'canonical-not-https',
        severity: 'warning',
        message: `Canonical URL uses http:// instead of https:// ("${metaInfo.canonical}").`,
      });
    }
  }

  // og: og:title & absolute og:image
  const ogTitleTag = metaTags.find((t) => (t.attrs.property || '').toLowerCase() === 'og:title');
  const ogImageTag = metaTags.find((t) => (t.attrs.property || '').toLowerCase() === 'og:image');
  metaInfo.ogTitle = ogTitleTag ? (ogTitleTag.attrs.content || '') : '';
  metaInfo.ogImage = ogImageTag ? (ogImageTag.attrs.content || '') : '';

  if (enabledChecks.has('og')) {
    if (!metaInfo.ogTitle) {
      findings.push({
        check: 'og',
        rule: 'og-title-missing',
        severity: 'warning',
        message: 'Missing <meta property="og:title"> tag.',
      });
    }
    if (!metaInfo.ogImage) {
      findings.push({
        check: 'og',
        rule: 'og-image-missing',
        severity: 'warning',
        message: 'Missing <meta property="og:image"> tag.',
      });
    } else if (!isAbsoluteHttpUrl(metaInfo.ogImage)) {
      findings.push({
        check: 'og',
        rule: 'og-image-not-absolute',
        severity: 'error',
        message: `og:image URL must be an absolute http(s):// URL (got "${metaInfo.ogImage}").`,
      });
    } else if (!isHttpsUrl(metaInfo.ogImage)) {
      findings.push({
        check: 'og',
        rule: 'og-image-not-https',
        severity: 'warning',
        message: `og:image URL uses http:// instead of https:// ("${metaInfo.ogImage}").`,
      });
    }
  }

  // jsonld: balanced and valid JSON-LD
  if (enabledChecks.has('jsonld')) {
    metaInfo.jsonLdCount = checkJsonLd(commentStripped, findings);
  }

  // robots: stray meta noindex check
  const robotsMetaTags = metaTags.filter((t) => {
    const name = (t.attrs.name || '').toLowerCase();
    return name === 'robots' || name === 'googlebot';
  });
  const hasNoindex = robotsMetaTags.some((t) =>
    /\bnoindex\b/i.test(t.attrs.content || ''),
  );
  metaInfo.noindex = hasNoindex;

  if (enabledChecks.has('robots') && hasNoindex) {
    findings.push({
      check: 'robots',
      rule: 'meta-robots-noindex',
      severity: 'error',
      message: 'Found stray noindex directive in <meta name="robots"> / <meta name="googlebot">.',
    });
  }

  if (enabledChecks.has('robots') && options.robotsTxt) {
    findings.push(...auditRobotsTxt(options.robotsTxt.body, options.robotsTxt.status));
  }

  if (enabledChecks.has('llms') && options.llmsTxt) {
    findings.push(...auditLlmsTxt(options.llmsTxt.body, options.llmsTxt.status));
  }

  const checksRun = ALL_CHECKS.filter((c) => enabledChecks.has(c));
  const summary = summarize(findings);

  return {
    target,
    targetType,
    score: computeScore(findings),
    checksRun,
    summary,
    findings,
    meta: metaInfo,
  };
}

function shouldFail(report, failOn = 'error', maxWarnings = null) {
  if (maxWarnings !== null && report.summary.warnings > maxWarnings) {
    return true;
  }
  if (failOn === 'never') return false;
  if (failOn === 'warning') return report.summary.errors > 0 || report.summary.warnings > 0;
  return report.summary.errors > 0;
}

function formatText(report) {
  const lines = [];
  lines.push(`agentseo-check: ${report.target} (score ${report.score}/100)`);
  lines.push(
    `checks: ${report.checksRun.join(', ')} | errors: ${report.summary.errors} | warnings: ${report.summary.warnings}`,
  );
  if (report.findings.length === 0) {
    lines.push('PASS: no issues found.');
  } else {
    for (const f of report.findings) {
      lines.push(`[${f.severity.toUpperCase()}] ${f.check}/${f.rule}: ${f.message}`);
    }
  }
  return lines.join('\n') + '\n';
}

function formatSarif(report, version) {
  const results = report.findings.map((f) => ({
    ruleId: `${f.check}/${f.rule}`,
    level: f.severity === 'error' ? 'error' : 'warning',
    message: { text: f.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: report.target },
        },
      },
    ],
  }));
  return JSON.stringify(
    {
      $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'agentseo-check',
              version: version || '0.1.0',
              informationUri: 'https://github.com/applecore2002-sketch/agentseo-check',
            },
          },
          results,
        },
      ],
    },
    null,
    2,
  ) + '\n';
}

module.exports = {
  ALL_CHECKS,
  auditHtml,
  auditRobotsTxt,
  auditLlmsTxt,
  shouldFail,
  formatText,
  formatSarif,
  decodeEntities,
  isAbsoluteHttpUrl,
};
