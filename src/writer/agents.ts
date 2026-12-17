// The panel's agents: one per job, each with its own conversation per post, instructions,
// tools, context, model and effort (decision 0013). They share the post's brief, so none of
// them needs another's conversation.
//
// Defaults are starting points chosen per job; override any of them in .env, for example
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
	/** System context: the voice guide, and his latest published posts as samples. */
	voice: boolean;
	samples: boolean;
	/** Each turn includes the post body (title and description are always sent). */
	post: boolean;
	profile: boolean;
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
		voice: true,
		samples: true,
		post: true,
		profile: true,
		intro: 'Ask anything about this post. For a focused job, use one of the tabs.',
		starters: [],
		rules: `Your job: whatever he asks about this post, from a quick question to a rewrite. For a long interview, an outline, drafting, a full review or a publish check, he has dedicated tabs; you can mention them when one fits better.`,
	},
	{
		id: 'interview',
		label: 'Interview',
		model: 'sonnet',
		effort: 'low',
		tools: ['update_brief', 'update_profile'],
		read: true,
		web: false,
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
		tools: ['suggest_edit', 'comment', 'set_field'],
		read: true,
		web: true,
		voice: true,
		samples: true,
		post: true,
		profile: false,
		intro: 'Reads the whole draft like an editor and leaves suggestions as cards.',
		starters: [{ label: 'Review draft', message: 'Review this draft.' }],
		rules: `Your job: review the draft like a good editor. Look for what matters most first: a point that isn't clear, structure that loses the reader, claims or code that look wrong (check them against his notes or the web when you can), missing context, then wording, filler and repetition. Put every concrete fix on a card: suggest_edit for changes you can make (including removing or restructuring), comment for what only he can fix. Don't repeat anything listed under Rejected in the brief. After the cards, give a two or three line verdict. Don't chat beyond that.`,
	},
	{
		id: 'publish',
		label: 'Publish check',
		model: 'sonnet',
		effort: 'low',
		tools: ['comment', 'set_field', 'suggest_edit'],
		read: false,
		web: false,
		voice: true,
		samples: false,
		post: true,
		profile: false,
		intro: 'A last check before publishing: title, description, links, leftovers.',
		starters: [
			{ label: 'Ready to publish?', message: 'Is this ready to publish?' },
			{ label: 'Title & description', message: 'Suggest titles and a description for this post.' },
		],
		rules: `Your job: a final check before he publishes. Go through: a title and description that say what the post is about (offer options with set_field when they could be better); [TODO] markers, placeholders or notes left in; private details (emails, keys, account names, hostnames, full home paths); headings that start at ## and code blocks that name their language; images without alt text; broken-looking links. Put each problem on a card. Then a one-line verdict: ready, or what's left. Don't review the writing itself.`,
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
