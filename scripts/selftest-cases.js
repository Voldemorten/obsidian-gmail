// Cases for scripts/selftest.mjs. All data is made up.
import assert from "assert/strict";
import * as http from "http";
import TurndownService from "turndown";
import { TFile, TFolder } from "obsidian";
import { yamlScalar, looksHtml, sanitizeFileName, shortId, htmlToMarkdown, NoteWriter } from "../src/notes";
import { interactiveLogin } from "../src/auth";
import { GmailClient, GmailError } from "../src/gmail";
import { SyncEngine } from "../src/sync";
import { normalizeAccount } from "../src/types";

let failures = 0;
async function check(name, fn) {
	try {
		await fn();
		console.log(`ok   ${name}`);
	} catch (e) {
		failures++;
		console.log(`FAIL ${name}\n     ${e.stack || e}`);
	}
}

// Deterministic PRNG so a failure reproduces.
function rng(seed) {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function makeTurndown(T) {
	const t = new T({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
	t.remove(["style", "script"]);
	return t;
}

function timed(fn) {
	const start = Date.now();
	fn();
	return Date.now() - start;
}

function makeApp() {
	const entries = new Map();
	const trashed = [];
	const vault = {
		adapter: {},
		getAbstractFileByPath: (p) => entries.get(p) ?? null,
		createFolder: async (p) => {
			if (entries.has(p)) throw new Error("exists");
			entries.set(p, new TFolder(p));
		},
		create: async (p, c) => {
			if (entries.has(p)) throw new Error("exists");
			entries.set(p, Object.assign(new TFile(p), { content: c }));
		},
		modify: async (f, c) => {
			f.content = c;
		},
		createBinary: async (p) => {
			entries.set(p, new TFile(p));
		},
	};
	const fileManager = {
		trashFile: async (f) => {
			trashed.push(f.path);
			for (const k of [...entries.keys()]) if (k === f.path || k.startsWith(f.path + "/")) entries.delete(k);
		},
	};
	return { app: { vault, fileManager }, entries, trashed };
}

const message = (id) => ({
	id,
	threadId: `t-${id}`,
	subject: `Subject ${id}`,
	from: { name: "Dummy Sender", email: "sender@example.invalid" },
	to: [],
	cc: [],
	dateIso: "2026-12-01T10:00:00.000Z",
	snippet: "",
	bodyText: "hello",
	labelIds: [],
	hasAttachments: true,
	webLink: "",
});

// Fake Gmail for one account: `mailbox` maps label -> ids, `history` maps
// label -> ids removed since the last sync, `expired` makes history 404.
function fakeGmail(state) {
	return {
		isAuthenticated: true,
		resolveLabelId: async (name) => name,
		profile: async () => ({ emailAddress: "me@example.invalid", historyId: "900" }),
		listMessageIds: async (labelId) => (state.mailbox[labelId] ?? []).map((id) => ({ id, threadId: `t-${id}` })),
		historySince: async (labelId) => {
			if (state.expired) throw new GmailError("history gone", 404);
			return { addedIds: [], removedIds: state.history[labelId] ?? [], newHistoryId: "901" };
		},
		getMessage: async (id) => ({
			message: message(id),
			attachments: [{ attachmentId: `att-${id}`, filename: "statement.pdf", size: 3, mimeType: "application/pdf" }],
		}),
		getAttachment: async () => new ArrayBuffer(3),
	};
}

function engine(labels, state) {
	const account = normalizeAccount({ displayName: "Test", targetFolder: "V", labels, downloadAttachments: true });
	const { app, entries, trashed } = makeApp();
	const sync = new SyncEngine({}, account, fakeGmail(state), new NoteWriter(app, account), async () => {});
	return { sync, account, entries, trashed };
}

export async function run() {
	await check("frontmatter values round-trip and cannot add keys or lines", () => {
		for (const v of ["a: \\", "C:\\new\\q", "x\ny: 1", 'Hi "\ntags: x', "a\u007fb", "line\u2028sep", "", "plain"]) {
			const out = yamlScalar(v);
			assert.match(out, /^"[^\n\r\u2028\u2029\u007f]*"$/);
			assert.equal(JSON.parse(out), v);
		}
		assert.equal(yamlScalar(true), "true");
		assert.equal(yamlScalar(3), "3");
	});

	await check("patched turndown gives the same markdown as unpatched turndown", () => {
		const patched = makeTurndown(TurndownService);
		const reference = makeTurndown(globalThis.__referenceTurndown);
		const parts = [" ", "  ", "\u00a0", "&nbsp;", "\t", "\n", "\u2003", "a", "b c", "`", "``x", "<p>", "</p>",
			"<pre>", "</pre>", "<code>", "</code>", "<br>", "<b>", "</b>", "<span>", "</span>", "<li>", "<ul>", "</ul>",
			"<ol>", '<ol start="3">', "</ol>", "<div>", "</div>", "<h1>", "</h1>", "<hr>", "<blockquote>", "</blockquote>",
			"<table><tr><td>", "</td></tr></table>", "\n\n\n", "<img src=x>", "<a href=h>", "</a>"];
		const r = rng(42);
		for (let i = 0; i < 4000; i++) {
			let html = "";
			const len = 1 + Math.floor(r() * 30);
			for (let j = 0; j < len; j++) html += parts[Math.floor(r() * parts.length)];
			assert.equal(patched.turndown(html), reference.turndown(html), `input: ${JSON.stringify(html)}`);
		}
	});

	await check("emails built to trigger the slow regexes convert quickly", () => {
		const t = makeTurndown(TurndownService);
		const n = 64000;
		const payloads = [
			"<p>a" + "\u00a0".repeat(n) + "b</p>",
			"<pre>a" + " ".repeat(n) + "\u00a0</pre>",
			"<pre>a" + " ".repeat(n) + "b</pre>",
			"<p>x<code><br>" + "a".repeat(n) + "</code></p>",
			// Many siblings: joining and <ol> numbering were quadratic.
			"<ol>" + "<li>a".repeat(51000) + "</ol>",
			"a<br>".repeat(50000),
			"<ul>" + "<li>a".repeat(60000) + "</ul>",
		];
		// Unpatched under Node: 1.9 to 4.7 s each (the <ol> case took 36 s in Chromium).
		for (const p of payloads) assert.ok(timed(() => t.turndown(p)) < 500, `slow on ${JSON.stringify(p.slice(0, 12))}`);
	});

	await check("oversized or exploding HTML falls back to the plain-text part", () => {
		assert.equal(htmlToMarkdown("<p>Hi <b>there</b></p>", "plain"), "Hi **there**");
		assert.match(htmlToMarkdown("<p>" + "a".repeat(103000) + "</p>", "plain"), /over 102 KB[\s\S]*\n\nplain$/);
		// 60 nested quotes re-prefix each of 18,000 lines: about 91 KB in, 2.2 MB out.
		const bomb = "<blockquote>".repeat(60) + "a<br>".repeat(18000);
		assert.ok(bomb.length < 102000);
		assert.match(htmlToMarkdown(bomb, "plain"), /oversized note[\s\S]*\n\nplain$/);
	});

	await check("looksHtml matches the old regex and is linear", () => {
		const old = (s) => /<[a-z][\s\S]*>/i.test(s);
		const r = rng(7);
		const chars = ["<", ">", "a", "Z", "1", " ", "\n"];
		for (let i = 0; i < 5000; i++) {
			let s = "";
			const len = Math.floor(r() * 12);
			for (let j = 0; j < len; j++) s += chars[Math.floor(r() * chars.length)];
			assert.equal(looksHtml(s), old(s), JSON.stringify(s));
		}
		assert.ok(timed(() => looksHtml("<a".repeat(100000))) < 100);
	});

	await check("attachment names cannot hide their type or name a folder", () => {
		assert.equal(sanitizeFileName("Invoice\u202Efdp.terminal"), "Invoice_fdp.terminal");
		assert.equal(sanitizeFileName("a\nb\u0000c.pdf"), "a_b_c.pdf");
		assert.equal(sanitizeFileName(".."), "_");
		assert.equal(sanitizeFileName("."), "_");
		assert.equal(sanitizeFileName("../../x/y.js"), ".._.._x_y.js");
		assert.equal(sanitizeFileName(""), "attachment");
		const long = sanitizeFileName("r".repeat(200) + ".pdf");
		assert.equal(long.length, 120);
		assert.ok(long.endsWith(".pdf"));
	});

	await check("sign-in ignores requests without its state, then accepts Google's redirect", async () => {
		globalThis.__requestUrl = async () => ({
			status: 200,
			json: { access_token: "ACCESS", refresh_token: "REFRESH", expires_in: 3600 },
		});
		let authUrl = "";
		let settled = false;
		const login = interactiveLogin("client", "secret", (u) => (authUrl = u));
		login.then(() => (settled = true), () => (settled = true));
		while (!authUrl) await new Promise((r) => setTimeout(r, 5));
		const params = new URL(authUrl).searchParams;
		const port = new URL(params.get("redirect_uri")).port;
		const get = (path) =>
			new Promise((resolve, reject) => {
				http.get({ host: "127.0.0.1", port, path }, (res) => {
					res.resume();
					resolve(res.statusCode);
				}).on("error", reject);
			});
		assert.equal(await get("/?error=access_denied"), 400);
		assert.equal(await get("//"), 400);
		assert.equal(await get("/?state=wrong&code=x"), 400);
		assert.equal(await get("/"), 400);
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(settled, false, "a request without the state ended the sign-in");
		assert.equal(await get(`/?state=${params.get("state")}&code=good`), 200);
		const tokens = await login;
		assert.equal(tokens.refreshToken, "REFRESH");
	});

	await check("a pending sign-in can be cancelled", async () => {
		const abort = new AbortController();
		const login = interactiveLogin("client", "secret", () => {}, abort.signal);
		abort.abort();
		const stillWaiting = new Promise((r) => setTimeout(() => r("still waiting"), 2000));
		const outcome = await Promise.race([login.then(() => "signed in", (e) => e.message), stillWaiting]);
		assert.match(outcome, /cancelled/);
	});

	await check("Disconnect during a token refresh is not undone, and revokes at Google", async () => {
		const account = normalizeAccount({ displayName: "Test", refreshToken: "OLD" });
		const saved = [];
		const client = new GmailClient({ clientId: "c", clientSecret: "s" }, account, () => {}, async (t) => saved.push(t));
		let releaseRefresh;
		const revoked = [];
		globalThis.__requestUrl = (req) => {
			if (req.url.startsWith("https://oauth2.googleapis.com/revoke")) {
				revoked.push(new URL(req.url).searchParams.get("token"));
				return Promise.resolve({ status: 200 });
			}
			if (req.url === "https://oauth2.googleapis.com/token") {
				return new Promise((r) =>
					(releaseRefresh = () => r({ status: 200, json: { access_token: "A", expires_in: 3600 } })),
				);
			}
			return Promise.resolve({ status: 200, json: { emailAddress: "x", historyId: "1" }, headers: {} });
		};
		const call = client.profile();
		while (!releaseRefresh) await new Promise((r) => setTimeout(r, 5));
		assert.equal(await client.logout(), true);
		releaseRefresh();
		await assert.rejects(call, /disconnected or reconnected/);
		assert.equal(account.refreshToken, null);
		assert.deepEqual(saved, [null]);
		assert.deepEqual(revoked, ["OLD"]);

		globalThis.__requestUrl = async () => ({ status: 503 });
		account.refreshToken = "OTHER";
		assert.equal(await client.logout(), false);
		assert.equal(account.refreshToken, null);
	});

	await check("a removal trashes the attachments too, and only in the label that reported it", async () => {
		const state = { mailbox: { INBOX: ["m1"], Receipts: ["m1"] }, history: {}, expired: false };
		const labels = [
			{ gmailLabel: "INBOX", vaultSubfolder: "Inbox", enabled: true },
			{ gmailLabel: "Receipts", vaultSubfolder: "Receipts", enabled: true },
		];
		const { sync, entries } = engine(labels, state);
		await sync.syncAll();
		const dir = (folder) => `V/${folder}/_attachments/${shortId("m1")}`;
		const note = (folder) => [...entries.keys()].find((k) => k.startsWith(`V/${folder}/2026-12-01`));
		assert.ok(note("Inbox") && note("Receipts") && entries.has(dir("Inbox")) && entries.has(dir("Receipts")));

		state.history = { INBOX: ["m1"] };
		const report = await sync.syncAll();
		assert.equal(report.removed, 1);
		assert.equal(note("Inbox"), undefined);
		assert.equal(entries.has(dir("Inbox")), false);
		assert.ok(note("Receipts"), "the Receipts copy was removed");
		assert.ok(entries.has(dir("Receipts")));
	});

	await check("after an expired history cursor, mail that left the label is removed", async () => {
		const state = { mailbox: { INBOX: ["m1", "m2"] }, history: {}, expired: false };
		const { sync, account, entries } = engine([{ gmailLabel: "INBOX", vaultSubfolder: "Inbox", enabled: true }], state);
		await sync.syncAll();
		state.mailbox.INBOX = ["m2"];
		state.expired = true;
		const report = await sync.syncAll();
		assert.equal(report.removed, 1);
		const ids = Object.values(account.threads).flatMap((t) => t.messages.map((m) => m.id));
		assert.deepEqual(ids, ["m2"]);
		assert.equal(entries.has(`V/Inbox/_attachments/${shortId("m1")}`), false);
	});

	await check("the expired-cursor cleanup leaves a folder that two labels share alone", async () => {
		const state = { mailbox: { INBOX: ["m1"], Receipts: ["m2"] }, history: {}, expired: false };
		const labels = [
			{ gmailLabel: "INBOX", vaultSubfolder: "Mail", enabled: true },
			{ gmailLabel: "Receipts", vaultSubfolder: "Mail", enabled: true },
		];
		const { sync, account } = engine(labels, state);
		await sync.syncAll();
		// Turning Receipts off keeps its notes in Mail; they are still not INBOX's to remove.
		labels[1].enabled = false;
		state.expired = true;
		await sync.syncAll();
		const ids = Object.values(account.threads).flatMap((t) => t.messages.map((m) => m.id)).sort();
		assert.deepEqual(ids, ["m1", "m2"]);
	});

	if (failures) {
		console.log(`\n${failures} check(s) failed.`);
		process.exit(1);
	}
	console.log("\nAll checks passed.");
}
