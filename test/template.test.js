// Checks templates/rss-to-fuxux-drafts.json against the built node: the node type and
// parameter names exist, and a sample RSS item turns into the post body we expect.
// No n8n, no network: n8n expressions are evaluated here with a tiny stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { Fuxux } = require('../dist/nodes/Fuxux/Fuxux.node.js');
const { buildCreatePostBody } = require('../dist/nodes/Fuxux/shared/createPost.js');
const pkg = require('../package.json');

const workflow = JSON.parse(fs.readFileSync(path.join(__dirname, '../templates/rss-to-fuxux-drafts.json'), 'utf8'));
const fuxuxNode = workflow.nodes.find((n) => n.type.endsWith('.fuxux'));
const description = new Fuxux().description;

// "={{ a }} text {{ b }}" -> evaluate each {{ }} with $json in scope.
function resolve(value, $json) {
	if (typeof value !== 'string' || !value.startsWith('=')) return value;
	return value.slice(1).replace(/\{\{([\s\S]+?)\}\}/g, (_, expr) => String(new Function('$json', `return (${expr});`)($json)));
}

const item = {
	title: 'How we cut our build time in half',
	link: 'https://example.com/blog/build-time',
	contentSnippet: 'We moved the slowest step to a cache and stopped rebuilding images that did not change.',
};

test('template: node type is this package and its node name', () => {
	assert.equal(fuxuxNode.type, `${pkg.name}.${description.name}`);
	assert.equal(fuxuxNode.typeVersion, description.version);
});

test('template: every parameter it sets exists on the node', () => {
	const names = new Set(description.properties.map((p) => p.name));
	for (const key of Object.keys(fuxuxNode.parameters)) assert.ok(names.has(key), `unknown parameter ${key}`);
	const options = description.properties.find((p) => p.name === 'options');
	assert.ok(options.options.some((o) => o.name === 'overrides'), 'options.overrides missing');
	const platforms = description.properties.find((p) => p.name === 'platforms').options.map((o) => o.value);
	for (const p of fuxuxNode.parameters.platforms) assert.ok(platforms.includes(p), `unknown platform ${p}`);
});

test('template: a sample RSS item becomes three drafts, Bluesky shorter', () => {
	const p = fuxuxNode.parameters;
	const body = buildCreatePostBody({
		mode: p.mode,
		platforms: p.platforms,
		caption: resolve(p.caption, item),
		overrides: p.options.overrides.caption.map((o) => ({ platform: o.platform, caption: resolve(o.caption, item) })),
	});
	assert.equal(body.draft, true);
	assert.deepEqual(Object.keys(body.captions).sort(), ['bluesky', 'linkedin', 'threads']);
	assert.match(body.captions.linkedin, /^How we cut our build time in half\n\nWe moved/);
	assert.match(body.captions.linkedin, /https:\/\/example\.com\/blog\/build-time$/);
	assert.equal(body.captions.bluesky, 'How we cut our build time in half\n\nhttps://example.com/blog/build-time');
	assert.ok(body.captions.bluesky.length <= 300);
});

test('template: a long excerpt is cut at a whole word with an ellipsis', () => {
	// The real item from the 21 Oct end-to-end test: the old 200-character cut ended in "what's ha".
	const long = {
		title: "Stripe told us a plan changed. It hadn't.",
		link: 'https://dev.to/fuxuxscheduler/stripe-told-us-a-plan-changed-it-hadnt-5bkk',
		contentSnippet:
			"We run a small social media scheduler, and the events we care about send us a message in Telegram: a new sign-up, a new subscription, a plan change, a billing error. It's a cheap way to know what's happening without opening a dashboard.\nLast Friday afternoon one of those messages said:",
	};
	const caption = resolve(fuxuxNode.parameters.caption, long);
	const excerpt = caption.split('\n\n')[1];
	assert.ok(excerpt.endsWith('know what’s…') || excerpt.endsWith("know what's…"), excerpt);
	assert.ok(excerpt.length <= 201, String(excerpt.length));
	assert.ok(!/\n/.test(excerpt));
});

test('template: the trigger feeds the Fuxux node', () => {
	const trigger = workflow.nodes.find((n) => n.type === 'n8n-nodes-base.rssFeedReadTrigger');
	assert.equal(workflow.connections[trigger.name].main[0][0].node, fuxuxNode.name);
});
