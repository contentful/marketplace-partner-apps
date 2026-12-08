import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, MAX_NOTE_LENGTH } from './command';

test('bare command parses with an empty note', () => {
  assert.deepEqual(parseCommand('/ready-for-review'), { note: '' });
});

test('note is the rest of the command line', () => {
  assert.deepEqual(parseCommand('/ready-for-review adds Foo app'), { note: 'adds Foo app' });
});

test('command is found on a later line and only that line supplies the note', () => {
  assert.deepEqual(parseCommand('hello\n/ready-for-review x\nmore'), { note: 'x' });
});

test('handles CRLF line endings', () => {
  assert.deepEqual(parseCommand('hi\r\n/ready-for-review x\r\nmore'), { note: 'x' });
});

test('command inside a quoted line does not trigger', () => {
  assert.equal(parseCommand('> /ready-for-review\nthanks'), null);
});

test('quote-reply followed by a real command line triggers', () => {
  assert.deepEqual(parseCommand('> comment `/ready-for-review`\n\n/ready-for-review ok'), { note: 'ok' });
});

test('longer word starting with the command does not trigger', () => {
  assert.equal(parseCommand('/ready-for-reviewer'), null);
});

test('command not at the start of a line does not trigger', () => {
  assert.equal(parseCommand('please /ready-for-review'), null);
});

test('note is capped at MAX_NOTE_LENGTH', () => {
  const result = parseCommand(`/ready-for-review ${'a'.repeat(300)}`);
  assert.equal(result?.note.length, MAX_NOTE_LENGTH);
  assert.equal(MAX_NOTE_LENGTH, 200);
});
