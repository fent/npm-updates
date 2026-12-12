import assert from 'node:assert';
import NPMUpdates, { NPMUpdates as NamedNPMUpdates } from '..';

describe('Exports', () => {
  it('Exposes class as default and named export', () => {
    assert.strictEqual(NPMUpdates, NamedNPMUpdates);
    assert.strictEqual(NPMUpdates.NPMUpdates, NPMUpdates);
    assert.strictEqual(NPMUpdates.default, NPMUpdates);
  });
});
