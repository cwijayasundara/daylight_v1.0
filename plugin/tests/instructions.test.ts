import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN } from './helpers.ts';
import { tddInstruction } from '../src/context.ts';
import type { Task } from '../src/plan.ts';

test('generator instructions ask for no red proof and name no unreachable file', () => {
  const read = (f: string) => readFileSync(join(PLUGIN, f), 'utf8');
  const task = { id: 't1', acs: ['AC-1'], paths: ['src/'] } as unknown as Task;
  const assembled = read('agents/generator.md') + tddInstruction(task, 'cli', 'npm test', 'tdd');
  for (const text of [assembled, read('rules/guides.md'), read('skills/tdd-guides/SKILL.md')]) assert.doesNotMatch(text, /daylight red|prove (it )?red/i);
  assert.doesNotMatch(assembled, /guides\.md/);
  for (const w of ['TDD', 'SOLID', 'SRP']) assert.match(read('agents/generator.md'), new RegExp(w));
});

test('generator TDD guide is conditional and tags with the id the task prompt names', () => {
  const gen = readFileSync(join(PLUGIN, 'agents/generator.md'), 'utf8');
  assert.doesNotMatch(gen, /for every task/i);
  assert.doesNotMatch(gen, /tagged with its AC id/);
  assert.match(gen, /TDD \(only when the task prompt asks for test-first\)/);
  assert.match(gen, /\[FIX-xxxxxxxx\]/);
  assert.match(gen, /id the task prompt names/);
  assert.match(gen, /no red step/i);
  assert.doesNotMatch(gen, /strict TDD/, 'the description and first line do not promise TDD for every task');
});
