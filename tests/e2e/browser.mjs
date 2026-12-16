// Headless Chromium for the writer's browser tests, built so a test can never eat the machine.
//
// Why this exists: /tmp is RAM on this laptop, and the system Chromium force-installs
// ~430 MB of extensions into every new profile. Eight parallel test browsers once filled
// /tmp and memory until the desktop session died. So this launcher:
//   - runs ONE test browser at a time (a lock file; a second launch fails fast),
//   - refuses to start when memory or /tmp is already low,
//   - starts the real Chromium binary, not Omarchy's /usr/bin/chromium wrapper (which adds
//     your personal flags and extensions), without extensions, downloads or a GPU process,
//   - hides the D-Bus session bus from it: otherwise Chromium moves itself into its own
//     systemd scope (app-org.chromium.Chromium-<pid>.scope) and escapes the memory cap,
//   - keeps the profile on disk (~/.cache), not in /tmp, and deletes it afterwards,
//   - runs Chromium inside a systemd scope with a hard memory cap and a time limit,
//     so even if node is killed, the browser dies on its own,
//   - sweeps profiles and scopes left behind by earlier runs that crashed.
// It needs no npm packages: just node and the system chromium.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HOME = join(homedir(), '.cache', 'my-site-e2e');
const PROFILES = join(HOME, 'profiles');
const LOCK = join(HOME, 'browser.lock');
export const OUT = process.env.E2E_OUT || join(HOME, 'out');

const LIMITS = {
	memoryMax: process.env.E2E_MEMORY_MAX || '1G', // the browser is killed if it goes past this
	maxSeconds: Number(process.env.E2E_MAX_SECONDS || 600), // and after this long, whatever happens
	minAvailableMB: 1500, // don't start if the machine has less free memory than this
	maxTmpUsed: 0.7, // or if /tmp (RAM) is fuller than this
};

const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const scopeOf = (pid) => `my-site-e2e-${pid}.scope`;
const hasSystemd = () => spawnSync('systemd-run', ['--version'], { stdio: 'ignore' }).status === 0;
const stopScope = (pid) => spawnSync('systemctl', ['--user', 'stop', scopeOf(pid)], { stdio: 'ignore' });

function preflight() {
	const mem = readFileSync('/proc/meminfo', 'utf8');
	const availableMB = Number(/MemAvailable:\s+(\d+)/.exec(mem)?.[1] ?? 0) / 1024;
	if (availableMB < LIMITS.minAvailableMB) {
		throw new Error(`Not starting a test browser: only ${Math.round(availableMB)} MB of memory available (need ${LIMITS.minAvailableMB}).`);
	}
	const tmp = statfsSync('/tmp');
	const used = 1 - tmp.bavail / tmp.blocks;
	if (used > LIMITS.maxTmpUsed) {
		throw new Error(`Not starting a test browser: /tmp is ${Math.round(used * 100)}% full, and /tmp is RAM here. Clean it up first.`);
	}
}

/** Remove what crashed runs left behind: profiles and scopes whose test process is gone. */
function sweep() {
	mkdirSync(PROFILES, { recursive: true });
	for (const name of readdirSync(PROFILES)) {
		const pid = Number(name);
		if (pid && alive(pid)) continue;
		if (pid) stopScope(pid);
		rmSync(join(PROFILES, name), { recursive: true, force: true });
	}
	if (existsSync(LOCK) && !alive(Number(readFileSync(LOCK, 'utf8')))) rmSync(LOCK, { force: true });
}

export class CDP {
	static async connect(url) {
		const c = new CDP();
		c.ws = new WebSocket(url);
		c.id = 0;
		c.pending = new Map();
		c.handlers = new Map();
		c.ws.onmessage = (e) => {
			const m = JSON.parse(e.data);
			if (m.id && c.pending.has(m.id)) {
				const { res, rej } = c.pending.get(m.id);
				c.pending.delete(m.id);
				m.error ? rej(new Error(m.error.message)) : res(m.result);
			} else if (m.method) (c.handlers.get(m.method) || []).forEach((fn) => fn(m.params));
		};
		await new Promise((r, j) => {
			c.ws.onopen = r;
			c.ws.onerror = j;
		});
		return c;
	}
	send(method, params = {}) {
		const id = ++this.id;
		this.ws.send(JSON.stringify({ id, method, params }));
		return new Promise((res, rej) => this.pending.set(id, { res, rej }));
	}
	on(method, fn) {
		(this.handlers.get(method) || this.handlers.set(method, []).get(method)).push(fn);
	}
	once(method) {
		return new Promise((r) => {
			const fn = (p) => {
				this.handlers.set(method, this.handlers.get(method).filter((f) => f !== fn));
				r(p);
			};
			this.on(method, fn);
		});
	}
	close() {
		this.ws.close();
	}
}

export async function launch({ port = 9333, width = 1280, height = 720 } = {}) {
	sweep();
	if (existsSync(LOCK)) {
		throw new Error(`Another test browser is running (pid ${readFileSync(LOCK, 'utf8')}). Run browser tests one at a time.`);
	}
	preflight();
	writeFileSync(LOCK, String(process.pid), { flag: 'wx' });

	const pid = process.pid;
	const dir = join(PROFILES, String(pid));
	mkdirSync(join(dir, 'tmp'), { recursive: true });
	const binary = existsSync('/usr/lib/chromium/chromium') ? '/usr/lib/chromium/chromium' : 'chromium';
	const chromium = [
		binary,
		'--headless=new',
		`--remote-debugging-port=${port}`,
		`--user-data-dir=${dir}`,
		`--window-size=${width},${height}`,
		'--hide-scrollbars',
		'--no-first-run',
		'--no-default-browser-check',
		'--mute-audio',
		// The system policy force-installs extensions; none are needed (or wanted) in tests.
		'--disable-extensions',
		'--disable-background-networking',
		'--disable-component-update',
		'--disable-gpu',
		'--disable-features=Translate,MediaRouter,OptimizationHints',
		'--disable-background-timer-throttling',
		'--disable-renderer-backgrounding',
		'--disable-backgrounding-occluded-windows',
		'about:blank',
	];
	const cmd = hasSystemd()
		? [
				'systemd-run', '--user', '--scope', '--quiet', '--collect', `--unit=${scopeOf(pid)}`,
				'-p', `MemoryMax=${LIMITS.memoryMax}`, '-p', 'MemorySwapMax=0', '-p', `RuntimeMaxSec=${LIMITS.maxSeconds}`,
				'--', ...chromium,
			]
		: chromium;
	const env = {
		...process.env,
		// Chromium's own temp files go to disk, inside the profile, and are deleted with it.
		TMPDIR: join(dir, 'tmp'),
		// No session bus: Chromium can't leave our capped scope, and has no keyring or portals.
		DBUS_SESSION_BUS_ADDRESS: 'disabled:',
	};
	const proc = spawn(cmd[0], cmd.slice(1), { stdio: 'ignore', env });
	const exited = new Promise((r) => proc.once('exit', r));

	let closed = false;
	const cleanup = () => {
		if (closed) return;
		closed = true;
		stopScope(pid);
		try {
			proc.kill('SIGKILL');
		} catch {}
		rmSync(dir, { recursive: true, force: true });
		rmSync(LOCK, { force: true });
	};
	// Clean up however the test ends: normally, on an error, or on Ctrl+C / kill.
	process.on('exit', cleanup);
	for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
		process.on(sig, () => {
			cleanup();
			process.exit(130);
		});
	}
	process.on('uncaughtException', (e) => {
		console.error(e);
		cleanup();
		process.exit(1);
	});

	try {
		for (let i = 0; i < 100; i++) {
			try {
				await fetch(`http://127.0.0.1:${port}/json/version`);
				break;
			} catch {
				await sleep(100);
			}
		}
		const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
		const page = await CDP.connect(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
		const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
		const browser = await CDP.connect(version.webSocketDebuggerUrl);
		return {
			page,
			browser,
			port,
			async close() {
				// Ask Chromium to quit so it finishes writing and removes its own files,
				// then force-stop whatever is left.
				await Promise.race([browser.send('Browser.close').catch(() => {}), sleep(2000)]);
				await Promise.race([exited, sleep(5000)]);
				page.close();
				browser.close();
				cleanup();
			},
		};
	} catch (e) {
		cleanup();
		throw e;
	}
}

export async function navigate(page, url) {
	await page.send('Page.enable');
	const loaded = page.once('Page.loadEventFired');
	await page.send('Page.navigate', { url });
	await loaded;
	await sleep(300);
}
