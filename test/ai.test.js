const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const realLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === '@google/genai') return { GoogleGenAI: class {} };
    return realLoad.call(this, request, ...rest);
};
const { splitForDiscord } = require('../utils/ai');
Module._load = realLoad;

test('long replies are split under the Discord limit', () => {
    const text = ('一行字\n'.repeat(900)).trim();
    const chunks = splitForDiscord(text);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((c) => c.length <= 2000));
    assert.equal(chunks.join('\n'), text);
    assert.deepEqual(splitForDiscord('短短的'), ['短短的']);
    assert.ok(splitForDiscord('x'.repeat(4500)).every((c) => c.length <= 2000));
});
