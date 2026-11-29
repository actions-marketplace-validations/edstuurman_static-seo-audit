import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditHtml, auditDist, formatReport } from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '../bin/static-seo-audit.mjs');

function makeValidHtml(overrides = {}) {
	const {
		title = '<title>Example Page</title>',
		description = '<meta name="description" content="A valid meta description." />',
		canonical = '<link rel="canonical" href="https://example.com/" />',
		og = [
			'<meta property="og:title" content="Example Page" />',
			'<meta property="og:description" content="A valid OG description." />',
			'<meta property="og:image" content="https://example.com/og.jpg" />',
		].join('\n    '),
		jsonLd = `<script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@graph": [
          { "@type": "WebSite", "name": "Example", "url": "https://example.com/" },
          { "@type": "Person", "name": "Jane Doe" }
        ]
      }
    </script>`,
		body = '<h1>Main Heading</h1>\n  <h2>Section</h2>\n  <h3>Subsection</h3>\n  <h2>Second Section</h2>\n  <img src="/hero.jpg" alt="Hero image" />',
	} = overrides;

	return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    ${title}
    ${description}
    ${canonical}
    ${og}
    ${jsonLd}
  </head>
  <body>
    ${body}
  </body>
</html>`;
}

function withTempDist(setupFn, testFn) {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-seo-audit-'));
	try {
		setupFn(tmpDir);
		return testFn(tmpDir);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

describe('auditHtml()', () => {
	it('passes on a valid HTML page with @graph JSON-LD and valid heading transitions', () => {
		const res = auditHtml(makeValidHtml(), 'index.html');
		assert.equal(res.ok, true);
		assert.equal(res.skippedRedirect, false);
		assert.deepEqual(res.errors, []);
	});

	it('skips meta-refresh redirect stubs', () => {
		const redirectHtml1 = '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=/new/" /></head></html>';
		const redirectHtml2 = '<!doctype html><html><head><meta content="0;url=/new/" /></head></html>';

		const res1 = auditHtml(redirectHtml1, 'old/index.html');
		const res2 = auditHtml(redirectHtml2, 'legacy/index.html');
		assert.equal(res1.ok, true);
		assert.equal(res1.skippedRedirect, true);
		assert.equal(res2.ok, true);
		assert.equal(res2.skippedRedirect, true);
	});

	it('enforces singleH1 and respects singleH1: false', () => {
		const noH1 = makeValidHtml({ body: '<h2>Sub</h2>' });
		const multiH1 = makeValidHtml({ body: '<h1>First</h1><h1>Second</h1>' });

		assert.equal(auditHtml(noH1).errors.some((e) => e.check === 'singleH1'), true);
		assert.equal(auditHtml(multiH1).errors.some((e) => e.check === 'singleH1'), true);
		assert.equal(auditHtml(noH1, 'index.html', { singleH1: false }).errors.some((e) => e.check === 'singleH1'), false);
		assert.equal(auditHtml(multiH1, 'index.html', { singleH1: false }).errors.some((e) => e.check === 'singleH1'), false);
	});

	it('detects skipped heading levels while allowing valid downward/upward transitions', () => {
		const skipped = makeValidHtml({ body: '<h1>Title</h1><h3>Skipped h2</h3>' });
		const res = auditHtml(skipped);
		assert.equal(res.ok, false);
		assert.equal(res.errors.some((e) => e.check === 'headingOrder'), true);

		const disabled = auditHtml(skipped, 'index.html', { headingOrder: false });
		assert.equal(disabled.ok, true);
	});

	it('supports reversed attribute order and single quotes for meta description, canonical, and OG tags', () => {
		const reversedHtml = makeValidHtml({
			description: "<meta content='Reversed description' name='description' data-extra='1'>",
			canonical: "<link href='https://example.com/post/' rel='canonical'>",
			og: [
				"<meta content='OG Title' property='og:title'>",
				"<meta content='OG Description' property='og:description'>",
				"<meta content='https://example.com/img.png' property='og:image'>",
				"<meta content='https://example.com/post/' property='og:url'>",
			].join('\n'),
		});

		const res = auditHtml(reversedHtml, 'post/index.html', { requireOgUrl: true });
		assert.equal(res.ok, true, JSON.stringify(res.errors));
	});

	it('flags missing og:url only when requireOgUrl is true', () => {
		const html = makeValidHtml();
		assert.equal(auditHtml(html, 'index.html', { requireOgUrl: false }).ok, true);
		const strict = auditHtml(html, 'index.html', { requireOgUrl: true });
		assert.equal(strict.ok, false);
		assert.equal(strict.errors.some((e) => e.check === 'og' && e.message.includes('og:url')), true);
	});

	it('allows empty alt="" for decorative images but flags missing alt or data-alt only', () => {
		const decorative = makeValidHtml({ body: '<h1>Title</h1><img src="/dot.svg" alt="">' });
		assert.equal(auditHtml(decorative).ok, true);

		const missingAlt = makeValidHtml({ body: '<h1>Title</h1><img src="/pic.jpg" data-alt="ignore">' });
		const res = auditHtml(missingAlt);
		assert.equal(res.ok, false);
		assert.equal(res.errors.some((e) => e.check === 'imgAlt'), true);
	});

	it('validates JSON-LD syntax, schema.org @context, @graph flattening, and schemaRules', () => {
		const badJson = makeValidHtml({ jsonLd: '<script type="application/ld+json">{ bad json }</script>' });
		assert.equal(auditHtml(badJson).errors.some((e) => e.check === 'jsonLd'), true);

		const badContext = makeValidHtml({
			jsonLd: '<script type="application/ld+json">{"@context":"https://example.com","@type":"Thing"}</script>',
		});
		assert.equal(auditHtml(badContext).errors.some((e) => e.check === 'jsonLd'), true);

		const multiType = makeValidHtml({
			jsonLd: '<script type="application/ld+json">{"@context":"https://schema.org","@type":["Article","BlogPosting"]}</script>',
		});
		const passRule = auditHtml(multiType, 'blog/post-1/index.html', {
			schemaRules: [{ pattern: /^blog\/.+\/index\.html$/, types: ['BlogPosting'] }],
		});
		assert.equal(passRule.ok, true);

		const failRule = auditHtml(multiType, 'about/index.html', {
			schemaRules: [{ pattern: '^about/index\\.html$', types: ['FAQPage'] }],
		});
		assert.equal(failRule.ok, false);
		assert.equal(failRule.errors.some((e) => e.check === 'schemaRules'), true);
	});
});

describe('auditDist()', () => {
	it('audits directory recursively, ignores 404.html by default, and checks robots/sitemap/llms', () => {
		withTempDist(
			(dir) => {
				fs.mkdirSync(path.join(dir, 'blog'), { recursive: true });
				fs.writeFileSync(path.join(dir, 'index.html'), makeValidHtml());
				fs.writeFileSync(path.join(dir, 'blog', 'post.html'), makeValidHtml());
				fs.writeFileSync(path.join(dir, '404.html'), '<html><body>Broken page</body></html>');
				fs.writeFileSync(
					path.join(dir, 'robots.txt'),
					'User-agent: *\nAllow: /\nSitemap: https://example.com/sitemap-0.xml\n# /llms.txt\n',
				);
				fs.writeFileSync(path.join(dir, 'sitemap-0.xml'), '<urlset></urlset>');
				fs.writeFileSync(path.join(dir, 'llms.txt'), '# Example\n');
			},
			(dir) => {
				const res = auditDist({
					distDir: dir,
					requireRobots: true,
					requireSitemap: true,
					requireLlms: true,
				});
				assert.equal(res.ok, true, JSON.stringify(res.errors));
				assert.equal(res.pagesChecked, 2);
				assert.deepEqual(res.checkedFiles, ['blog/post.html', 'index.html']);
			},
		);
	});

	it('supports custom ignore globs and prefixes', () => {
		withTempDist(
			(dir) => {
				fs.mkdirSync(path.join(dir, 'drafts'), { recursive: true });
				fs.writeFileSync(path.join(dir, 'index.html'), makeValidHtml());
				fs.writeFileSync(path.join(dir, 'drafts', 'wip.html'), '<html><body>WIP</body></html>');
			},
			(dir) => {
				const res = auditDist({ distDir: dir, ignore: ['404.html', 'drafts/**'] });
				assert.equal(res.ok, true);
				assert.equal(res.pagesChecked, 1);
			},
		);
	});

	it('reports errors when required robots.txt, sitemap, or llms.txt are missing', () => {
		withTempDist(
			(dir) => {
				fs.writeFileSync(path.join(dir, 'index.html'), makeValidHtml());
			},
			(dir) => {
				const res = auditDist({
					distDir: dir,
					requireRobots: true,
					requireSitemap: true,
					requireLlms: true,
				});
				assert.equal(res.ok, false);
				assert.equal(res.errors.some((e) => e.check === 'requireRobots'), true);
				assert.equal(res.errors.some((e) => e.check === 'requireSitemap'), true);
				assert.equal(res.errors.some((e) => e.check === 'requireLlms'), true);
			},
		);
	});

	it('returns structured failure if distDir does not exist', () => {
		const res = auditDist({ distDir: path.join(os.tmpdir(), 'non-existent-seo-audit-dir-12345') });
		assert.equal(res.ok, false);
		assert.equal(res.errors[0].check, 'distDir');
	});
});

describe('formatReport() & CLI', () => {
	it('formats text and json reports', () => {
		const sample = {
			ok: false,
			pagesChecked: 1,
			redirectsSkipped: 0,
			errors: [{ file: 'index.html', check: 'title', message: 'Missing or empty <title> tag.' }],
			warnings: [],
			checkedFiles: ['index.html'],
		};
		const text = formatReport(sample, 'text');
		assert.match(text, /Scanned 1 HTML page/);
		assert.match(text, /\[index\.html\] \(title\)/);

		const json = JSON.parse(formatReport(sample, 'json'));
		assert.equal(json.ok, false);
		assert.equal(json.errors.length, 1);
	});

	it('runs CLI cleanly with exit code 0 on pass and 1 on fail', () => {
		withTempDist(
			(dir) => {
				fs.writeFileSync(path.join(dir, 'index.html'), makeValidHtml());
				fs.writeFileSync(path.join(dir, 'robots.txt'), 'Sitemap: https://example.com/sitemap.xml\n');
				fs.writeFileSync(path.join(dir, 'sitemap.xml'), '<urlset></urlset>');
			},
			(dir) => {
				const pass = spawnSync(
					process.execPath,
					[
						BIN_PATH,
						'--dist',
						dir,
						'--require-robots',
						'--require-sitemap',
						'--schema-rule',
						'^index\\.html$=WebSite,Person',
						'--json',
					],
					{ encoding: 'utf8' },
				);
				assert.equal(pass.status, 0, pass.stderr);
				const parsed = JSON.parse(pass.stdout);
				assert.equal(parsed.ok, true);
				assert.equal(parsed.pagesChecked, 1);

				const fail = spawnSync(
					process.execPath,
					[BIN_PATH, '--dist', dir, '--require-llms', '--json'],
					{ encoding: 'utf8' },
				);
				assert.equal(fail.status, 1);
				const failParsed = JSON.parse(fail.stdout);
				assert.equal(failParsed.ok, false);
			},
		);
	});

	it('prints help and version flags', () => {
		const help = spawnSync(process.execPath, [BIN_PATH, '--help'], { encoding: 'utf8' });
		assert.equal(help.status, 0);
		assert.match(help.stdout, /Usage:/);

		const ver = spawnSync(process.execPath, [BIN_PATH, '--version'], { encoding: 'utf8' });
		assert.equal(ver.status, 0);
		assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+/);
	});
});
