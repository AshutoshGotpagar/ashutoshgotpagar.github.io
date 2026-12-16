// Small shared UI pieces for the /write page.

const dialog = document.getElementById('confirm-dialog') as HTMLDialogElement;
const titleEl = document.getElementById('confirm-title')!;
const bodyEl = document.getElementById('confirm-body')!;
const okBtn = document.getElementById('confirm-ok') as HTMLButtonElement;

/**
 * Asks before doing something that can't be undone easily. Resolves true when confirmed.
 * `body` is a list of paragraphs; text in `backticks` is shown as code.
 */
export function confirmDialog(opts: { title: string; body: string[]; confirm: string; danger?: boolean }): Promise<boolean> {
	titleEl.textContent = opts.title;
	bodyEl.replaceChildren(
		...opts.body.map((text) => {
			const p = document.createElement('p');
			text.split(/(`[^`]+`)/).forEach((part) => {
				if (part.startsWith('`') && part.endsWith('`')) {
					const code = document.createElement('code');
					code.textContent = part.slice(1, -1);
					p.append(code);
				} else p.append(part);
			});
			return p;
		}),
	);
	okBtn.textContent = opts.confirm;
	okBtn.className = opts.danger ? 'danger' : 'primary';
	dialog.returnValue = '';
	dialog.showModal();
	okBtn.focus();
	return new Promise((resolve) => {
		dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
	});
}
