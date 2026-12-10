// The measured worker: echoes a ping, posts a burst of n messages, and sends
// an ArrayBuffer back by transfer.
onmessage = (e) => {
	const m = e.data;
	if (m.op === 'ping') postMessage({ op: 'pong', i: m.i });
	else if (m.op === 'burst') {
		for (let i = 0; i < m.n; i++) postMessage({ op: 'line', text: `line ${i}\n` });
		postMessage({ op: 'end' });
	} else if (m.op === 'chunked') {
		// The same 1000 lines, coalesced by the worker into one message per 100 lines.
		let text = '';
		for (let i = 0; i < m.n; i++) {
			text += `line ${i}\n`;
			if ((i + 1) % 100 === 0) {
				postMessage({ op: 'line', text });
				text = '';
			}
		}
		postMessage({ op: 'end' });
	} else if (m.op === 'bytes') postMessage({ op: 'bytes', buffer: m.buffer, length: m.buffer.byteLength }, [m.buffer]);
};
