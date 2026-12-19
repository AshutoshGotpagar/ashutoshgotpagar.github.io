// The Sources sheet in the Claude panel (ASH-70, decision 0017): files, pasted text and saved
// web pages for this post, which Claude reads only when a question needs them.
import { confirmDialog } from './ui';

interface Source {
	file: string;
	kind: 'file' | 'text' | 'link';
	name: string;
	size: number;
	added: string;
	url?: string;
	fetched?: string;
	from?: string;
}

interface Host {
	slug(): string | null;
	toast(message: string, error?: boolean): void;
	/** Closes the panel's other sheets before this one opens. */
	beforeOpen(): Promise<void> | void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function createSourcesPanel(host: Host) {
	const el = $('claude-sources');
	const list = $('claude-sources-list');
	const btn = $<HTMLButtonElement>('claude-sources-btn');
	const count = $('claude-sources-count');
	const fileInput = $<HTMLInputElement>('claude-sources-input');
	const linkForm = $<HTMLFormElement>('claude-sources-link-form');
	const urlInput = $<HTMLInputElement>('claude-sources-url');
	const editor = $<HTMLFormElement>('claude-sources-editor');
	const nameInput = $<HTMLInputElement>('claude-sources-name');
	const bodyInput = $<HTMLTextAreaElement>('claude-sources-body');
	const status = $('claude-sources-status');
	const drop = $('claude-drop');
	let items: Source[] = [];
	/** The text source being edited, or null for a new one. */
	let editing: string | null = null;
	let working = 0;

	const api = (path: string, slug: string, extra = '') => `/__writer/ai/${path}?slug=${encodeURIComponent(slug)}${extra}`;

	async function call(url: string, init?: RequestInit) {
		const res = await fetch(url, init);
		const body = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(body.error ?? res.statusText);
		return body;
	}

	/** Runs a change, shows what's happening, and takes the list the server sends back. */
	async function change(label: string, fn: (slug: string) => Promise<any>) {
		const slug = host.slug();
		if (!slug) return null;
		working++;
		status.textContent = label;
		status.hidden = false;
		try {
			const body = await fn(slug);
			if (host.slug() !== slug) return null;
			if (body?.items) setItems(body.items);
			if (body?.warning) host.toast(body.warning, true);
			return body;
		} catch (err) {
			host.toast((err as Error).message, true);
			return null;
		} finally {
			if (--working === 0) status.hidden = true;
		}
	}

	function setItems(next: Source[]) {
		items = next;
		count.textContent = String(items.length);
		count.hidden = !items.length;
		btn.setAttribute('aria-label', items.length ? `Sources, ${items.length}` : 'Sources');
		if (!el.hidden) render();
	}

	async function refresh() {
		const slug = host.slug();
		if (!slug) return setItems([]);
		const body = await fetch(api('sources', slug))
			.then((r) => (r.ok ? r.json() : null))
			.catch(() => null);
		if (body && host.slug() === slug) setItems(body.items ?? []);
	}

	function size(n: number) {
		return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
	}
	const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');

	function what(s: Source) {
		if (s.kind === 'text') return `Pasted text · ${size(s.size)}`;
		if (s.kind === 'link') {
			const host = (() => {
				try {
					return new URL(s.url ?? '').hostname.replace(/^www\./, '');
				} catch {
					return s.url ?? '';
				}
			})();
			return `Page from ${host} · saved ${day(s.fetched)} · ${size(s.size)}`;
		}
		const ext = s.file.split('.').pop()?.toUpperCase() ?? '';
		if (s.from) return `${s.from === 'docx' ? 'Word file' : 'Web page file'}, kept as Markdown · ${size(s.size)}`;
		return `${['PNG', 'JPG', 'JPEG', 'GIF', 'WEBP'].includes(ext) ? 'Image' : ext} · ${size(s.size)}`;
	}

	function render() {
		editor.hidden = editing === null && !editor.dataset.open;
		list.hidden = !editor.hidden;
		if (!items.length) {
			list.replaceChildren(
				Object.assign(document.createElement('p'), {
					className: 'hint',
					textContent: 'No sources yet. Add a PDF, a screenshot or your notes, paste some text, or save a page from a link. You can also drop files onto the panel.',
				}),
			);
			return;
		}
		list.replaceChildren(...items.map(row));
	}

	function row(s: Source) {
		const r = document.createElement('div');
		r.className = 'archive-row source-row';
		r.dataset.file = s.file;
		const info = document.createElement('div');
		info.className = 'archive-what';
		const name = document.createElement('strong');
		name.textContent = s.name;
		name.title = s.url ?? s.name;
		const meta = document.createElement('span');
		meta.className = 'hint';
		meta.textContent = what(s);
		info.append(name, meta);
		const actions = document.createElement('div');
		actions.className = 'archive-actions';
		const button = (label: string, fn: () => void, cls = 'small', title = '') => {
			const b = document.createElement('button');
			b.type = 'button';
			b.className = cls;
			b.textContent = label;
			if (title) b.title = title;
			b.addEventListener('click', fn);
			actions.append(b);
		};
		if (s.kind === 'text') button('Edit', () => openEditor(s), 'small', 'Change the text');
		if (s.kind === 'link') {
			button('Refresh', () => change('Fetching the page again…', (slug) => call(api('source/refresh', slug, `&file=${encodeURIComponent(s.file)}`), { method: 'POST' })).then((b) => b && host.toast('Saved the page again.')), 'small', 'Fetch the page again and replace the saved copy');
			const open = document.createElement('a');
			open.className = 'button button-link';
			open.href = s.url ?? '#';
			open.target = '_blank';
			open.rel = 'noopener noreferrer';
			open.textContent = 'Open';
			open.title = s.url ?? '';
			actions.append(open);
		}
		button('Rename', () => rename(r, s), 'small quiet');
		button('Remove', () => remove(s), 'small quiet');
		r.append(info, actions);
		return r;
	}

	/** Renames in place: Enter saves, Esc cancels. */
	function rename(r: HTMLElement, s: Source) {
		const field = document.createElement('input');
		field.type = 'text';
		field.value = s.name;
		field.className = 'source-rename';
		field.setAttribute('aria-label', `New name for ${s.name}`);
		const info = r.querySelector('.archive-what')!;
		info.querySelector('strong')!.replaceWith(field);
		field.focus();
		field.select();
		let done = false;
		const finish = async (save: boolean) => {
			if (done) return;
			done = true;
			const next = field.value.trim();
			if (save && next && next !== s.name) {
				await change('Renaming…', (slug) => call(api('source', slug, `&file=${encodeURIComponent(s.file)}`), { method: 'PUT', body: JSON.stringify({ name: next }) }));
			}
			render();
		};
		field.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				finish(true);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				finish(false);
			}
		});
		field.addEventListener('blur', () => finish(true));
	}

	async function remove(s: Source) {
		const ok = await confirmDialog({
			title: `Remove "${s.name}"?`,
			body: ['Claude stops seeing it from your next message. What it already read stays in the conversation.'],
			confirm: 'Remove',
			danger: true,
		});
		if (!ok) return;
		const body = await change('Removing…', (slug) => call(api('source', slug, `&file=${encodeURIComponent(s.file)}`), { method: 'DELETE' }));
		if (body) host.toast(`Removed "${s.name}".`);
	}

	async function openEditor(s?: Source) {
		const slug = host.slug();
		if (!slug) return;
		linkForm.hidden = true;
		editing = s?.file ?? null;
		editor.dataset.open = '1';
		nameInput.value = s?.name ?? '';
		bodyInput.value = '';
		render();
		if (s) {
			bodyInput.disabled = true;
			try {
				bodyInput.value = (await call(api('source', slug, `&file=${encodeURIComponent(s.file)}`))).text;
			} catch (err) {
				host.toast(`Couldn't open it: ${(err as Error).message}`, true);
			}
			bodyInput.disabled = false;
		}
		(s ? bodyInput : nameInput).focus();
	}

	function closeEditor() {
		editing = null;
		delete editor.dataset.open;
		render();
	}

	editor.addEventListener('submit', async (e) => {
		e.preventDefault();
		const name = nameInput.value.trim();
		const text = bodyInput.value;
		if (!text.trim()) return host.toast('Paste some text first.', true);
		const body = editing
			? await change('Saving…', (slug) => call(api('source', slug, `&file=${encodeURIComponent(editing!)}`), { method: 'PUT', body: JSON.stringify({ name: name || undefined, text }) }))
			: await change('Saving…', (slug) => call(api('sources', slug, '&kind=text'), { method: 'POST', body: JSON.stringify({ name, text }) }));
		if (!body) return;
		host.toast(editing ? 'Saved.' : `Added "${body.source.name}".`);
		closeEditor();
	});
	editor.querySelector('[data-cancel]')!.addEventListener('click', closeEditor);

	linkForm.addEventListener('submit', async (e) => {
		e.preventDefault();
		const url = urlInput.value.trim();
		if (!url) return;
		const body = await change('Fetching the page…', (slug) => call(api('sources', slug, '&kind=link'), { method: 'POST', body: JSON.stringify({ url }) }));
		if (!body) return;
		urlInput.value = '';
		linkForm.hidden = true;
		if (!body.warning) host.toast(`Saved "${body.source.name}".`);
	});
	linkForm.querySelector('[data-cancel]')!.addEventListener('click', () => (linkForm.hidden = true));

	async function upload(files: File[]) {
		if (!host.slug()) return host.toast('Open a post first: each post has its own sources.', true);
		for (const f of files) {
			const body = await change(`Adding ${f.name}…`, (slug) => call(api('sources', slug, `&kind=file&name=${encodeURIComponent(f.name)}`), { method: 'POST', body: f }));
			if (body) host.toast(body.source.from ? `Added "${f.name}" as Markdown, so Claude can read it.` : `Added "${f.name}".`);
		}
	}

	$('claude-sources-file').addEventListener('click', () => fileInput.click());
	fileInput.addEventListener('change', () => {
		const files = [...(fileInput.files ?? [])];
		fileInput.value = '';
		if (files.length) upload(files);
	});
	$('claude-sources-text').addEventListener('click', () => openEditor());
	$('claude-sources-link').addEventListener('click', () => {
		closeEditor();
		linkForm.hidden = false;
		urlInput.focus();
	});

	async function open() {
		if (!host.slug()) return host.toast('Open a post first: each post has its own sources.', true);
		await host.beforeOpen();
		el.hidden = false;
		render();
		await refresh();
		$<HTMLButtonElement>('claude-sources-file').focus();
	}

	function close() {
		el.hidden = true;
		linkForm.hidden = true;
		editing = null;
		delete editor.dataset.open;
	}

	btn.addEventListener('click', () => (el.hidden ? open() : close()));
	$('claude-sources-close').addEventListener('click', close);
	el.addEventListener('keydown', (e) => {
		if (e.key !== 'Escape') return;
		e.stopPropagation();
		if (!editor.hidden) closeEditor();
		else if (!linkForm.hidden) linkForm.hidden = true;
		else close();
	});

	// Files dropped anywhere on the Claude panel become sources.
	const panel = $('claude');
	let depth = 0;
	const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
	panel.addEventListener('dragenter', (e) => {
		if (!hasFiles(e) || !host.slug()) return;
		e.preventDefault();
		depth++;
		drop.hidden = false;
	});
	panel.addEventListener('dragover', (e) => {
		if (!hasFiles(e) || !host.slug()) return;
		e.preventDefault();
		e.dataTransfer!.dropEffect = 'copy';
	});
	panel.addEventListener('dragleave', () => {
		if (--depth <= 0) {
			depth = 0;
			drop.hidden = true;
		}
	});
	panel.addEventListener('drop', async (e) => {
		if (!hasFiles(e)) return;
		e.preventDefault();
		depth = 0;
		drop.hidden = true;
		const files = [...(e.dataTransfer?.files ?? [])];
		if (!files.length) return;
		if (el.hidden) await open();
		upload(files);
	});

	return {
		open,
		close,
		isOpen: () => !el.hidden,
		/** Called when another post opens. */
		postChanged() {
			close();
			setItems([]);
			refresh();
		},
	};
}
