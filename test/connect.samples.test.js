import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { hideSecrets, HIDDEN, isOdd, looksSecret, PROTOCOL } from '../dist/protocol.js';

// The same file is in the repository of FlowCore. Change both together.
const samples = JSON.parse(readFileSync(new URL('./connect.samples.json', import.meta.url), 'utf8'));

test('speaks the protocol of the samples', () => assert.equal(samples.register.protocol, PROTOCOL));

test('finds everything that looks like a secret, and hides only that part', () => {
  for (const [index, parts] of samples.secrets.hidden.entries()) {
    const secret = parts.join('');
    assert.ok(looksSecret(secret), `number ${index}`);
    assert.equal(hideSecrets(`/hooks/${secret}/in`), `/hooks/${HIDDEN}/in`, `number ${index}`);
  }
});

test('keeps ordinary names', () => {
  for (const parts of samples.secrets.kept) {
    const path = `/api/${parts.join('')}`;
    assert.equal(hideSecrets(path), path);
  }
  assert.equal(looksSecret(HIDDEN), false);
});

test('knows the text that FlowCore refuses', () => {
  for (const text of [...samples.text.odd, 'half a \ud83d character']) {
    assert.ok(isOdd(text), JSON.stringify(text));
  }
  for (const text of [...samples.text.plain, HIDDEN]) assert.equal(isOdd(text), false, text);
});
