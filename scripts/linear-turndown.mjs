// esbuild plugin. turndown 7.2.x (7.2.5 too) has steps that grow with the
// square of the input on sender HTML: three regexes on whitespace runs (2.9 s
// for a 128 KB email in the 2026-12-11 audit), the join of sibling nodes, and
// <ol> numbering. This swaps them for linear code with the same results while
// bundling, and fails the build if turndown's source no longer matches, so a
// turndown update gets reviewed.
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
	// process() joined each child onto the whole output so far, and join()
	// reads the output's last characters, which makes V8 copy the entire
	// string once per child: quadratic in the number of siblings (1.7 s for
	// 50,000 <br> under Node). Same joining rule, on a list of parts instead.
	[
		`function process(parentNode) {
  var self = this;
  return reduce.call(parentNode.childNodes, function (output, node) {
    node = new Node(node, self.options);
    var replacement = '';
    if (node.nodeType === 3) {
      replacement = node.isCode ? node.nodeValue : self.escape(node.nodeValue);
    } else if (node.nodeType === 1) {
      replacement = replacementForNode.call(self, node);
    }
    return join(output, replacement);
  }, '');
}`,
		`function process(parentNode) {
  var self = this;
  var parts = [];
  var trail = 0;
  reduce.call(parentNode.childNodes, function (_, node) {
    node = new Node(node, self.options);
    var replacement = '';
    if (node.nodeType === 3) {
      replacement = node.isCode ? node.nodeValue : self.escape(node.nodeValue);
    } else if (node.nodeType === 1) {
      replacement = replacementForNode.call(self, node);
    }
    trail = linearJoin(parts, trail, replacement);
  }, null);
  return parts.join('') + '\\n'.repeat(trail);
}`,
	],
	// The <ol> item number came from indexOf over the list's children, once
	// per item: 36 s for a 255 KB list in Chromium. Index each list once.
	[
		"var index = Array.prototype.indexOf.call(parent.children, node);",
		"var index = listItemIndex(parent, node);",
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

// join(output, replacement) from turndown, applied to output held as
// parts.join('') + '\\n'.repeat(trail), where parts never ends in a newline.
function linearJoin(parts, trail, replacement) {
  var lead = 0;
  while (lead < replacement.length && replacement[lead] === '\\n') lead++;
  var sep = '\\n\\n'.substring(0, Math.max(trail, lead));
  if (lead === replacement.length) return sep.length;
  var end = replacement.length;
  while (replacement[end - 1] === '\\n') end--;
  parts.push(sep, replacement.slice(lead, end));
  return replacement.length - end;
}

var listIndexes = new WeakMap();
function listItemIndex(list, item) {
  var map = listIndexes.get(list);
  if (!map) {
    map = new Map();
    for (var el = list.firstElementChild, i = 0; el; el = el.nextElementSibling, i++) map.set(el, i);
    listIndexes.set(list, map);
  }
  var index = map.get(item);
  return index === undefined ? -1 : index;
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
