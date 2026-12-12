// Copies build artifacts into an Obsidian vault's plugin directory.
// Usage: VAULT="/path/to/vault" node scripts/install.mjs
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync } from "fs";
import { join } from "path";
import process from "process";

const vault = process.env.VAULT;
if (!vault) {
	console.error('Set VAULT to your vault path, e.g. VAULT="/path/to/vault" npm run install:vault');
	process.exit(1);
}

const { id } = JSON.parse(readFileSync("manifest.json", "utf8"));
const plugins = join(vault, ".obsidian", "plugins");
const pluginDir = join(plugins, id);

// The fork used the upstream id "gmail-mailbox" until 2026-12. Move its
// settings (accounts, tokens, sync state) over once, with the old copy off.
const oldData = join(plugins, "gmail-mailbox", "data.json");
const newData = join(pluginDir, "data.json");
if (id !== "gmail-mailbox" && existsSync(oldData) && !existsSync(newData)) {
	const enabledFile = join(vault, ".obsidian", "community-plugins.json");
	const enabled = existsSync(enabledFile) ? JSON.parse(readFileSync(enabledFile, "utf8")) : [];
	if (enabled.includes("gmail-mailbox")) {
		console.error('Turn off "Gmail Mailbox" in Settings → Community plugins first, then run this again.');
		process.exit(1);
	}
	mkdirSync(pluginDir, { recursive: true });
	renameSync(oldData, newData);
	console.log(`Moved settings from plugins/gmail-mailbox to plugins/${id}.`);
}

mkdirSync(pluginDir, { recursive: true });
for (const f of ["main.js", "manifest.json", "styles.css"]) {
	if (!existsSync(f)) {
		console.error(`Missing ${f}. Run "npm run build" first.`);
		process.exit(1);
	}
	cpSync(f, join(pluginDir, f));
}
console.log(`Installed to ${pluginDir}`);
console.log("Enable it in Obsidian → Settings → Community plugins.");
