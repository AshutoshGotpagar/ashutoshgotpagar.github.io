// The request log of fake-anthropic.mjs, as the tests that check what was sent to Claude read it.
// FAKE_LOG must be the file the fake API was started with, or those checks read an old run's
// requests and fail in confusing ways (ASH-83). checkFakeLog() stops the test early if it isn't.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const FAKE_LOG_DEFAULT = join(homedir(), '.cache/headless-tests/fake.jsonl');
export const FAKE_LOG = process.env.FAKE_LOG || FAKE_LOG_DEFAULT;
export const FAKE_API = process.env.FAKE_API || 'http://127.0.0.1:4499';

/** Every request the fake API has logged since it started. */
export const fakeRequests = () =>
	readFileSync(FAKE_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

/** Sends the fake API a probe and exits if it doesn't land in FAKE_LOG. */
export async function checkFakeLog() {
	const id = `probe-${process.pid}-${Date.now()}`;
	const fail = (why) => {
		console.error(
			`${why}\nStart the fake API with the log this test reads:\n  node tests/e2e/fake-anthropic.mjs ${new URL(FAKE_API).port || 4499} ${FAKE_LOG}\n` +
				'or set FAKE_LOG to the file it writes, and FAKE_API to its address (README: "Assistant test").',
		);
		process.exit(2);
	};
	try {
		await fetch(`${FAKE_API}/__probe?id=${id}`);
	} catch {
		fail(`No fake API answers at ${FAKE_API}.`);
	}
	let found = false;
	try {
		found = fakeRequests().some((r) => r.path === `/__probe?id=${id}`);
	} catch {}
	if (!found) fail(`The fake API at ${FAKE_API} doesn't write its requests to ${FAKE_LOG}.`);
}
