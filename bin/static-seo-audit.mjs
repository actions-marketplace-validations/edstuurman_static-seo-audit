#!/usr/bin/env node
import fs from 'node:fs';
import { auditDist, formatReport } from '../src/index.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function printHelp() {
	console.log(`static-seo-audit v${pkg.version}
${pkg.description}

Usage:
  static-seo-audit [options]

Options:
  --dist <dir>                        Directory containing built static HTML (default: "./dist")
  --ignore <pattern>                  Ignore pattern (path, basename, prefix, or glob; repeatable or comma-separated; default: "404.html")
  --no-single-h1                      Allow zero or multiple <h1> elements per page
  --no-heading-order                  Allow skipped heading levels (e.g. <h1> followed by <h3>)
  --no-og                             Disable Open Graph tag checks (og:title, og:description, og:image)
  --require-og-url                    Require non-empty og:url meta tag when Open Graph checks are enabled
  --no-canonical                      Disable <link rel="canonical"> check
  --no-img-alt                        Disable <img> alt attribute check
  --no-jsonld                         Disable Schema.org JSON-LD checks
  --require-robots                    Require robots.txt in dist directory
  --require-sitemap                   Require Sitemap: directive in robots.txt and sitemap XML file in dist
  --require-llms                      Require /llms.txt directive in robots.txt and llms.txt in dist
  --schema-rule <regex>=<Type1,Type2> Require specific JSON-LD @type(s) for matching relative paths (repeatable)
  --json                              Print machine-readable JSON output to stdout
  --quiet                             Suppress standard output when all checks pass
  -v, --version                       Print version number and exit
  -h, --help                          Show this help message and exit

Examples:
  static-seo-audit --dist ./dist
  static-seo-audit --dist ./dist --require-robots --require-sitemap --require-llms
  static-seo-audit --dist ./dist --schema-rule '^index\\.html$=Person,WebSite' --schema-rule '^blog/.+/index\\.html$=BlogPosting'`);
}

/**
 * Parse a `--schema-rule <regex>=<Type1,Type2>` string.
 * Splits on the last `=` so regex patterns containing `=` remain valid.
 * @param {string} raw
 * @returns {{ pattern: RegExp, types: string[] }}
 */
function parseSchemaRule(raw) {
	const eqIdx = raw.lastIndexOf('=');
	if (eqIdx <= 0 || eqIdx === raw.length - 1) {
		throw new Error(`Invalid --schema-rule "${raw}". Expected format: <regex>=<Type1,Type2>.`);
	}
	const patternStr = raw.slice(0, eqIdx);
	const typesStr = raw.slice(eqIdx + 1);
	const types = typesStr
		.split(',')
		.map((t) => t.trim())
		.filter(Boolean);

	if (types.length === 0) {
		throw new Error(`Invalid --schema-rule "${raw}": at least one Schema.org @type is required.`);
	}

	let pattern;
	try {
		pattern = new RegExp(patternStr);
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new Error(`Invalid regex in --schema-rule "${raw}": ${msg}`);
	}

	return { pattern, types };
}

/**
 * Parse CLI arguments.
 * @param {string[]} argv
 */
function parseCliArgs(argv) {
	const opts = {
		distDir: './dist',
		ignoreSpecified: false,
		ignore: [],
		singleH1: true,
		headingOrder: true,
		og: true,
		requireOgUrl: false,
		canonical: true,
		imgAlt: true,
		jsonLd: true,
		requireRobots: false,
		requireSitemap: false,
		requireLlms: false,
		schemaRules: [],
		json: false,
		quiet: false,
		help: false,
		version: false,
	};

	const readNextValue = (args, index, flagName) => {
		if (index + 1 >= args.length) {
			throw new Error(`Option ${flagName} requires a value.`);
		}
		return args[index + 1];
	};

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];

		if (arg === '-h' || arg === '--help') {
			opts.help = true;
			continue;
		}
		if (arg === '-v' || arg === '--version') {
			opts.version = true;
			continue;
		}
		if (arg === '--no-single-h1') {
			opts.singleH1 = false;
			continue;
		}
		if (arg === '--no-heading-order') {
			opts.headingOrder = false;
			continue;
		}
		if (arg === '--no-og') {
			opts.og = false;
			continue;
		}
		if (arg === '--require-og-url') {
			opts.requireOgUrl = true;
			continue;
		}
		if (arg === '--no-canonical') {
			opts.canonical = false;
			continue;
		}
		if (arg === '--no-img-alt') {
			opts.imgAlt = false;
			continue;
		}
		if (arg === '--no-jsonld') {
			opts.jsonLd = false;
			continue;
		}
		if (arg === '--require-robots') {
			opts.requireRobots = true;
			continue;
		}
		if (arg === '--require-sitemap') {
			opts.requireSitemap = true;
			continue;
		}
		if (arg === '--require-llms') {
			opts.requireLlms = true;
			continue;
		}
		if (arg === '--json') {
			opts.json = true;
			continue;
		}
		if (arg === '--quiet') {
			opts.quiet = true;
			continue;
		}

		let flag = arg;
		let inlineVal = null;
		const eqIdx = arg.indexOf('=');
		if (arg.startsWith('--') && eqIdx !== -1) {
			flag = arg.slice(0, eqIdx);
			inlineVal = arg.slice(eqIdx + 1);
		}

		if (flag === '--dist') {
			const val = inlineVal !== null ? inlineVal : readNextValue(argv, i, flag);
			if (inlineVal === null) i += 1;
			if (!val) throw new Error('Option --dist requires a non-empty directory path.');
			opts.distDir = val;
			continue;
		}

		if (flag === '--ignore') {
			const val = inlineVal !== null ? inlineVal : readNextValue(argv, i, flag);
			if (inlineVal === null) i += 1;
			opts.ignoreSpecified = true;
			for (const item of val.split(',')) {
				const trimmed = item.trim();
				if (trimmed) opts.ignore.push(trimmed);
			}
			continue;
		}

		if (flag === '--schema-rule') {
			const val = inlineVal !== null ? inlineVal : readNextValue(argv, i, flag);
			if (inlineVal === null) i += 1;
			opts.schemaRules.push(parseSchemaRule(val));
			continue;
		}

		throw new Error(`Unknown option: ${arg}`);
	}

	return opts;
}

function main() {
	let opts;
	try {
		opts = parseCliArgs(process.argv.slice(2));
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		console.error(`Error: ${msg}`);
		process.exit(1);
	}

	if (opts.help) {
		printHelp();
		process.exit(0);
	}

	if (opts.version) {
		console.log(pkg.version);
		process.exit(0);
	}

	const result = auditDist({
		distDir: opts.distDir,
		ignore: opts.ignoreSpecified ? opts.ignore : ['404.html'],
		singleH1: opts.singleH1,
		headingOrder: opts.headingOrder,
		og: opts.og,
		requireOgUrl: opts.requireOgUrl,
		canonical: opts.canonical,
		imgAlt: opts.imgAlt,
		jsonLd: opts.jsonLd,
		requireRobots: opts.requireRobots,
		requireSitemap: opts.requireSitemap,
		requireLlms: opts.requireLlms,
		schemaRules: opts.schemaRules,
	});

	if (opts.json) {
		if (!opts.quiet || result.errors.length > 0) {
			console.log(formatReport(result, 'json'));
		}
	} else if (result.errors.length > 0) {
		console.error(formatReport(result, 'text'));
	} else if (!opts.quiet) {
		console.log(formatReport(result, 'text'));
	}

	process.exit(result.errors.length === 0 ? 0 : 1);
}

main();
