import fs from "node:fs/promises";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readJson, writeJson } from "./fs.js";

describe("writeJson", () => {
	const before = { name: "test", version: "1.2.3", nested: { list: [1, 2] } };
	const after = { ...before, version: "1.2.4" };

	let directory: string;
	let file: string;
	beforeEach(async () => {
		directory = await fs.mkdtemp(path.join(os.tmpdir(), "release-script-test-"));
		file = path.join(directory, "package.json");
	});
	afterEach(async () => {
		await fs.rm(directory, { recursive: true, force: true });
	});

	async function update(content: string): Promise<string> {
		await fs.writeFile(file, content);
		const data = await readJson(file);
		await writeJson(file, { ...data, version: "1.2.4" });
		return fs.readFile(file, "utf8");
	}

	for (const [name, indent] of [
		["2 spaces", "  "],
		["3 spaces", "   "],
		["4 spaces", "    "],
		["tabs", "\t"],
	]) {
		it(`keeps an indentation with ${name}`, async () => {
			expect(await update(JSON.stringify(before, null, indent) + "\n")).toBe(
				JSON.stringify(after, null, indent) + "\n",
			);
		});
	}

	it("keeps CRLF line endings", async () => {
		const toCRLF = (data: unknown): string =>
			(JSON.stringify(data, null, 4) + "\n").replace(/\n/g, "\r\n");
		expect(await update(toCRLF(before))).toBe(toCRLF(after));
	});

	it("does not add a missing newline at the end", async () => {
		expect(await update(JSON.stringify(before, null, 4))).toBe(JSON.stringify(after, null, 4));
	});

	it("uses 2 spaces if the existing file is not indented", async () => {
		expect(await update(JSON.stringify(before) + "\n")).toBe(
			JSON.stringify(after, null, 2) + "\n",
		);
	});

	it("uses 2 spaces for new files", async () => {
		await writeJson(file, after);
		expect(await fs.readFile(file, "utf8")).toBe(JSON.stringify(after, null, 2) + "\n");
	});

	it("prefers the indentation given as an option", async () => {
		await fs.writeFile(file, JSON.stringify(before, null, 4) + "\n");
		await writeJson(file, after, { spaces: 1 });
		expect(await fs.readFile(file, "utf8")).toBe(JSON.stringify(after, null, 1) + "\n");
	});
});
