// Which parts of the /write page are open: the post list, the side panel (preview or
// Claude) and focus mode. Wide windows show the list and the panel as columns, and
// remember them. Narrow windows (a tiled half screen, say) start with just the editor:
// the list opens as a drawer and the panel slides over the editor, only when asked for.
// CSS reads the result from <body data-list> and <body data-pane>.

export type Pane = 'preview' | 'claude' | null;

/** Below this width the post list is a drawer instead of a column. */
const LIST_DRAWER = matchMedia('(max-width: 1180px)');
/** Below this width the side panel slides over the editor (keep in step with the CSS). */
const PANE_OVERLAY = matchMedia('(max-width: 900px)');

const $ = (id: string) => document.getElementById(id)!;
const body = document.body;

function savedPane(): Pane {
	const saved = localStorage.getItem('writer:pane');
	if (saved === 'preview' || saved === 'claude') return saved;
	if (saved === 'none') return null;
	// Earlier versions kept two settings.
	if (localStorage.getItem('writer:preview') === 'off') return null;
	return localStorage.getItem('writer:side') === 'claude' ? 'claude' : 'preview';
}

/** The panel wide windows show, remembered between visits. */
let wanted: Pane = savedPane();
/** The last panel chosen, so narrow windows reopen the same one. */
let lastPane: 'preview' | 'claude' = wanted ?? 'preview';
let listWanted = localStorage.getItem('writer:list') !== 'closed';
/** Narrow windows only: whether the drawer or the overlay panel is open. */
let drawerOpen = false;
let overlayOpen = false;
let beforeFocus: { pane: Pane; list: boolean } | null = null;
let shown: Pane = null;
const listeners: ((pane: Pane) => void)[] = [];

const effectivePane = (): Pane => (PANE_OVERLAY.matches ? (overlayOpen ? lastPane : null) : wanted);

function apply() {
	const next = effectivePane();
	body.dataset.pane = next ?? 'none';
	body.dataset.list = LIST_DRAWER.matches ? (drawerOpen ? 'drawer' : 'closed') : listWanted ? 'open' : 'closed';
	$('scrim').hidden = !(LIST_DRAWER.matches && drawerOpen);
	$('seg-preview').setAttribute('aria-pressed', String(next === 'preview'));
	$('seg-claude').setAttribute('aria-pressed', String(next === 'claude'));
	$('list-toggle').setAttribute('aria-expanded', String(body.dataset.list !== 'closed'));
	if (next !== shown) {
		shown = next;
		for (const fn of listeners) fn(next);
	}
}

function remember(p: Pane) {
	wanted = p;
	localStorage.setItem('writer:pane', p ?? 'none');
}

/** Shows a panel, or hides it with null. */
function setPane(p: Pane) {
	if (p) lastPane = p;
	if (PANE_OVERLAY.matches) {
		overlayOpen = !!p;
		if (p) {
			drawerOpen = false;
			remember(p);
		}
	} else remember(p);
	beforeFocus = null;
	apply();
}

function togglePane(p: 'preview' | 'claude') {
	setPane(effectivePane() === p ? null : p);
}

function toggleList() {
	if (LIST_DRAWER.matches) {
		drawerOpen = !drawerOpen;
		if (drawerOpen) overlayOpen = false;
	} else {
		listWanted = !listWanted;
		localStorage.setItem('writer:list', listWanted ? 'open' : 'closed');
	}
	apply();
}

function closeFloating() {
	drawerOpen = false;
	overlayOpen = false;
}

/** Focus mode hides the list and the panel; pressing it again brings them back. */
function toggleFocus() {
	const somethingOpen = effectivePane() !== null || body.dataset.list !== 'closed';
	if (somethingOpen) {
		const saved = { pane: wanted, list: listWanted };
		closeFloating();
		if (!LIST_DRAWER.matches) listWanted = false;
		if (!PANE_OVERLAY.matches) remember(null);
		beforeFocus = saved;
	} else if (beforeFocus) {
		listWanted = beforeFocus.list;
		remember(beforeFocus.pane);
		beforeFocus = null;
	} else {
		listWanted = true;
		remember(lastPane);
	}
	localStorage.setItem('writer:list', listWanted ? 'open' : 'closed');
	apply();
}

$('list-toggle').addEventListener('click', toggleList);
$('scrim').addEventListener('click', () => {
	drawerOpen = false;
	apply();
});
$('seg-preview').addEventListener('click', () => togglePane('preview'));
$('seg-claude').addEventListener('click', () => togglePane('claude'));
$('pane-close').addEventListener('click', () => setPane(null));
for (const query of [LIST_DRAWER, PANE_OVERLAY]) {
	query.addEventListener('change', () => {
		closeFloating();
		apply();
	});
}

window.addEventListener('keydown', (e) => {
	if ((e.ctrlKey || e.metaKey) && e.key === '.') {
		e.preventDefault();
		toggleFocus();
	} else if (e.key === 'Escape' && (drawerOpen || (overlayOpen && document.activeElement?.closest('#pane')))) {
		// Close what floats over the editor; the editor's own Esc is left alone.
		closeFloating();
		apply();
	}
});

apply();

export const layout = {
	/** The panel on screen now. */
	pane: () => effectivePane(),
	/** Whether the panel is open over the editor (narrow windows), hiding part of the post. */
	overlay: () => PANE_OVERLAY.matches && overlayOpen,
	setPane,
	/** Runs whenever the panel on screen changes, and once now. */
	onPane(fn: (pane: Pane) => void) {
		listeners.push(fn);
		fn(effectivePane());
	},
	/** After choosing a post, a drawer list gets out of the way. */
	closeDrawer() {
		if (drawerOpen) {
			drawerOpen = false;
			apply();
		}
	},
	setPostOpen(open: boolean) {
		body.classList.toggle('no-post', !open);
	},
};
