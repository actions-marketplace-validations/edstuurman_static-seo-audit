import fs from 'node:fs';
import path from 'node:path';

/**
 * Normalize a path to forward slashes without leading `./` or `/`.
 * @param {string} relativePath
 * @returns {string}
 */
function normalizeRelPath(relativePath) {
	const cleaned = String(relativePath || 'index.html')
		.replace(/\\/g, '/')
		.replace(/^(?:\.\/)+/, '')
		.replace(/^\/+/, '');
	return cleaned || 'index.html';
}

/**
 * Extract an HTML attribute value (double-quoted, single-quoted, or unquoted).
 * Uses a leading boundary so `data-alt` never matches `alt`.
 * @param {string} attrs
 * @param {string} name
 * @returns {string | null}
 */
function extractAttr(attrs, name) {
	const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\\`]+))`, 'i');
	const match = attrs.match(re);
	if (!match) return null;
	if (match[1] !== undefined) return match[1];
	if (match[2] !== undefined) return match[2];
	return match[3] !== undefined ? match[3] : null;
}

/**
 * Detect meta-refresh redirect stubs that should be skipped from SEO checks.
 * @param {string} html
 * @returns {boolean}
 */
function isRedirectStub(html) {
	return /http-equiv\s*=\s*["']?refresh["']?/i.test(html) || /content\s*=\s*["']\s*0\s*;\s*url=/i.test(html);
}

/**
 * Check whether a JSON-LD `@context` references schema.org.
 * @param {unknown} ctx
 * @returns {boolean}
 */
function hasSchemaOrgContext(ctx) {
	if (typeof ctx === 'string') return ctx.toLowerCase().includes('schema.org');
	if (Array.isArray(ctx)) return ctx.some(hasSchemaOrgContext);
	if (ctx && typeof ctx === 'object') return Object.values(ctx).some(hasSchemaOrgContext);
	return false;
}

/**
 * Collect `@type` values from an object or array of JSON-LD nodes.
 * @param {unknown} item
 * @param {Set<string>} target
 */
function collectTypes(item, target) {
	if (!item || typeof item !== 'object') return;
	const typeVal = /** @type {Record<string, unknown>} */ (item)['@type'];
	if (typeof typeVal === 'string') {
		target.add(typeVal);
	} else if (Array.isArray(typeVal)) {
		for (const entry of typeVal) {
			if (typeof entry === 'string') target.add(entry);
		}
	}
}

/**
 * Convert an ignore pattern (glob, prefix, relative path, or basename) into a predicate.
 * @param {string[]} patterns
 * @returns {(relPath: string) => boolean}
 */
function compileIgnoreMatcher(patterns) {
	const normalized = (Array.isArray(patterns) ? patterns : [])
		.map((p) => String(p).trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, ''))
		.filter(Boolean);

	if (normalized.length === 0) {
		return () => false;
	}

	const matchers = normalized.map((pattern) => {
		const hasGlob = /[*?]/.test(pattern);
		if (!hasGlob) {
			if (pattern.endsWith('/')) {
				return (relPath) => relPath.startsWith(pattern);
			}
			if (!pattern.includes('/')) {
				return (relPath, baseName) =>
					relPath === pattern || baseName === pattern || relPath.startsWith(`${pattern}/`);
			}
			return (relPath) => relPath === pattern || relPath.startsWith(`${pattern}/`);
		}

		// Escape regex metacharacters except glob wildcards `*` and `?`
		let regexStr = '';
		for (let i = 0; i < pattern.length; i += 1) {
			const ch = pattern[i];
			if (ch === '*') {
				if (pattern[i + 1] === '*') {
					if (pattern[i + 2] === '/') {
						regexStr += '(?:.*/)?';
						i += 2;
					} else {
						regexStr += '.*';
						i += 1;
					}
				} else {
					regexStr += '[^/]*';
				}
			} else if (ch === '?') {
				regexStr += '[^/]';
			} else if ('\\^$.|+()[]{}'.includes(ch)) {
				regexStr += `\\${ch}`;
			} else {
				regexStr += ch;
			}
		}

		const re = new RegExp(`^${regexStr}$`);
		if (!pattern.includes('/')) {
			return (relPath, baseName) => re.test(relPath) || re.test(baseName);
		}
		return (relPath) => re.test(relPath);
	});

	return (relPath) => {
		const baseName = path.posix.basename(relPath);
		return matchers.some((fn) => fn(relPath, baseName));
	};
}

/**
 * Audit a single HTML document against SEO, accessibility, Open Graph, and JSON-LD rules.
 *
 * @param {string} html
 * @param {string} [relativePath='index.html']
 * @param {import('./index.d.ts').AuditHtmlOptions} [options={}]
 * @returns {import('./index.d.ts').AuditHtmlResult}
 */
export function auditHtml(html, relativePath = 'index.html', options = {}) {
	const normPath = normalizeRelPath(relativePath);
	const {
		singleH1 = true,
		headingOrder = true,
		canonical = true,
		og = true,
		requireOgUrl = false,
		imgAlt = true,
		jsonLd = true,
		schemaRules = [],
	} = options;

	/** @type {import('./index.d.ts').AuditIssue[]} */
	const errors = [];
	/** @type {import('./index.d.ts').AuditIssue[]} */
	const warnings = [];

	if (isRedirectStub(html)) {
		return {
			ok: true,
			file: normPath,
			skippedRedirect: true,
			errors,
			warnings,
		};
	}

	// 1. Heading Hierarchy
	if (singleH1) {
		const h1Matches = [...html.matchAll(/<h1(?=\s|>)[^>]*>([\s\S]*?)<\/h1>/gi)];
		if (h1Matches.length === 0) {
			errors.push({ file: normPath, check: 'singleH1', message: 'Missing <h1> element.' });
		} else if (h1Matches.length > 1) {
			const texts = h1Matches.map((m) => m[1].replace(/<[^>]*>/g, '').trim()).join(' | ');
			errors.push({
				file: normPath,
				check: 'singleH1',
				message: `Multiple <h1> elements found (${h1Matches.length}): ${texts}`,
			});
		}
	}

	if (headingOrder) {
		const headingLevels = [...html.matchAll(/<h([1-6])(?=\s|>)[^>]*>/gi)].map((m) => parseInt(m[1], 10));
		let currentLevel = 0;
		for (const level of headingLevels) {
			if (currentLevel > 0 && level > currentLevel + 1) {
				errors.push({
					file: normPath,
					check: 'headingOrder',
					message: `Heading level skipped: <h${currentLevel}> followed directly by <h${level}>.`,
				});
			}
			currentLevel = level;
		}
	}

	// 2. <title> and <meta name="description">
	const titleMatch = html.match(/<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i);
	if (!titleMatch || !titleMatch[1].trim()) {
		errors.push({ file: normPath, check: 'title', message: 'Missing or empty <title> tag.' });
	}

	const metaTags = [...html.matchAll(/<meta\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)];
	let hasValidDescription = false;
	const ogValues = new Map();

	for (const tag of metaTags) {
		const attrs = tag[1];
		const nameAttr = extractAttr(attrs, 'name');
		const propAttr = extractAttr(attrs, 'property');
		const contentAttr = extractAttr(attrs, 'content');

		if (nameAttr && nameAttr.toLowerCase() === 'description' && contentAttr && contentAttr.trim()) {
			hasValidDescription = true;
		}

		if (propAttr && contentAttr !== null) {
			const propLower = propAttr.toLowerCase();
			if (propLower.startsWith('og:') && contentAttr.trim()) {
				ogValues.set(propLower, contentAttr.trim());
			}
		}
	}

	if (!hasValidDescription) {
		errors.push({
			file: normPath,
			check: 'description',
			message: 'Missing or empty <meta name="description"> tag.',
		});
	}

	// 3. Canonical URL
	if (canonical) {
		const linkTags = [...html.matchAll(/<link\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)];
		let hasCanonical = false;
		for (const tag of linkTags) {
			const attrs = tag[1];
			const relAttr = extractAttr(attrs, 'rel');
			const hrefAttr = extractAttr(attrs, 'href');
			if (
				relAttr &&
				relAttr
					.toLowerCase()
					.split(/\s+/)
					.includes('canonical') &&
				hrefAttr &&
				hrefAttr.trim()
			) {
				hasCanonical = true;
				break;
			}
		}
		if (!hasCanonical) {
			errors.push({
				file: normPath,
				check: 'canonical',
				message: 'Missing or empty <link rel="canonical"> tag.',
			});
		}
	}

	// 4. Open Graph Tags
	if (og) {
		if (!ogValues.get('og:title')) {
			errors.push({ file: normPath, check: 'og', message: 'Missing or empty og:title.' });
		}
		if (!ogValues.get('og:description')) {
			errors.push({ file: normPath, check: 'og', message: 'Missing or empty og:description.' });
		}
		if (!ogValues.get('og:image')) {
			errors.push({ file: normPath, check: 'og', message: 'Missing or empty og:image.' });
		}
		if (requireOgUrl && !ogValues.get('og:url')) {
			errors.push({ file: normPath, check: 'og', message: 'Missing or empty og:url.' });
		}
	}

	// 5. Image Alt Attributes
	if (imgAlt) {
		const imgTags = [...html.matchAll(/<img\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)];
		for (const img of imgTags) {
			const attrs = img[1];
			if (extractAttr(attrs, 'alt') === null) {
				errors.push({
					file: normPath,
					check: 'imgAlt',
					message: `<img> tag missing alt attribute: <img ${attrs.trim().slice(0, 50)}...>`,
				});
			}
		}
	}

	// 6. Schema.org JSON-LD
	if (jsonLd) {
		const scriptTags = [...html.matchAll(/<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script>/gi)];
		const jsonLdBodies = [];
		for (const tag of scriptTags) {
			const typeAttr = extractAttr(tag[1], 'type');
			if (typeAttr && typeAttr.toLowerCase().split(';')[0].trim() === 'application/ld+json') {
				jsonLdBodies.push(tag[2]);
			}
		}

		if (jsonLdBodies.length === 0) {
			errors.push({
				file: normPath,
				check: 'jsonLd',
				message: 'Missing Schema.org JSON-LD script block.',
			});
		} else {
			/** @type {unknown[]} */
			const combinedGraph = [];
			for (const body of jsonLdBodies) {
				try {
					const data = JSON.parse(body);
					const nodes = Array.isArray(data) ? data : [data];
					for (const node of nodes) {
						if (!node || typeof node !== 'object' || !hasSchemaOrgContext(node['@context'])) {
							errors.push({
								file: normPath,
								check: 'jsonLd',
								message: 'JSON-LD @context is not schema.org.',
							});
						}
						if (node && typeof node === 'object' && Array.isArray(node['@graph'])) {
							combinedGraph.push(...node['@graph']);
						} else {
							combinedGraph.push(node);
						}
					}
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					errors.push({
						file: normPath,
						check: 'jsonLd',
						message: `Invalid JSON in JSON-LD script: ${msg}`,
					});
				}
			}

			if (Array.isArray(schemaRules) && schemaRules.length > 0) {
				const presentTypes = new Set();
				for (const item of combinedGraph) {
					collectTypes(item, presentTypes);
				}

				for (const rule of schemaRules) {
					if (!rule || !rule.pattern || !Array.isArray(rule.types) || rule.types.length === 0) {
						continue;
					}
					const re = rule.pattern instanceof RegExp ? rule.pattern : new RegExp(rule.pattern);
					if (re.test(normPath)) {
						for (const requiredType of rule.types) {
							if (!presentTypes.has(requiredType)) {
								errors.push({
									file: normPath,
									check: 'schemaRules',
									message: `JSON-LD missing required @type "${requiredType}" (matched rule ${String(rule.pattern)}).`,
								});
							}
						}
					}
				}
			}
		}
	}

	return {
		ok: errors.length === 0,
		file: normPath,
		skippedRedirect: false,
		errors,
		warnings,
	};
}

/**
 * Recursively collect all `.html` files inside `dir` sorted lexicographically.
 * @param {string} rootDir
 * @param {string} currentDir
 * @param {string[]} out
 */
function collectHtmlFiles(rootDir, currentDir, out) {
	const entries = fs.readdirSync(currentDir, { withFileTypes: true });
	entries.sort((a, b) => a.name.localeCompare(b.name));
	for (const entry of entries) {
		const fullPath = path.join(currentDir, entry.name);
		if (entry.isDirectory()) {
			collectHtmlFiles(rootDir, fullPath, out);
		} else if (entry.isFile() && entry.name.endsWith('.html')) {
			out.push(path.relative(rootDir, fullPath));
		}
	}
}

/**
 * Audit a compiled static site directory (`dist/`).
 *
 * @param {import('./index.d.ts').AuditDistOptions} [options={}]
 * @returns {import('./index.d.ts').AuditDistResult}
 */
export function auditDist(options = {}) {
	const {
		distDir = './dist',
		ignore = ['404.html'],
		requireRobots = false,
		requireSitemap = false,
		requireLlms = false,
		...htmlOptions
	} = options;

	const resolvedDistDir = path.resolve(distDir);
	/** @type {import('./index.d.ts').AuditIssue[]} */
	const errors = [];
	/** @type {import('./index.d.ts').AuditIssue[]} */
	const warnings = [];
	/** @type {string[]} */
	const checkedFiles = [];

	if (!fs.existsSync(resolvedDistDir) || !fs.statSync(resolvedDistDir).isDirectory()) {
		errors.push({
			file: '.',
			check: 'distDir',
			message: `Dist directory does not exist: ${resolvedDistDir}`,
		});
		return {
			ok: false,
			pagesChecked: 0,
			redirectsSkipped: 0,
			errors,
			warnings,
			checkedFiles,
		};
	}

	const shouldIgnore = compileIgnoreMatcher(ignore);
	/** @type {string[]} */
	const htmlFiles = [];
	collectHtmlFiles(resolvedDistDir, resolvedDistDir, htmlFiles);

	let pagesChecked = 0;
	let redirectsSkipped = 0;

	for (const rawRel of htmlFiles) {
		const relPath = normalizeRelPath(rawRel);
		if (shouldIgnore(relPath)) continue;

		const fullPath = path.join(resolvedDistDir, rawRel);
		const html = fs.readFileSync(fullPath, 'utf8');
		const pageResult = auditHtml(html, relPath, htmlOptions);

		if (pageResult.skippedRedirect) {
			redirectsSkipped += 1;
			continue;
		}

		pagesChecked += 1;
		checkedFiles.push(relPath);
		errors.push(...pageResult.errors);
		warnings.push(...pageResult.warnings);
	}

	if (pagesChecked === 0 && redirectsSkipped === 0) {
		warnings.push({
			file: '.',
			check: 'pages',
			message: 'No HTML pages found to audit in dist directory.',
		});
	}

	// Site-level manifest checks: robots.txt, sitemap, llms.txt
	const robotsPath = path.join(resolvedDistDir, 'robots.txt');
	const robotsExists = fs.existsSync(robotsPath) && fs.statSync(robotsPath).isFile();
	const robotsTxt = robotsExists ? fs.readFileSync(robotsPath, 'utf8') : '';

	if (requireRobots && !robotsExists) {
		errors.push({
			file: 'robots.txt',
			check: 'requireRobots',
			message: 'Missing robots.txt in dist directory.',
		});
	}

	if (requireSitemap) {
		if (!robotsExists) {
			errors.push({
				file: 'robots.txt',
				check: 'requireSitemap',
				message: 'Missing robots.txt (required to verify Sitemap: directive).',
			});
		} else if (!/^\s*Sitemap:/im.test(robotsTxt)) {
			errors.push({
				file: 'robots.txt',
				check: 'requireSitemap',
				message: 'robots.txt missing Sitemap: directive.',
			});
		}

		const sitemapCandidates = ['sitemap.xml', 'sitemap-index.xml', 'sitemap-0.xml'];
		const hasSitemap = sitemapCandidates.some((name) => {
			const candidate = path.join(resolvedDistDir, name);
			return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
		});
		if (!hasSitemap) {
			errors.push({
				file: 'sitemap.xml',
				check: 'requireSitemap',
				message: 'Missing sitemap file (expected sitemap.xml, sitemap-index.xml, or sitemap-0.xml).',
			});
		}
	}

	if (requireLlms) {
		if (!robotsExists) {
			errors.push({
				file: 'robots.txt',
				check: 'requireLlms',
				message: 'Missing robots.txt (required to verify /llms.txt directive).',
			});
		} else if (!robotsTxt.includes('/llms.txt')) {
			errors.push({
				file: 'robots.txt',
				check: 'requireLlms',
				message: 'robots.txt missing /llms.txt directive.',
			});
		}

		const llmsPath = path.join(resolvedDistDir, 'llms.txt');
		if (!fs.existsSync(llmsPath) || !fs.statSync(llmsPath).isFile()) {
			errors.push({
				file: 'llms.txt',
				check: 'requireLlms',
				message: 'Missing llms.txt in dist directory.',
			});
		}
	}

	return {
		ok: errors.length === 0,
		pagesChecked,
		redirectsSkipped,
		errors,
		warnings,
		checkedFiles,
	};
}

/**
 * Format an audit result as human-readable text or JSON.
 *
 * @param {import('./index.d.ts').AuditDistResult} result
 * @param {'text' | 'json'} [format='text']
 * @returns {string}
 */
export function formatReport(result, format = 'text') {
	if (format === 'json') {
		return JSON.stringify(result, null, 2);
	}

	const lines = [
		`Scanned ${result.pagesChecked} HTML page(s) (${result.redirectsSkipped} redirect stub(s) skipped).`,
	];

	if (result.warnings.length > 0) {
		lines.push('', `Warnings (${result.warnings.length}):`);
		for (const warn of result.warnings) {
			lines.push(`  - [${warn.file}] (${warn.check}) ${warn.message}`);
		}
	}

	if (result.errors.length > 0) {
		lines.push('', `Found ${result.errors.length} SEO audit error(s):`);
		for (const err of result.errors) {
			lines.push(`  - [${err.file}] (${err.check}) ${err.message}`);
		}
	} else {
		lines.push('All audited pages satisfy SEO, heading, Open Graph, and JSON-LD checks.');
	}

	return lines.join('\n');
}
