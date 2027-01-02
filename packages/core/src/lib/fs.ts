import fs from "node:fs/promises";

export async function pathExists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

export async function readJson(filePath: string): Promise<any> {
	return JSON.parse(await fs.readFile(filePath, "utf8"));
}

/**
 * Writes an object as JSON. If the file already exists, its indentation, line endings and
 * newline at the end are kept, otherwise it is indented with 2 spaces.
 */
export async function writeJson(
	filePath: string,
	data: unknown,
	options?: { spaces?: number },
): Promise<void> {
	const previous = (await pathExists(filePath)) ? await fs.readFile(filePath, "utf8") : undefined;
	// The first indented line is the first property or array element, so it is indented by one level
	const indent =
		options?.spaces ?? /^\s*[{[][ \t]*\r?\n([ \t]+)\S/.exec(previous ?? "")?.[1] ?? 2;
	const eol = previous?.includes("\r\n") ? "\r\n" : "\n";
	const endsWithNewline = !previous || previous.endsWith("\n");

	const json = JSON.stringify(data, null, indent) + (endsWithNewline ? "\n" : "");
	await fs.writeFile(filePath, json.replace(/\n/g, eol));
}
