// Assert-based checks for the 2026-12-11 audit fixes. Run: npm test
// Bundles scripts/selftest-cases.js against the real src/ and the same
// turndown patch as the production build, with a small stand-in for the
// "obsidian" module, then runs it in Node.
import esbuild from "esbuild";
import { createRequire } from "module";
import { linearTurndown } from "./linear-turndown.mjs";

const OBSIDIAN_STUB = `
export class TFile { constructor(path) { this.path = path; } }
export class TFolder { constructor(path) { this.path = path; } }
export class FileSystemAdapter {}
export const Platform = { isMacOS: false };
export class Notice {}
export function normalizePath(p) {
	p = p.replace(/\\\\/g, "/").replace(/\\/+/g, "/").replace(/^\\/|\\/$/g, "");
	return p === "" ? "/" : p;
}
export function requestUrl(req) { return globalThis.__requestUrl(req); }
`;

const require = createRequire(import.meta.url);
const out = await esbuild.build({
	entryPoints: ["scripts/selftest-cases.js"],
	bundle: true,
	write: false,
	platform: "node",
	format: "cjs",
	logLevel: "error",
	plugins: [
		linearTurndown,
		{
			// The plugin build (platform browser) bundles turndown's browser ES file,
			// the one linearTurndown patches; platform node would pick another.
			name: "turndown-browser-build",
			setup(b) {
				b.onResolve({ filter: /^turndown$/ }, () => ({ path: require.resolve("turndown/lib/turndown.browser.es.js") }));
			},
		},
		{
			name: "obsidian-stub",
			setup(b) {
				b.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub" }));
				b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: OBSIDIAN_STUB, loader: "js" }));
			},
		},
	],
});

// turndown's browser build picks its parser when the module loads, so the
// window stand-in (Obsidian has Chromium's DOMParser) must exist first.
const domino = require("@mixmark-io/domino");
globalThis.window = {
	setTimeout,
	clearTimeout,
	DOMParser: class {
		parseFromString(html) {
			return domino.createDocument(html);
		}
	},
};
// Unpatched turndown (its Node build) is the reference the patched one must match.
globalThis.__referenceTurndown = require("turndown");
const mod = { exports: {} };
new Function("require", "module", "exports", out.outputFiles[0].text)(require, mod, mod.exports);
await mod.exports.run();
