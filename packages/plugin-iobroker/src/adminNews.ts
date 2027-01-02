import fs from "node:fs/promises";
import path from "path";
import semver from "semver";

/**
 * ioBroker.admin shows the files `admin/news/<version>[.<language>].md` of an adapter after an update.
 * While the next version is not known yet, the files have any key instead of it, e.g. `admin/news/next.de.md`,
 * and the release gives them the name of the new version.
 */
export const ADMIN_NEWS_FOLDER = "admin/news";

/** The language of a file without a language in its name */
const DEFAULT_LANGUAGE = "en";

const newsFileRegex = /^(.+?)(?:\.(en|de|ru|pt|nl|fr|it|es|pl|uk|zh-cn))?\.md$/i;
/** No dots, so that a mistyped version like `4.15.md` or language like `next.xx.md` is not taken for a key */
const keyRegex = /^[\p{L}\p{M}\p{N}_-]+$/u;

/** File names by language */
type NewsFiles = Record<string, string>;

export interface AdminNewsFolder {
	/** The files without a version in their name, grouped by the key they start with */
	unreleased: Map<string, NewsFiles>;
	/** The files with a version in their name, grouped by version */
	released: Map<string, NewsFiles>;
	/** Markdown files that admin does not show and that cannot be converted */
	unknown: string[];
	/** Pairs of files for the same key or version and the same language, e.g. `next.md` and `next.en.md` */
	duplicates: [string, string][];
}

export function parseAdminNews(fileNames: string[]): AdminNewsFolder {
	const ret: AdminNewsFolder = {
		unreleased: new Map(),
		released: new Map(),
		unknown: [],
		duplicates: [],
	};
	for (const file of [...fileNames].sort()) {
		if (!/\.md$/i.test(file) || /^readme\./i.test(file)) continue;

		const [, name, lang = DEFAULT_LANGUAGE] = newsFileRegex.exec(file) ?? [];
		const version = semver.valid(name);
		if (!version && !keyRegex.test(name ?? "")) {
			ret.unknown.push(file);
			continue;
		}

		const group = version ? ret.released : ret.unreleased;
		const key = version ?? name;
		const files = group.get(key) ?? {};
		group.set(key, files);

		const language = lang.toLowerCase();
		if (files[language]) {
			ret.duplicates.push([files[language], file]);
		} else {
			files[language] = file;
		}
	}
	return ret;
}

/** Reads which files exist in the news folder. Most adapters have no such folder. */
export async function readAdminNews(directory: string): Promise<AdminNewsFolder> {
	try {
		const entries = await fs.readdir(directory, { withFileTypes: true });
		return parseAdminNews(entries.filter((e) => e.isFile()).map((e) => e.name));
	} catch (e: any) {
		if (e.code === "ENOENT") return parseAdminNews([]);
		throw e;
	}
}

export interface AdminNewsConversion {
	/** The name of the file for the new version */
	target: string;
	/** The files it is made of. If there are several, their texts are joined in this order */
	sources: string[];
}

/** Determines which files have to be written for the new version */
export function planAdminNews(news: AdminNewsFolder, newVersion: string): AdminNewsConversion[] {
	if (!news.unreleased.size) return [];

	const existing = news.released.get(newVersion);
	const topics = [...(existing ? [existing] : []), ...news.unreleased.values()];
	const languages = new Set(topics.flatMap((files) => Object.keys(files)));

	return [...languages].sort().map((lang) => ({
		target: `${newVersion}${lang === DEFAULT_LANGUAGE ? "" : `.${lang}`}.md`,
		// Admin shows one file per version. If a text is not translated into a language, but another one is,
		// it would be missing for the users with that language. Show it in English instead.
		sources: topics.map(
			(files) => files[lang] ?? files[DEFAULT_LANGUAGE] ?? Object.values(files)[0],
		),
	}));
}

/** Replaces the files without a version by the files for the new version */
export async function convertAdminNews(
	directory: string,
	conversions: AdminNewsConversion[],
): Promise<void> {
	// Read everything before changing anything, a file can be used for several languages
	const contents = new Map<string, string>();
	for (const source of new Set(conversions.flatMap((c) => c.sources))) {
		contents.set(source, await fs.readFile(path.join(directory, source), "utf8"));
	}
	// Remove the sources first: where file names are not case-sensitive, a source can be the target
	for (const source of contents.keys()) {
		await fs.rm(path.join(directory, source));
	}
	for (const { target, sources } of conversions) {
		const text =
			sources.length === 1
				? contents.get(sources[0])!
				: `${sources.map((s) => contents.get(s)!.trim()).join("\n\n")}\n`;
		await fs.writeFile(path.join(directory, target), text, "utf8");
	}
}
