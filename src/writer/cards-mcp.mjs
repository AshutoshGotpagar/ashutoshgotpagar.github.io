// A tiny MCP server (stdio, no dependencies) that gives Claude Code the writer's tools: the
// cards (suggest_edit, comment, insert_text, set_field) and the brief and profile notes. It
// only acknowledges each call. The dev server reads the calls from Claude Code's output
// stream, shows cards and saves notes.
// Tool definitions come from ai.ts through the WRITER_TOOLS environment variable.
import { createInterface } from 'node:readline';

const tools = JSON.parse(process.env.WRITER_TOOLS ?? '[]');

/** Checks required fields, string types and enums against the tool's JSON schema. */
function problem(tool, input) {
	if (!input || typeof input !== 'object') return 'Input must be an object.';
	const { properties, required } = tool.inputSchema;
	for (const key of required) {
		const spec = properties[key];
		const value = input[key];
		if (value === undefined) return `Missing ${key}.`;
		if (spec.type === 'string' && typeof value !== 'string') return `${key} must be a string.`;
		if (spec.type === 'array' && !(Array.isArray(value) && value.every((v) => typeof v === 'string'))) {
			return `${key} must be a list of strings.`;
		}
		if (spec.enum && !spec.enum.includes(value)) return `${key} must be one of: ${spec.enum.join(', ')}.`;
	}
	return null;
}

const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
const fail = (id, code, message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);

for await (const line of createInterface({ input: process.stdin })) {
	if (!line.trim()) continue;
	let msg;
	try {
		msg = JSON.parse(line);
	} catch {
		continue;
	}
	const { id, method, params } = msg;
	if (id === undefined) continue; // notifications need no answer

	switch (method) {
		case 'initialize':
			reply(id, {
				protocolVersion: params?.protocolVersion ?? '2025-06-18',
				capabilities: { tools: {} },
				serverInfo: { name: 'writer-cards', version: '1.0.0' },
			});
			break;
		case 'ping':
			reply(id, {});
			break;
		case 'tools/list':
			reply(id, { tools });
			break;
		case 'tools/call': {
			const tool = tools.find((t) => t.name === params?.name);
			if (!tool) {
				fail(id, -32602, `Unknown tool ${params?.name}`);
				break;
			}
			const issue = problem(tool, params.arguments);
			reply(id, {
				content: [{ type: 'text', text: issue ?? tool.ack ?? 'Shown to the author as a card.' }],
				...(issue ? { isError: true } : {}),
			});
			break;
		}
		default:
			fail(id, -32601, `Method not found: ${method}`);
	}
}
