// The execution frame's messages (protocol/frame.ts): the readers the frame
// and the page trust, against what a program in a worker could post.
//
//   node --test light/modules/          (Node 22.18 or later: loads the TypeScript source)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBootstrapReply, readFrameRequest, readFromRemote } from '../protocol/frame.ts';

test('the frame reads the three requests a page sends, and nothing else', () => {
	assert.deepEqual(readFrameRequest({ op: 'spawn', id: 1, url: 'https://yukibana.run/packs/python/server.js', name: 'python server', stdin: false }), {
		op: 'spawn',
		id: 1,
		url: 'https://yukibana.run/packs/python/server.js',
		name: 'python server',
		stdin: false,
	});
	assert.deepEqual(readFrameRequest({ op: 'input', id: 2, run: 3, line: 'Ada\n', extra: true }), { op: 'input', id: 2, run: 3, line: 'Ada\n' });
	assert.deepEqual(readFrameRequest({ op: 'input', id: 2, run: 3, line: null }), { op: 'input', id: 2, run: 3, line: null });
	assert.deepEqual(readFrameRequest({ op: 'terminate', id: 4 }), { op: 'terminate', id: 4 });
	for (const bad of [null, 'spawn', [], { op: 'spawn', id: 1, url: 7, name: '', stdin: false }, { op: 'input', id: 1.5, run: 1, line: '' }, { op: 'input', id: 1, run: 1, line: 3 }, { op: 'eval', id: 1 }]) {
		assert.equal(readFrameRequest(bad), null, JSON.stringify(bad));
	}
});

test("a bootstrap's reply is read only in its two shapes: a forged one of another shape is dropped", () => {
	const buffer = new SharedArrayBuffer(8);
	assert.deepEqual(readBootstrapReply({ op: 'started' }), { op: 'started' });
	assert.deepEqual(readBootstrapReply({ op: 'stdin', run: 1, buffer }), { op: 'stdin', run: 1, buffer });
	assert.equal(readBootstrapReply({ op: 'stdin', run: 1, buffer: new ArrayBuffer(8) }), null);
	assert.equal(readBootstrapReply({ op: 'stdin', run: '1', buffer }), null);
	assert.equal(readBootstrapReply({ op: 'spawn' }), null);
});

test('what reaches the page from a worker is a message or an error, never confused', () => {
	assert.deepEqual(readFromRemote([0, { type: 'stdout', text: 'hi\n' }]), [0, { type: 'stdout', text: 'hi\n' }]);
	assert.deepEqual(readFromRemote([0, [1, 'looks like an error']]), [0, [1, 'looks like an error']]);
	assert.deepEqual(readFromRemote([1, 'boom']), [1, 'boom']);
	for (const bad of [[1, 2], [2, 'x'], [0], { 0: 0, 1: 'x', length: 2 }, null]) assert.equal(readFromRemote(bad), null, JSON.stringify(bad));
});
