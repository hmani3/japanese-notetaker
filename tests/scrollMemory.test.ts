import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearSavedScrollOffset,
  getSavedScrollOffset,
  getSavedViewMode,
  setSavedScrollOffset,
  setSavedViewMode,
} from '../src/utils/scrollMemory';

describe('scrollMemory', () => {
  it('clamps invalid or negative offsets to 0 and saves valid positive offsets', () => {
    clearSavedScrollOffset('test-scroll');
    setSavedScrollOffset('test-scroll:a', 245.5);
    assert.equal(getSavedScrollOffset('test-scroll:a'), 245.5);

    setSavedScrollOffset('test-scroll:a', -15);
    assert.equal(getSavedScrollOffset('test-scroll:a'), 0);

    setSavedScrollOffset('test-scroll:b', Number.NaN);
    assert.equal(getSavedScrollOffset('test-scroll:b'), 0);
  });

  it('stores viewModes and clears both offsets and viewModes by prefix', () => {
    clearSavedScrollOffset('modal-x');
    assert.equal(getSavedViewMode('modal-x:viewmode', 'individual'), 'individual');
    setSavedViewMode('modal-x:viewmode', 'compounds');
    setSavedScrollOffset('modal-x:compounds', 180);

    assert.equal(getSavedViewMode('modal-x:viewmode', 'individual'), 'compounds');
    assert.equal(getSavedScrollOffset('modal-x:compounds'), 180);

    clearSavedScrollOffset('modal-x');
    assert.equal(getSavedViewMode('modal-x:viewmode', 'individual'), 'individual');
    assert.equal(getSavedScrollOffset('modal-x:compounds'), 0);
  });

  it('evicts oldest scroll entries once cache exceeds 120 entries', () => {
    for (let i = 0; i < 125; i++) {
      setSavedScrollOffset(`lru-test:${i}`, i + 10);
    }
    assert.equal(getSavedScrollOffset('lru-test:0'), 0);
    assert.equal(getSavedScrollOffset('lru-test:124'), 134);
  });
});
