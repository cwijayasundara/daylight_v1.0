import test from 'node:test';
import assert from 'node:assert/strict';
import { editablePaths, isEditable, concurrentWith, scopeViolations } from '../src/contract.ts';

const T = (id: string, o: object = {}) => ({ id, title: id, acs: ['AC-1'], paths: ['src/' + id + '/'], deps: [] as string[], ...o });

test('bug 1: a manifest is editable when the task has no concurrent task', () => {
  const t1 = T('t1'), t2 = T('t2', { deps: ['t1'] });
  assert.deepEqual(concurrentWith(t2, [t1, t2]), []);
  for (const m of ['pyproject.toml', 'uv.lock', 'package.json', 'package-lock.json', 'Cargo.lock', 'go.sum', 'requirements-dev.txt']) assert.equal(isEditable(m, editablePaths(t2, [t1, t2])), true, m);
  assert.equal(isEditable('sub/pyproject.toml', editablePaths(t2, [t1, t2])), false, 'only root manifests');
});

test('bug 1: a manifest is not editable for a concurrent task unless it is marked manifests:true', () => {
  const t1 = T('t1'), t2 = T('t2'), t3 = T('t3', { manifests: true });
  assert.deepEqual(concurrentWith(t1, [t1, t2]).map((t) => t.id), ['t2']);
  assert.equal(isEditable('uv.lock', editablePaths(t1, [t1, t2])), false);
  assert.equal(isEditable('uv.lock', editablePaths(t3, [t1, t3])), true);
  assert.match(scopeViolations(['uv.lock'], t1, [], editablePaths(t1, [t1, t2]))[0], /manifests: true/);
});
