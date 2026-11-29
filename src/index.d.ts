export interface SchemaRule {
	pattern: string | RegExp;
	types: string[];
}

export interface AuditIssue {
	file: string;
	check: string;
	message: string;
}

export interface AuditHtmlOptions {
	singleH1?: boolean;
	headingOrder?: boolean;
	canonical?: boolean;
	og?: boolean;
	requireOgUrl?: boolean;
	imgAlt?: boolean;
	jsonLd?: boolean;
	schemaRules?: SchemaRule[];
}

export interface AuditHtmlResult {
	ok: boolean;
	file: string;
	skippedRedirect: boolean;
	errors: AuditIssue[];
	warnings: AuditIssue[];
}

export interface AuditDistOptions extends AuditHtmlOptions {
	distDir?: string;
	ignore?: string[];
	requireRobots?: boolean;
	requireSitemap?: boolean;
	requireLlms?: boolean;
}

export interface AuditDistResult {
	ok: boolean;
	pagesChecked: number;
	redirectsSkipped: number;
	errors: AuditIssue[];
	warnings: AuditIssue[];
	checkedFiles: string[];
}

export function auditHtml(
	html: string,
	relativePath?: string,
	options?: AuditHtmlOptions,
): AuditHtmlResult;

export function auditDist(options?: AuditDistOptions): AuditDistResult;

export function formatReport(result: AuditDistResult, format?: 'text' | 'json'): string;
