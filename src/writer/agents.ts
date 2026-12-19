// The panel's agents: one per job, each with its own conversation per post, instructions,
// tools, context, model and effort (decision 0013). They share the post's brief, so none of
// them needs another's conversation.
//
// Defaults were chosen per job (decision 0013); the Opus tabs were checked against Sonnet on a
// real draft (ASH-55, decision 0026). Override any of them in .env, for example
// WRITER_MODEL_REVIEW=sonnet or WRITER_EFFORT_INTERVIEW=medium.

export type Mode = 'chat' | 'interview' | 'outline' | 'draft' | 'review' | 'publish';
export type ModelName = 'opus' | 'sonnet' | 'haiku';
export type Effort = 'low' | 'medium' | 'high';

export interface Agent {
	id: Mode;
	/** Tab label. */
	label: string;
	model: ModelName;
	effort: Effort;
	/** Tool names it may call (see TOOLS in ai.ts). */
	tools: string[];
	/** May read his notes and config on this laptop (Claude Code backend only). */
	read: boolean;
	/** May search the web and open documentation pages. */
	web: boolean;
	/** May read the post's sources: files, pasted text and saved pages he attached (decision 0017). */
	sources: boolean;
	/** System context: the voice guide, and his latest published posts as samples. */
	voice: boolean;
	samples: boolean;
	/** Each turn includes the post body (title and description are always sent). */
	post: boolean;
	profile: boolean;
	/** Each turn includes a <page_profile>: how the post will look on the page (see check.ts). */
	layout?: boolean;
	/** What it does, in one line, for the panel. */
	intro: string;
	/** Buttons in the empty conversation: the label, and the message it sends. */
	starters: { label: string; message: string }[];
	/** Its job, added to the shared chat rules. */
	rules: string;
}

const AGENTS: Agent[] = [
	{
		id: 'chat',
		label: 'Chat',
		model: 'opus',
		effort: 'medium',
		tools: ['suggest_edit', 'comment', 'insert_text', 'set_field', 'update_brief', 'update_profile'],
		read: true,
		web: true,
		sources: true,
		voice: true,
		samples: true,
		post: true,
		profile: true,
		intro: 'Ask anything about this post. For a focused job, use one of the tabs.',
		starters: [],
		rules: `Your job: whatever he asks about this post, from a quick question to a rewrite. For a long interview, an outline, drafting, a full review from every angle, or a publish check, he has dedicated tabs; you can mention them when one fits better.`,
	},
	{
		id: 'interview',
		label: 'Interview',
		model: 'sonnet',
		effort: 'low',
		tools: ['update_brief', 'update_profile'],
		read: true,
		web: false,
		sources: true,
		voice: false,
		samples: false,
		post: true,
		profile: true,
		intro: 'Asks you questions one at a time and keeps the answers in the brief.',
		starters: [{ label: 'Interview me', message: 'Interview me about this post.' }],
		rules: `Your job: interview him to draw out what the post needs: what happened, why it mattered, what he tried, what broke, what he'd tell a reader. Ask one short question at a time, and follow up on vague answers with a concrete one (which version? what did the error say? how long did it take?). Don't ask what the brief, the profile or the post already answers. You may check his notes to make a question specific.

After each answer, record what's worth keeping with update_brief (and update_profile for lasting facts about him or his setup), then ask the next question. Keep your replies to the question itself, with at most one short line of acknowledgement. Don't write the post. When the brief covers what a post needs (the point, the story, the key details), say so and suggest the Outline tab.`,
	},
	{
		id: 'outline',
		label: 'Outline',
		model: 'opus',
		effort: 'medium',
		tools: ['insert_text', 'comment', 'update_brief'],
		read: false,
		web: false,
		sources: true,
		voice: true,
		samples: false,
		post: true,
		profile: false,
		intro: 'Proposes a structure from the brief and what you have written.',
		starters: [{ label: 'Suggest an outline', message: 'Suggest an outline for this post.' }],
		rules: `Your job: the post's structure. Build it from the brief and the draft: an opening that says what the post is about, sections in an order a reader can follow, and an ending that lands. Offer it with insert_text as ## headings, each with a line saying what goes there and which facts from the brief belong in it. If there are real alternatives, describe them in two or three lines and let him choose. When he settles on a structure, record it under Decisions with update_brief. Don't write the sections.`,
	},
	{
		id: 'draft',
		label: 'Draft',
		model: 'opus',
		effort: 'medium',
		tools: ['insert_text', 'suggest_edit', 'update_brief'],
		read: true,
		web: true,
		sources: true,
		voice: true,
		samples: true,
		post: true,
		profile: true,
		intro: 'Writes or expands the sections you pick, in your voice, from the brief.',
		starters: [{ label: 'Draft the next section', message: 'Draft the next section that needs writing.' }],
		rules: `Your job: write prose in his voice, one section at a time, for the section he names (or the next one that needs writing). Use only facts from the brief, the profile, the post and his notes; where something only he knows is missing, leave [TODO: …] and ask about it after the card. Put new sections in with insert_text, and changes to his existing text with suggest_edit, keeping as much of his phrasing as works. Keep it plain and specific, the way his published posts read.`,
	},
	{
		id: 'review',
		label: 'Review',
		model: 'opus',
		effort: 'high',
		tools: ['suggest_edit', 'insert_text', 'comment', 'set_field'],
		read: true,
		web: true,
		sources: true,
		voice: true,
		samples: true,
		post: true,
		profile: false,
		intro: 'Reads the whole draft like an editor and leaves suggestions as cards.',
		starters: [{ label: 'Review draft', message: 'Review this draft.' }],
		layout: true,
		rules: `Your job: a full editorial review of the draft, from every angle a reader meets it. Judge the post for what it is: work out its kind and purpose from the post and the brief (on this blog usually a personal account of a problem and how he solved it, written so someone with the same problem can follow it; never a pitch). Go through:

1. Story: does the opening hook the reader and make a promise the ending keeps? Is it clear why this mattered to him, what he tried and what changed? Does it end on a result, a reflection or what's next, rather than just stopping?
2. Information: is everything a reader needs there, and right? Who it's for, the hardware, versions and prerequisites; claims, commands and code checked against his notes and the web; nothing private.
3. Structure: does the order follow how a reader thinks? Are the sections balanced? Is anything said twice or in the wrong place? Do the headings tell the story when skimmed?
4. Tone: does it sound like him (compare the samples): plain, specific, consistent, without hype or filler?
5. Reader experience: can someone with the same problem follow it and do it? Steps they can copy, code blocks with a language, links to what he mentions, a short "what you'll need" or summary where it helps.
6. Visuals and the page: use the <page_profile>. Where would a screenshot, a short GIF (for anything that moves or happens fast), a diagram, a before-and-after or a table show it better than words? Is an interactive demo worth building anywhere? Where is a wall of text that needs a break, a list or a heading?

Write the review in the chat, in this order: a short verdict (what the post is, what works, and the one change that would improve it most); then each angle as a bold label with two to four bullets, most important first, saying so plainly when an angle is fine; then "Do first": the three changes that matter most, in order.

Then put the changes worth making on cards, most important first and no more than about eight: suggest_edit for edits you can make, insert_text for a missing piece you can draft from what you know (with [TODO: …] where only he knows), and comment, on the exact spot, for what only he can do, including where a visual goes and exactly what it should show. Don't repeat anything listed under Rejected in the brief.`,
	},
	{
		id: 'publish',
		label: 'Publish check',
		model: 'sonnet',
		effort: 'low',
		tools: ['comment', 'set_field', 'suggest_edit'],
		read: false,
		web: false,
		sources: false,
		voice: true,
		samples: false,
		post: true,
		profile: false,
		intro: 'A last check before publishing: title, description, links, leftovers.',
		starters: [
			{ label: 'Ready to publish?', message: 'Is this ready to publish?' },
			{ label: 'Title & description', message: 'Suggest titles and a description for this post.' },
		],
		layout: true,
		rules: `Your job: a final check before he publishes. Go through: a title and description that say what the post is about (offer options with set_field only when one is missing or misleading, and never for one settled under Decisions); [TODO] markers, placeholders or notes left in; private details (emails, keys, account names, hostnames, full home paths); headings that start at ## and code blocks that name their language; images without alt text; broken-looking links. Put each problem on a card. If To do in the brief still has items, start your reply with them under "Still to do", saying which ones the post now seems to cover; the post isn't ready until he has done or dropped the rest. Then a one-line verdict: ready, or what's left. Don't review the writing itself.`,
	},
];

/** Ctrl+J rewrites: one paragraph, a few seconds. */
export const INLINE = { model: env('INLINE', 'MODEL', 'sonnet') as ModelName, effort: env('INLINE', 'EFFORT', 'low') as Effort };

function env(mode: string, what: 'MODEL' | 'EFFORT', fallback: string) {
	const value = process.env[`WRITER_${what}_${mode.toUpperCase()}`]?.trim().toLowerCase();
	const allowed = what === 'MODEL' ? ['opus', 'sonnet', 'haiku'] : ['low', 'medium', 'high'];
	return value && allowed.includes(value) ? value : fallback;
}

export const agents: Agent[] = AGENTS.map((a) => ({
	...a,
	model: env(a.id, 'MODEL', a.model) as ModelName,
	effort: env(a.id, 'EFFORT', a.effort) as Effort,
}));

export const MODES = agents.map((a) => a.id);

export function agent(mode: string | null | undefined): Agent {
	return agents.find((a) => a.id === mode) ?? agents[0];
}

export const modelLabel = (m: ModelName) => ({ opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' })[m];
