// esbuild plugin. turndown 7.2.x (7.2.5 too) has three regexes that backtrack
// quadratically on sender HTML: a long whitespace run freezes Obsidian for
// seconds (2.9 s for a 128 KB email in the 2026-12-11 audit). This swaps them
// for linear scans with the same results while bundling, and fails the build
// if turndown's source no longer matches, so a turndown update gets reviewed.
import { readFile } from "fs/promises";

const PATCHES = [
	[
		"var extraSpace = /^`|^ .*?[^ ].* $|`$/.test(content) ? ' ' : '';",
		"var extraSpace = (content[0] === '`' || content[content.length - 1] === '`' || " +
			"(content.length > 2 && content[0] === ' ' && content[content.length - 1] === ' ' && " +
			"/[^ ]/.test(content.slice(1, -1)))) ? ' ' : '';",
	],
	[
		"var m = string.match(/^(([ \\t\\r\\n]*)(\\s*))(?:(?=\\S)[\\s\\S]*\\S)?((\\s*?)([ \\t\\r\\n]*))$/);",
		"var m = linearEdges(string);",
	],
	[
		"return output.replace(/^[\\t\\r\\n]+/, '').replace(/[\\t\\r\\n\\s]+$/, '');",
		"output = output.replace(/^[\\t\\r\\n]+/, ''); var end = output.length; " +
			"while (end > 0 && /\\s/.test(output[end - 1])) end--; return output.slice(0, end);",
	],
];

// Same groups as the edgeWhitespace regex: [whole, leading, leadingAscii,
// leadingNonAscii, trailing, trailingNonAscii, trailingAscii].
const LINEAR_EDGES = `
function linearEdges(s) {
  var ascii = function (c) { return c === ' ' || c === '\\t' || c === '\\r' || c === '\\n'; };
  var n = s.length, a = 0, b, e = n, d;
  while (a < n && ascii(s[a])) a++;
  b = a;
  while (b < n && /\\s/.test(s[b])) b++;
  if (b === n) return [s, s, s.slice(0, a), s.slice(a), '', '', ''];
  while (e > b && ascii(s[e - 1])) e--;
  d = e;
  while (d > b && /\\s/.test(s[d - 1])) d--;
  return [s, s.slice(0, b), s.slice(0, a), s.slice(a, b), s.slice(d), s.slice(d, e), s.slice(e)];
}
`;

export const linearTurndown = {
	name: "linear-turndown",
	setup(build) {
		build.onLoad({ filter: /turndown[\\/]lib[\\/]turndown\.browser\.es\.js$/ }, async (args) => {
			let src = await readFile(args.path, "utf8");
			for (const [from, to] of PATCHES) {
				if (!src.includes(from)) throw new Error(`turndown source changed; review scripts/linear-turndown.mjs (${args.path})`);
				src = src.replace(from, to);
			}
			return { contents: src + LINEAR_EDGES, loader: "js" };
		});
	},
};
