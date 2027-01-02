import { DefaultStages } from "@alcalzone/release-script-core";
import { assertReleaseError, createMockContext, TestFS } from "@alcalzone/release-script-testing";
import fs from "node:fs/promises";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import IoBrokerPlugin from "./index.js";

const mockTranslate = { translate: "mock" };
vi.mock("./translate", () => ({
	translateText: () => mockTranslate,
}));

const fixtures = {
	ioPackage_noVersion: JSON.stringify({
		name: "test-adapter",
	}),
	ioPackage_invalidVersion: JSON.stringify({
		name: "test-adapter",
		common: { version: "a.b.c" },
	}),
	ioPackage_correctVersion: JSON.stringify({
		name: "test-adapter",
		common: { version: "1.2.3" },
	}),
	ioPackage_bumped: JSON.stringify(
		{
			name: "test-adapter",
			common: {
				version: "2.0.0",
				news: {
					"2.0.0": mockTranslate,
				},
			},
		},
		null,
		2,
	),
	ioPackage_incorrectVersion: JSON.stringify({
		name: "test-adapter",
		common: { version: "1.2.4" },
	}),
	ioPackage_prereleaseVersion: JSON.stringify({
		name: "test-adapter",
		common: { version: "1.2.4" },
	}),
	ioPackage_tooManyNews: JSON.stringify({
		name: "test-adapter",
		common: {
			version: "1.2.3",
			news: {
				"1.2.3": "c",
				"1.2.2": "b",
				"1.2.1": "a",
			},
		},
	}),
	ioPackage_tooManyNews_bumped: JSON.stringify(
		{
			name: "test-adapter",
			common: {
				version: "2.0.0",
				news: {
					"2.0.0": mockTranslate,
					"1.2.3": "c",
				},
			},
		},
		null,
		2,
	),
	ioPackage_news_NEXT: JSON.stringify({
		name: "test-adapter",
		common: {
			version: "1.2.3",
			news: {
				NEXT: { foo: ":)" },
				"1.2.3": "c",
			},
		},
	}),
	ioPackage_news_NEXT_bumped: JSON.stringify(
		{
			name: "test-adapter",
			common: {
				version: "2.0.0",
				news: {
					"2.0.0": { foo: ":)" },
					"1.2.3": "c",
				},
			},
		},
		null,
		2,
	),

	package_version: "1.2.3",
	package_version_prerelease: "1.2.4-alpha.0",
	test_workflow: `
  deploy:
    needs: [lint, unit-tests]

    # blabla
    if: |
      contains(github.event.head_commit.message, '[skip ci]') == false &&
      github.event_name == 'push' &&
      startsWith(github.ref, 'refs/tags/v') &&
      github.event.base_ref == 'refs/heads/master'
`,
};

describe("ioBroker plugin", () => {
	describe("check stage", () => {
		let testFS: TestFS;
		let testFSRoot: string;
		beforeEach(async () => {
			testFS = new TestFS();
			testFSRoot = await testFS.getRoot();
		});
		afterEach(async () => {
			await testFS.remove();
		});

		it("raises a fatal error when io-package.json is missing from cwd", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
			});

			await assertReleaseError(() => iobPlugin.executeStage(context, DefaultStages.check), {
				fatal: true,
				messageMatches: /io-package.json not found/i,
			});
		});

		it("raises a fatal error when io-package.json is missing from the specified directory", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
				argv: {
					ioPackage: "packages/foobar",
				},
			});

			await assertReleaseError(() => iobPlugin.executeStage(context, DefaultStages.check), {
				fatal: true,
				messageMatches: /io-package.json not found/i,
			});
		});

		it("raises an error when io-package.json has a missing version", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
			});

			await testFS.create({
				"io-package.json": fixtures.ioPackage_noVersion,
			});

			await iobPlugin.executeStage(context, DefaultStages.check);
			expect(context.errors).toContainEqual(expect.stringMatching(/version missing/i));
		});

		it("raises an error when io-package.json has a non-semver version", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
			});

			await testFS.create({
				"io-package.json": fixtures.ioPackage_invalidVersion,
			});
			await iobPlugin.executeStage(context, DefaultStages.check);
			expect(context.errors).toContainEqual(
				expect.stringMatching(/invalid version "a.b.c"/i),
			);
		});

		it("raises an error when io-package.json's version is different from the one in package.json", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
			});
			context.setData("version", fixtures.package_version);

			await testFS.create({
				"io-package.json": fixtures.ioPackage_incorrectVersion,
			});
			await iobPlugin.executeStage(context, DefaultStages.check);
			expect(context.errors).toContainEqual(expect.stringMatching(/version mismatch/i));
		});

		it("unless ioPackageNoPrerelease is true and the main part matches", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
				argv: {
					ioPackageNoPrerelease: true,
				},
			});
			context.setData("version", fixtures.package_version_prerelease);

			await testFS.create({
				"io-package.json": fixtures.ioPackage_prereleaseVersion,
			});
			await iobPlugin.executeStage(context, DefaultStages.check);
			expect(context.errors).toHaveLength(0);
		});

		it("happy path 1", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
			});
			context.setData("version", fixtures.package_version);

			await testFS.create({
				"io-package.json": fixtures.ioPackage_correctVersion,
			});
			await iobPlugin.executeStage(context, DefaultStages.check);
			expect(context.errors).toHaveLength(0);

			expect(context.cli.log).toHaveBeenCalledWith(
				expect.stringMatching("io-package.json ok"),
			);
		});

		it("happy path 2", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
				argv: {
					ioPackage: "packages/foobar",
				},
			});
			context.setData("version", fixtures.package_version);

			await testFS.create({
				"packages/foobar/io-package.json": fixtures.ioPackage_correctVersion,
			});
			await iobPlugin.executeStage(context, DefaultStages.check);
			expect(context.errors).toHaveLength(0);

			expect(context.cli.log).toHaveBeenCalledWith(
				expect.stringMatching("io-package.json ok"),
			);
		});

		it("raises an error when test-and-release.yml is outdated", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
			});
			context.setData("version", fixtures.package_version);
			await testFS.create({
				"io-package.json": fixtures.ioPackage_correctVersion,
				".github/workflows/test-and-release.yml": fixtures.test_workflow,
			});
			await iobPlugin.executeStage(context, DefaultStages.check);
			expect(context.errors).toContainEqual(expect.stringMatching(/test-and-release.yml/i));
		});

		it("ignores test-and-release.yml when --no-workflow-check is set", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
				argv: {
					noWorkflowCheck: true,
				},
			});
			context.setData("version", fixtures.package_version);
			await testFS.create({
				"io-package.json": fixtures.ioPackage_correctVersion,
				".github/workflows/test-and-release.yml": fixtures.test_workflow,
			});
			await iobPlugin.executeStage(context, DefaultStages.check);
			expect(context.errors).toHaveLength(0);
		});

		it("checks the names of the files in admin/news", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
			});
			context.setData("version", fixtures.package_version);
			await testFS.create({
				"io-package.json": fixtures.ioPackage_correctVersion,
				"admin/news/README.md": "",
				"admin/news/1.2.3.md": "",
				"admin/news/tiles.md": "",
				"admin/news/tiles.en.md": "",
				"admin/news/tiles.de.md": "",
				"admin/news/tiles.xx.md": "",
				"admin/news/1.3.md": "",
			});
			await iobPlugin.executeStage(context, DefaultStages.check);
			expect(context.errors).toEqual([
				expect.stringMatching(/tiles\.en\.md and .+tiles\.md are for the same language/),
			]);
			expect(context.warnings).toEqual([
				expect.stringMatching(/1\.3\.md will not be shown/),
				expect.stringMatching(/tiles\.xx\.md will not be shown/),
			]);
		});
	});

	describe("edit stage", () => {
		let testFS: TestFS;
		let testFSRoot: string;
		beforeEach(async () => {
			testFS = new TestFS();
			testFSRoot = await testFS.getRoot();
		});
		afterEach(async () => {
			await testFS.remove();
		});

		it("logs the version change", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
			});

			context.setData("io-package.json", JSON.parse(fixtures.ioPackage_correctVersion));
			context.setData("version_new", "2.0.0");
			context.setData("changelog_new", "This is new");

			await iobPlugin.executeStage(context, DefaultStages.edit);

			expect(context.cli.log).toHaveBeenCalledWith(
				expect.stringMatching(/updating io-package.json version/i),
			);
			expect(context.cli.log).toHaveBeenCalledWith(expect.stringMatching("2.0.0"));
		});

		it("updates the version in io-package.json", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
			});

			context.setData("io-package.json", JSON.parse(fixtures.ioPackage_correctVersion));
			context.setData("version_new", "2.0.0");
			context.setData("changelog_new", "This is new");

			await iobPlugin.executeStage(context, DefaultStages.edit);

			const packPath = path.join(testFSRoot, "io-package.json");
			const fileContent = (await fs.readFile(packPath, "utf8")).trim();
			expect(fileContent).toBe(fixtures.ioPackage_bumped);
		});

		it("removes older news entries from io-package.json", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
				argv: {
					numNews: 2,
				},
			});

			context.setData("io-package.json", JSON.parse(fixtures.ioPackage_tooManyNews));
			context.setData("version_new", "2.0.0");
			context.setData("changelog_new", "This is new");

			await iobPlugin.executeStage(context, DefaultStages.edit);

			const packPath = path.join(testFSRoot, "io-package.json");
			const fileContent = (await fs.readFile(packPath, "utf8")).trim();
			expect(fileContent).toBe(fixtures.ioPackage_tooManyNews_bumped);
		});

		it("preserves the NEXT news in io-package.json", async () => {
			const iobPlugin = new IoBrokerPlugin();
			const context = createMockContext({
				plugins: [iobPlugin],
				cwd: testFSRoot,
				argv: {
					numNews: 2,
				},
			});

			context.setData("io-package.json", JSON.parse(fixtures.ioPackage_news_NEXT));
			context.setData("version_new", "2.0.0");
			context.setData("changelog_new", "This is new");

			await iobPlugin.executeStage(context, DefaultStages.edit);

			const packPath = path.join(testFSRoot, "io-package.json");
			const fileContent = (await fs.readFile(packPath, "utf8")).trim();
			expect(fileContent).toBe(fixtures.ioPackage_news_NEXT_bumped);
		});

		describe("admin/news", () => {
			async function release(
				files: Record<string, string>,
				argv: Record<string, string | boolean> = {},
			): Promise<Record<string, string>> {
				const iobPlugin = new IoBrokerPlugin();
				const context = createMockContext({
					plugins: [iobPlugin],
					cwd: testFSRoot,
					argv,
				});
				context.setData("io-package.json", JSON.parse(fixtures.ioPackage_correctVersion));
				context.setData("version_new", "2.0.0");
				context.setData("changelog_new", "This is new");

				const root = (argv.ioPackage as string) ?? ".";
				await testFS.create(
					Object.fromEntries(
						Object.entries(files).map(([name, content]) => [
							`${root}/admin/news/${name}`,
							content,
						]),
					),
				);
				await iobPlugin.executeStage(context, DefaultStages.edit);

				const directory = path.join(testFSRoot, root, "admin/news");
				const ret: Record<string, string> = {};
				for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
					if (entry.isFile()) {
						ret[entry.name] = await fs.readFile(
							path.join(directory, entry.name),
							"utf8",
						);
					}
				}
				return ret;
			}

			it("replaces the key in the file names with the new version", async () => {
				expect(
					await release({
						"1.2.3.md": "old",
						"1.2.3.de.md": "alt",
						"README.md": "readme",
						"tiles.md": "## Tiles\n![](img/tiles.png)\n",
						"tiles.de.md": "## Kacheln\n",
						"tiles.zh-cn.md": "zh",
						"img/tiles.png": "png",
					}),
				).toEqual({
					"1.2.3.md": "old",
					"1.2.3.de.md": "alt",
					"README.md": "readme",
					"2.0.0.md": "## Tiles\n![](img/tiles.png)\n",
					"2.0.0.de.md": "## Kacheln\n",
					"2.0.0.zh-cn.md": "zh",
				});
				expect(await fs.readdir(path.join(testFSRoot, "admin/news/img"))).toEqual([
					"tiles.png",
				]);
			});

			it("accepts any key without a dot", async () => {
				for (const key of ["next", "NEXT", "3971", "3971-tiles", "_new", "übersicht"]) {
					expect(await release({ [`${key}.md`]: "en", [`${key}.de.md`]: "de" })).toEqual({
						"2.0.0.md": "en",
						"2.0.0.de.md": "de",
					});
				}
			});

			it("accepts .en.md for English", async () => {
				expect(await release({ "next.en.md": "en", "next.DE.md": "de" })).toEqual({
					"2.0.0.md": "en",
					"2.0.0.de.md": "de",
				});
			});

			it("joins several texts and falls back to English for missing translations", async () => {
				expect(
					await release({
						"2.0.0.md": "first\n",
						"2.0.0.de.md": "erstens\n",
						"chart.md": "chart\n",
						"tiles.md": "tiles\n",
						"tiles.de.md": "Kacheln\n",
					}),
				).toEqual({
					"2.0.0.md": "first\n\nchart\n\ntiles\n",
					"2.0.0.de.md": "erstens\n\nchart\n\nKacheln\n",
				});
			});

			it("leaves files alone that have neither a version nor a key", async () => {
				const files = { "1.3.md": "a", "tiles.xx.md": "b", "notes.txt": "c" };
				expect(await release(files)).toEqual(files);
			});

			it("looks for the folder next to io-package.json", async () => {
				expect(
					await release({ "tiles.md": "tiles" }, { ioPackage: "packages/foobar" }),
				).toEqual({ "2.0.0.md": "tiles" });
			});

			it("does not change anything in a dry run", async () => {
				const files = { "tiles.md": "tiles", "tiles.de.md": "Kacheln" };
				expect(await release(files, { dryRun: true })).toEqual(files);
			});
		});
	});
});
