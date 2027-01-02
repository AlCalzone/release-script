import { DefaultStages, pathExists, readJson, writeJson } from "@alcalzone/release-script-core";
import type { Context, Plugin, Stage } from "@alcalzone/release-script-core/types";
import { isObject } from "alcalzone-shared/typeguards";
import fs from "node:fs/promises";
import path from "path";
import semver from "semver";
import type { Argv } from "yargs";
import { ADMIN_NEWS_FOLDER, convertAdminNews, planAdminNews, readAdminNews } from "./adminNews.js";
import { cleanChangelogForNews, limitKeys, prependKey } from "./tools.js";
import { translateText } from "./translate.js";

function getDesiredIoPackVersion(context: Context): string {
	const version = context.getData<string>("version");
	if (context.argv.ioPackageNoPrerelease) {
		const s = semver.parse(version)!;
		return `${s.major}.${s.minor}.${s.patch}`;
	} else {
		return version;
	}
}

function getIoPackDirectory(context: Context): string {
	return context.argv.ioPackage
		? path.join(context.cwd, context.argv.ioPackage as string)
		: context.cwd;
}

class IoBrokerPlugin implements Plugin {
	public readonly id = "iobroker";
	public readonly stages = [
		DefaultStages.check,
		DefaultStages.edit,
		// Add others as necessary
	];

	public readonly dependencies = ["package", "changelog"];
	// stageAfter?: Record<string, ConstOrDynamic<string[]>> | undefined;
	// stageBefore?: Record<string, ConstOrDynamic<string[]>> | undefined;
	public readonly stageAfter = {
		check: ["package"],
	};

	public defineCLIOptions(yargs: Argv<any>): Argv<any> {
		return yargs.options({
			ioPackage: {
				alias: ["io"],
				type: "string",
				description: `The location of ioBroker's io-package.json file, relative to the current directory`,
				defaultDescription: "The current directory",
			},
			noWorkflowCheck: {
				description: "Disable checking the test-and-release.yml workflow",
				type: "boolean",
				default: false,
			},
			numNews: {
				alias: ["nn"],
				type: "number",
				description: `How many news entries should be kept in io-package.json`,
				default: 7,
			},
			ioPackageNoPrerelease: {
				description: "Remove prerelease identifiers from the version in io-package.json",
				type: "boolean",
				default: false,
			},
		});
	}

	private async checkIoPackage(context: Context): Promise<void> {
		// ensure that io-package.json exists and has a valid version
		const ioPackDirectory = getIoPackDirectory(context);
		const ioPackPath = path.join(ioPackDirectory, "io-package.json");
		if (!(await pathExists(ioPackPath))) {
			context.cli.fatal(`io-package.json not found in ${ioPackDirectory}!`);
		}

		const ioPack = await readJson(ioPackPath);
		const ioPackVersion = ioPack?.common?.version;
		if (!ioPackVersion) {
			context.cli.error("Version missing from io-package.json!");
		} else if (!semver.valid(ioPackVersion)) {
			context.cli.error(`Invalid version "${ioPackVersion}" in io-package.json!`);
		} else {
			const packVersion = context.getData<string>("version");
			const desiredVersion = getDesiredIoPackVersion(context);
			if (ioPackVersion !== desiredVersion) {
				context.cli.error(
					`Version mismatch between io-package.json (${ioPackVersion}) and package.json (${packVersion})!`,
				);
			} else {
				context.cli.log(`io-package.json ok ${context.cli.colors.green("✔")}`);
			}
		}

		// Remember io-package.json contents
		context.setData("io-package.json", ioPack);
	}

	private async checkWorkflow(context: Context): Promise<void> {
		// ensure that the release workflow does not check for base_ref
		// This is pretty specific to ioBroker's release workflow, but better than silently failing
		const workflowPath = path.join(context.cwd, ".github/workflows/test-and-release.yml");
		const colors = context.cli.colors;
		if (await pathExists(workflowPath)) {
			let content = await fs.readFile(workflowPath, "utf8");
			// Find deploy step, crudely by string manipulation. TODO: This should be done with a yaml parser
			let match = /^[ \t]+deploy:/gm.exec(content);
			if (!match) return;
			content = content.substr(match.index);

			match = /^[ \t]+if: |/gm.exec(content);
			if (!match) return;
			content = content.substr(match.index);

			match = /^[ \t]+github\.event\.base_ref ==/gm.exec(content);
			if (!match) return;

			let line = content.substr(match.index);
			line = line.substr(0, line.indexOf("\n"));

			context.cli.error(`The ${colors.bold("deploy")} job in ${colors.bold(
				`.github/workflows/test-and-release.yml`,
			)} potentially has an error, which can cause your deploy to fail.
Remove this line to fix it:
${colors.inverse(line)}

You can suppress this check with the ${colors.bold("--no-workflow-check")} flag.`);
		}
	}

	private async executeEditStage(context: Context): Promise<void> {
		const newVersion = context.getData<string>("version_new");
		const ioPack = context.getData<any>("io-package.json");

		if (context.argv.dryRun) {
			context.cli.log(
				`Dry run, would update io-package.json version to ${context.cli.colors.green(
					newVersion,
				)}`,
			);
		} else {
			context.cli.log(
				`updating io-package.json version to ${context.cli.colors.green(newVersion)}`,
			);
			ioPack.common.version = newVersion;
		}

		context.cli.log(`updating news in io-package.json`);
		ioPack.common.news ??= {};

		if (newVersion in ioPack.common.news) {
			context.cli.log(`current news is already in io-package.json, not changing it`);
		} else if (isObject(ioPack.common.news.NEXT)) {
			if (context.argv.dryRun) {
				context.cli.log(
					`Dry run, would replace "NEXT" with new version number in io-package.json news`,
				);
			} else {
				context.cli.log(`replacing "NEXT" with new version number in io-package.json news`);
				ioPack.common.news = prependKey(
					ioPack.common.news,
					newVersion,
					ioPack.common.news.NEXT,
				);
				delete ioPack.common.news.NEXT;
			}
		} else {
			if (context.argv.dryRun) {
				context.cli.log(`Dry run, would add new news to io-package.json`);
			} else {
				context.cli.log(`adding new news to io-package.json`);
				const newChangelog = cleanChangelogForNews(
					context.getData<string>("changelog_new"),
				);
				try {
					const translated = await translateText(newChangelog);
					ioPack.common.news = prependKey(ioPack.common.news, newVersion, translated);
				} catch (e) {
					context.cli.fatal(`Could not translate the news: ${e}`);
				}
				// If someone left this in here, also delete it
				delete ioPack.common.news.NEXT;
			}
		}
		// Make sure we don't have too many keys
		const maxNews = context.argv.numNews as number;
		if (Object.keys(ioPack.common.news).length > maxNews) {
			ioPack.common.news = limitKeys(ioPack.common.news, maxNews);
		}

		if (!context.argv.dryRun) {
			const ioPackPath = path.join(getIoPackDirectory(context), "io-package.json");
			await writeJson(ioPackPath, ioPack);
		}

		await this.convertAdminNews(context, newVersion);
	}

	private async checkAdminNews(context: Context): Promise<void> {
		const news = await readAdminNews(path.join(getIoPackDirectory(context), ADMIN_NEWS_FOLDER));
		for (const [file1, file2] of news.duplicates) {
			context.cli.error(
				`${ADMIN_NEWS_FOLDER}/${file1} and ${ADMIN_NEWS_FOLDER}/${file2} are for the same language, please remove one of them!`,
			);
		}
		for (const file of news.unknown) {
			context.cli.warn(
				`${ADMIN_NEWS_FOLDER}/${file} will not be shown to users. The name must be <key>.md or <key>.<language>.md, without other dots.`,
			);
		}
	}

	/** Gives the news for ioBroker.admin that have no version in their file name the new version */
	private async convertAdminNews(context: Context, newVersion: string): Promise<void> {
		const directory = path.join(getIoPackDirectory(context), ADMIN_NEWS_FOLDER);
		const conversions = planAdminNews(await readAdminNews(directory), newVersion);
		for (const { target, sources } of conversions) {
			context.cli.log(
				`${context.argv.dryRun ? "Dry run, would convert" : "converting"} ${ADMIN_NEWS_FOLDER}: ${sources.join(
					" + ",
				)} => ${context.cli.colors.green(target)}`,
			);
		}
		if (!context.argv.dryRun) {
			await convertAdminNews(directory, conversions);
		}
	}

	async executeStage(context: Context, stage: Stage): Promise<void> {
		if (stage.id === "check") {
			await this.checkIoPackage(context);
			await this.checkAdminNews(context);
			if (!context.argv.noWorkflowCheck) {
				await this.checkWorkflow(context);
			}
		} else if (stage.id === "edit") {
			await this.executeEditStage(context);
		}
	}
}

export default IoBrokerPlugin;
