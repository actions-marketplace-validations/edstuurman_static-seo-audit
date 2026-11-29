# static-seo-audit

Zero-dependency static site SEO, heading hierarchy, Open Graph, and Schema.org JSON-LD auditor for CI/CD pipelines.

Built with pure Node.js (`>=18.0.0`) — **zero runtime dependencies**, instant cold starts, and dual support for **CLI / ESM API**, **GitHub Actions**, and **GitLab CI/CD Components**.

## Features

- **Heading Hierarchy**: Enforces a single `<h1>` per page and ensures no heading levels are skipped (e.g. `<h1>` → `<h3>`), while allowing valid downward and upward transitions (`<h2>` → `<h3>` → `<h2>`).
- **Meta & Canonical Tags**: Verifies non-empty `<title>`, `<meta name="description">`, and `<link rel="canonical">` regardless of attribute ordering or quote style.
- **Open Graph Validation**: Checks `og:title`, `og:description`, and `og:image` (plus optional `og:url` via `--require-og-url`).
- **Image Accessibility**: Ensures every `<img>` element includes an `alt` attribute (allowing decorative `alt=""`).
- **Schema.org JSON-LD**: Validates JSON syntax, verifies `schema.org` `@context`, flattens `@graph` nodes, and enforces per-route `@type` requirements via `--schema-rule`.
- **Site Manifests**: Optional checks for `robots.txt`, `Sitemap:` directives + XML sitemaps (`sitemap.xml`, `sitemap-index.xml`, `sitemap-0.xml`), and `/llms.txt`.
- **Redirect Stub Handling**: Automatically skips meta-refresh redirect stubs (`http-equiv="refresh"` or `content="0;url=...`).

## Installation

```bash
npm install -D static-seo-audit
```

Or run directly with `npx`:

```bash
npx static-seo-audit --dist ./dist
```

## CLI Usage

```text
static-seo-audit [options]
```

### Options

| Option | Description |
| :--- | :--- |
| `--dist <dir>` | Directory containing built static HTML (default: `./dist`). |
| `--ignore <pattern>` | Path, basename, prefix, or glob to exclude (repeatable or comma-separated; default: `404.html`). |
| `--no-single-h1` | Allow zero or multiple `<h1>` elements per page. |
| `--no-heading-order` | Allow skipped heading levels. |
| `--no-og` | Disable Open Graph tag checks. |
| `--require-og-url` | Also require a non-empty `og:url` tag. |
| `--no-canonical` | Disable `<link rel="canonical">` check. |
| `--no-img-alt` | Disable `<img>` `alt` attribute check. |
| `--no-jsonld` | Disable Schema.org JSON-LD checks. |
| `--require-robots` | Require `robots.txt` in `dist`. |
| `--require-sitemap` | Require `Sitemap:` in `robots.txt` and `sitemap.xml` / `sitemap-index.xml` / `sitemap-0.xml`. |
| `--require-llms` | Require `/llms.txt` in `robots.txt` and `llms.txt` in `dist`. |
| `--schema-rule <regex>=<Type1,Type2>` | Require JSON-LD `@type` values for matching relative paths (repeatable). |
| `--json` | Output machine-readable JSON report. |
| `--quiet` | Suppress stdout when all checks pass. |
| `-v, --version` | Print version and exit. |
| `-h, --help` | Print help and exit. |

### CLI Examples

```bash
static-seo-audit \
  --dist ./dist \
  --require-robots \
  --require-sitemap \
  --require-llms \
  --schema-rule '^index\.html$=Person,WebSite' \
  --schema-rule '^blog/.+/index\.html$=BlogPosting'
```

## Programmatic ESM API

```js
import { auditDist, auditHtml, formatReport } from 'static-seo-audit';

const result = auditDist({
  distDir: './dist',
  ignore: ['404.html', 'admin/**'],
  requireRobots: true,
  requireSitemap: true,
  requireLlms: true,
  schemaRules: [
    { pattern: /^index\.html$/, types: ['WebSite'] },
    { pattern: /^blog\/.+\/index\.html$/, types: ['BlogPosting'] },
  ],
});

console.log(formatReport(result, 'text'));
if (!result.ok) process.exit(1);
```

## GitHub Composite Action

```yaml
- name: Run static SEO audit
  uses: edstuurman/static-seo-audit@v1
  with:
    dist-dir: ./dist
    require-robots: 'true'
    require-sitemap: 'true'
    require-llms: 'true'
    schema-rules: |
      ^index\.html$=Person,WebSite
      ^blog/.+/index\.html$=BlogPosting
```

## GitLab CI/CD Component

```yaml
include:
  - component: gitlab.com/edstuurman/static-seo-audit/audit@1.0.0
    inputs:
      stage: test
      dist_dir: ./dist
      require_robots: true
      require_sitemap: true
      require_llms: true
      schema_rules: |
        ^index\.html$=Person,WebSite
        ^blog/.+/index\.html$=BlogPosting
```

## License

[MIT](LICENSE)
