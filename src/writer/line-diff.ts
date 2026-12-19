// Compares two versions of a post for the History view (ASH-80): line by line, and word by word
// inside a line that changed. No DOM here, so it's unit tested.

export interface Part {
	text: string;
	/** Removed (on the old side) or added (on the new side). */
	changed: boolean;
}

export interface Row {
	/** `same` on both sides; `del` only in the old text; `ins` only in the new; `chg` a line edited in place. */
	kind: 'same' | 'del' | 'ins' | 'chg';
	text: string;
	/** For `chg`: the line in pieces, with the changed words marked. */
	parts?: Part[];
}

export interface Comparison {
	old: Row[];
	new: Row[];
	/** Places where the texts differ (runs of changed lines). */
	changes: number;
}

type Op<T> = { op: 'same'; a: T; b: T } | { op: 'del'; a: T } | { op: 'ins'; b: T };

/** Too big to compare cell by cell: past this, the middle is shown as removed and added. */
const MAX_CELLS = 4_000_000;

/** A shortest edit between two lists, as same/del/ins steps (longest common subsequence). */
export function diff<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean = (x, y) => x === y): Op<T>[] {
	let start = 0;
	while (start < a.length && start < b.length && eq(a[start], b[start])) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && eq(a[endA - 1], b[endB - 1])) endA--, endB--;
	const head: Op<T>[] = a.slice(0, start).map((x, i) => ({ op: 'same', a: x, b: b[i] }));
	const tail: Op<T>[] = a.slice(endA).map((x, i) => ({ op: 'same', a: x, b: b[endB + i] }));
	const midA = a.slice(start, endA);
	const midB = b.slice(start, endB);
	const n = midA.length;
	const m = midB.length;
	const mid: Op<T>[] = [];
	if (n * m > MAX_CELLS) {
		mid.push(...midA.map((x) => ({ op: 'del' as const, a: x })), ...midB.map((y) => ({ op: 'ins' as const, b: y })));
	} else {
		// len[i][j]: the longest common subsequence of midA[i..] and midB[j..].
		const w = m + 1;
		const len = new Uint32Array((n + 1) * w);
		for (let i = n - 1; i >= 0; i--)
			for (let j = m - 1; j >= 0; j--)
				len[i * w + j] = eq(midA[i], midB[j]) ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
		let i = 0;
		let j = 0;
		while (i < n || j < m) {
			if (i < n && j < m && eq(midA[i], midB[j])) mid.push({ op: 'same', a: midA[i++], b: midB[j++] });
			else if (j < m && (i === n || len[i * w + j + 1] >= len[(i + 1) * w + j])) mid.push({ op: 'ins', b: midB[j++] });
			else mid.push({ op: 'del', a: midA[i++] });
		}
	}
	return [...head, ...mid, ...tail];
}

/** One edited line, word by word: the old line's removed words and the new line's added ones. */
function words(a: string, b: string): [Part[], Part[]] {
	const ta = a.split(/(\s+)/).filter(Boolean);
	const tb = b.split(/(\s+)/).filter(Boolean);
	const left: Part[] = [];
	const right: Part[] = [];
	const push = (parts: Part[], text: string, changed: boolean) => {
		const last = parts.at(-1);
		// Spaces between two changed words belong to the change, so it reads as one marked phrase.
		if (last && (last.changed === changed || (!changed && !text.trim() && last.changed))) last.text += text;
		else parts.push({ text, changed });
	};
	for (const step of diff(ta, tb)) {
		if (step.op === 'same') push(left, step.a, false), push(right, step.b, false);
		else if (step.op === 'del') push(left, step.a, true);
		else push(right, step.b, true);
	}
	return [trimMarks(left), trimMarks(right)];
}

/** Space at either end of a marked phrase goes back to the unmarked text beside it. */
function trimMarks(parts: Part[]): Part[] {
	const out: Part[] = [];
	for (const p of parts) {
		if (!p.changed) {
			out.push(p);
			continue;
		}
		const [, lead, word, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(p.text)!;
		out.push({ text: lead, changed: false }, { text: word, changed: true }, { text: trail, changed: false });
	}
	return out.reduce<Part[]>((acc, p) => {
		const last = acc.at(-1);
		if (!p.text) return acc;
		if (last && last.changed === p.changed) last.text += p.text;
		else acc.push({ ...p });
		return acc;
	}, []);
}

/** Both sides of a comparison, row for row as each side reads, with what changed marked. */
export function compare(oldText: string, newText: string): Comparison {
	const ops = diff(oldText.split('\n'), newText.split('\n'), (x, y) => x.trimEnd() === y.trimEnd());
	const out: Comparison = { old: [], new: [], changes: 0 };
	for (let k = 0; k < ops.length; ) {
		const step = ops[k];
		if (step.op === 'same') {
			out.old.push({ kind: 'same', text: step.a });
			out.new.push({ kind: 'same', text: step.b });
			k++;
			continue;
		}
		// A run of changes: removed lines, then added ones. Pair them up as edits in place where
		// the lines still share words, so a one-word change doesn't mark the whole paragraph.
		const dels: string[] = [];
		const ins: string[] = [];
		for (; k < ops.length && ops[k].op !== 'same'; k++) {
			const o = ops[k];
			if (o.op === 'del') dels.push(o.a);
			else if (o.op === 'ins') ins.push(o.b);
		}
		out.changes++;
		const paired = Math.min(dels.length, ins.length);
		for (let p = 0; p < Math.max(dels.length, ins.length); p++) {
			const a = dels[p];
			const b = ins[p];
			if (p < paired && a.trim() && b.trim()) {
				const [left, right] = words(a, b);
				const kept = left.filter((x) => !x.changed && x.text.trim()).length;
				if (kept) {
					out.old.push({ kind: 'chg', text: a, parts: left });
					out.new.push({ kind: 'chg', text: b, parts: right });
					continue;
				}
			}
			if (a !== undefined) out.old.push({ kind: 'del', text: a });
			if (b !== undefined) out.new.push({ kind: 'ins', text: b });
		}
	}
	return out;
}
