import './mockAsyncStorage';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mockAsyncStorage } from './mockAsyncStorage';
import {
  clearAllData,
  deleteHistoryRecord,
  loadCatalog,
  loadCompoundsCatalog,
  loadHistory,
  loadScanMode,
  loadStats,
  recordScanData,
  saveScanMode,
} from '../src/services/storage';
import { ExtractedScanData } from '../src/types';

describe('storage service', () => {
  beforeEach(() => {
    mockAsyncStorage._reset();
  });

  it('defaults scanMode to accurate and respects explicit fast selection', async () => {
    assert.equal(await loadScanMode(), 'accurate');
    await saveScanMode('fast');
    assert.equal(await loadScanMode(), 'fast');
    await saveScanMode('accurate');
    assert.equal(await loadScanMode(), 'accurate');
  });

  it('normalizes partial legacy stats objects cleanly', async () => {
    await mockAsyncStorage.setItem('@manga_kanji_stats_v1', JSON.stringify({ totalScans: 3 }));
    const stats = await loadStats();
    assert.deepEqual(stats, {
      totalScans: 3,
      totalKanjiSeen: 0,
      uniqueKanjiCount: 0,
      uniqueCompoundsCount: 0,
    });
  });

  it('records scan data incrementally and handles localStorage quota fallback on images', async () => {
    const scan1: ExtractedScanData = {
      individual: {
        all: ['図', '書', '館'],
        unique: ['図', '書', '館'],
        counts: { 図: 1, 書: 1, 館: 1 },
      },
      compounds: [
        { compound: '図書館', reading: 'としょかん', meaning: 'library', countOnPage: 1, orderIndex: 0 },
      ],
      blurbs: [
        { orderIndex: 0, japanese: '図書館へ行く', reading: 'としょかんへいく', translation: 'Go to the library', notes: '' },
      ],
      imageUri: 'data:image/jpeg;base64,FIRST_IMAGE',
      imageAspectRatio: 0.7,
    };

    const res1 = await recordScanData(scan1);
    assert.equal(res1.newKanjiCount, 3);
    assert.equal(res1.newCompoundCount, 1);
    assert.equal(res1.stats.totalScans, 1);
    assert.ok(res1.history[0].kanjiDetails?.['図']);

    // Simulate quota exceeded whenever history payload still carries more than one image
    mockAsyncStorage._setFailOnSetItem((key, value) => {
      return key === '@manga_kanji_history_v1' && value.includes('FIRST_IMAGE');
    });

    const scan2: ExtractedScanData = {
      individual: {
        all: ['書', '約'],
        unique: ['書', '約'],
        counts: { 書: 1, 約: 1 },
      },
      compounds: [
        { compound: '図書館', reading: 'としょかん', meaning: 'library', countOnPage: 1, orderIndex: 0 },
      ],
      blurbs: [],
      imageUri: 'data:image/jpeg;base64,SECOND_IMAGE',
      imageAspectRatio: 0.75,
    };

    const res2 = await recordScanData(scan2);
    assert.equal(res2.newKanjiCount, 1);
    assert.equal(res2.updatedKanjiCount, 1);
    assert.equal(res2.catalog['書'].frequency, 2);
    assert.equal(res2.compoundsCatalog['図書館'].frequency, 2);

    const history = await loadHistory();
    assert.equal(history.length, 2);
    assert.equal(history[0].imageUri, 'data:image/jpeg;base64,SECOND_IMAGE');
    assert.equal(history[1].imageUri, undefined);

    await deleteHistoryRecord(history[0].id);
    assert.equal((await loadHistory()).length, 1);

    await clearAllData();
    assert.deepEqual(await loadCatalog(), {});
    assert.deepEqual(await loadCompoundsCatalog(), {});
    assert.deepEqual(await loadHistory(), []);
  });
});
