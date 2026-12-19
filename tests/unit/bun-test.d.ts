// Minimal types for Bun's test runner, so `tsc` checks the unit tests without @types/bun.
declare module 'bun:test' {
	export function describe(name: string, fn: () => void): void;
	export function test(name: string, fn: () => void | Promise<void>): void;
	export function expect(value: unknown): any;
	export function beforeEach(fn: () => void | Promise<void>): void;
	export function afterEach(fn: () => unknown): void;
}
