import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(process.cwd());
const envPath = path.join(rootDir, '.env');

if (!fs.existsSync(envPath)) {
  console.log('[live-ocr] Skipping: no .env file found.');
  process.exit(0);
}

const envRaw = fs.readFileSync(envPath, 'utf8');
const keyMatch = envRaw.match(/^EXPO_PUBLIC_GEMINI_API_KEY=(.+)$/m);
const apiKey = keyMatch ? keyMatch[1].trim() : '';
if (!apiKey) {
  console.log('[live-ocr] Skipping: EXPO_PUBLIC_GEMINI_API_KEY is empty.');
  process.exit(0);
}

// Compile TS services cleanly for Node execution
const tscBin = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
execFileSync(process.execPath, [tscBin, '-p', 'tsconfig.test.json'], {
  cwd: rootDir,
  stdio: 'inherit',
});

// Register AsyncStorage mock BEFORE loading visionScanner
const { mockAsyncStorage } = require(path.join(rootDir, '.test-dist', 'tests', 'mockAsyncStorage.js'));
const {
  setApiKey,
  scanMangaImage,
} = require(path.join(rootDir, '.test-dist', 'src', 'services', 'visionScanner.js'));

const EXPECTED_BLURBS = [
  '貴様、禁忌の書を開いたな！',
  '俺には覚悟があるぞ。',
  '馬鹿な真似はやめろ！',
  '一寸先は闇だって言うだろ。',
  '運命を変えるため、戦うだけだ。',
  '嘘だろ…本当に消えたのか。',
];

const KANJI_GLOBAL = /[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF]/g;
const ROMAJI_WORD = /\b(kisama|ore|baka|unmei|uso|kinki|kakugo|yami|issun)\b/i;

function findChromePath() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Chrome executable not found for canvas rendering');
}

async function renderDenseMangaJpegBase64() {
  const port = 9480 + Math.floor(Math.random() * 100);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-ocr-cdp-'));
  const chrome = spawn(
    findChromePath(),
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${dir}`,
      '--disable-gpu',
      '--no-first-run',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  try {
    let targets = null;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (r.ok) {
          targets = await r.json();
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    const pageTarget = targets?.find((t) => t.type === 'page');
    if (!pageTarget) throw new Error('Chrome page target unavailable');

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    const evalJs = (expr) =>
      new Promise((resolve) => {
        const id = Math.floor(Math.random() * 1e6);
        const onMsg = (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.id === id) {
            ws.removeEventListener('message', onMsg);
            resolve(msg.result?.result?.value);
          }
        };
        ws.addEventListener('message', onMsg);
        ws.send(
          JSON.stringify({
            id,
            method: 'Runtime.evaluate',
            params: { expression: `(() => {${expr}})()`, returnByValue: true },
          })
        );
      });

    const b64 = await evalJs(`
      const c = document.createElement('canvas'); c.width = 1600; c.height = 2240;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#F3F2EE'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = '#D5D4CE';
      for (let y = 0; y < c.height; y += 14) for (let x = 0; x < c.width; x += 14) ctx.fillRect(x, y, 3, 3);
      ctx.strokeStyle = '#111'; ctx.lineWidth = 8;
      ctx.fillStyle = '#EAE8E2'; ctx.fillRect(820, 60, 720, 960); ctx.strokeRect(820, 60, 720, 960);
      ctx.fillStyle = '#E6E4DD'; ctx.fillRect(60, 60, 720, 960); ctx.strokeRect(60, 60, 720, 960);
      ctx.fillStyle = '#ECEAE4'; ctx.fillRect(820, 1080, 720, 1080); ctx.strokeRect(820, 1080, 720, 1080);
      ctx.fillStyle = '#E8E6DF'; ctx.fillRect(60, 1080, 720, 1080); ctx.strokeRect(60, 1080, 720, 1080);

      function drawVert(cols, cx, cy, rx, ry, fontSize) {
        ctx.fillStyle = '#FFF'; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#111'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        const colGap = fontSize * 1.45;
        const startX = cx + ((cols.length - 1) * colGap) / 2;
        cols.forEach((col, ci) => {
          const x = startX - ci * colGap;
          const totalH = col.text.length * (fontSize + 4);
          const startY = cy - totalH / 2;
          ctx.font = 'bold ' + fontSize + 'px "Yu Mincho", "MS Mincho", serif';
          for (let i = 0; i < col.text.length; i++) {
            const y = startY + i * (fontSize + 4);
            ctx.fillText(col.text[i], x, y);
            if (col.ruby && col.ruby[i]) {
              ctx.font = 'bold ' + Math.round(fontSize * 0.34) + 'px "Yu Gothic", sans-serif';
              const rub = col.ruby[i];
              for (let r = 0; r < rub.length; r++) ctx.fillText(rub[r], x + fontSize * 0.62, y + r * (fontSize * 0.38));
              ctx.font = 'bold ' + fontSize + 'px "Yu Mincho", "MS Mincho", serif';
            }
          }
        });
      }
      drawVert([{ text: '貴様、', ruby: { 0: 'き', 1: 'さま' } }, { text: '禁忌の書を', ruby: { 0: 'きん', 1: 'き', 3: 'しょ' } }, { text: '開いたな！', ruby: { 0: 'ひら' } }], 1340, 380, 150, 260, 36);
      drawVert([{ text: '俺には', ruby: { 0: 'おれ' } }, { text: '覚悟が', ruby: { 0: 'かく', 1: 'ご' } }, { text: 'あるぞ。' }], 1010, 680, 130, 220, 36);
      drawVert([{ text: '馬鹿な真似は', ruby: { 0: 'ば', 1: 'か', 3: 'ま', 4: 'ね' } }, { text: 'やめろ！' }], 560, 390, 135, 250, 36);
      drawVert([{ text: '一寸先は闇だ', ruby: { 0: 'いっ', 1: 'すん', 2: 'さき', 4: 'やみ' } }, { text: 'って言うだろ。', ruby: { 2: 'い' } }], 250, 720, 145, 240, 32);
      drawVert([{ text: '運命を', ruby: { 0: 'うん', 1: 'めい' } }, { text: '変えるため、' }, { text: '戦うだけだ。', ruby: { 0: 'たたか' } }], 1180, 1600, 175, 270, 34);
      drawVert([{ text: '嘘だろ…', ruby: { 0: 'うそ' } }, { text: '本当に', ruby: { 0: 'ほん', 1: 'とう' } }, { text: '消えたのか。', ruby: { 0: 'き' } }], 420, 1620, 160, 250, 34);
      return c.toDataURL('image/jpeg', 0.90).split(',')[1];
    `);

    ws.close();
    return b64;
  } finally {
    try {
      chrome.kill('SIGKILL');
    } catch {}
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

async function main() {
  mockAsyncStorage._reset();
  await setApiKey(apiKey);

  const b64 = await renderDenseMangaJpegBase64();
  const t0 = Date.now();
  const res = await scanMangaImage(b64, 'image/jpeg', 'accurate');
  const elapsedMs = Date.now() - t0;

  console.log(
    `[live-ocr] Completed in ${elapsedMs}ms: blurbs=${res.blurbs.length}, uniqueKanji=${res.individual.unique.length}, compounds=${res.compounds.length}`
  );

  assert.equal(res.blurbs.length, 6, `Expected 6 blurbs in R->L order, got ${res.blurbs.length}: ${JSON.stringify(res.blurbs.map((b) => b.japanese))}`);

  const gotJapanese = res.blurbs.map((b) => b.japanese);
  let exactMatches = 0;
  for (let i = 0; i < EXPECTED_BLURBS.length; i++) {
    if (gotJapanese[i] === EXPECTED_BLURBS[i]) exactMatches += 1;
  }
  console.log(`[live-ocr] Exact bubble string & order match: ${exactMatches}/6`);
  assert.ok(
    exactMatches >= 5,
    `Expected >= 5/6 exact blurbs, got ${exactMatches}/6: ${JSON.stringify(gotJapanese)}`
  );

  const expectedKanji = new Set(EXPECTED_BLURBS.join('').match(KANJI_GLOBAL) || []);
  const ocrKanji = new Set(res.individual.unique);
  const missingOcr = [...expectedKanji].filter((k) => !ocrKanji.has(k));
  assert.deepEqual(missingOcr, [], `OCR missed expected Kanji: ${missingOcr.join(', ')}`);

  const blurbKanji = new Set(gotJapanese.join('').match(KANJI_GLOBAL) || []);
  const compKanji = new Set((res.compounds.map((c) => c.compound).join('').match(KANJI_GLOBAL) || []));
  const missingCompounds = [...blurbKanji].filter((k) => !compKanji.has(k));
  assert.deepEqual(
    missingCompounds,
    [],
    `Compounds missed Kanji present in blurbs: ${missingCompounds.join(', ')}`
  );

  const kanjiLeakedReadings = res.blurbs.filter((b) => /[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF]/.test(b.reading || ''));
  assert.equal(kanjiLeakedReadings.length, 0, `Kanji leaked into readings: ${JSON.stringify(kanjiLeakedReadings)}`);

  for (const blurb of res.blurbs) {
    assert.ok(
      Array.isArray(blurb.ruby) && blurb.ruby.length > 0,
      `Missing aligned ruby segments on blurb: ${blurb.japanese}`
    );
    assert.equal(
      blurb.ruby.map((s) => s.text).join(''),
      blurb.japanese,
      `Ruby base text mismatch on blurb: ${blurb.japanese}`
    );
    for (const seg of blurb.ruby) {
      if (/[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF]/.test(seg.text)) {
        assert.ok(seg.reading && seg.reading.length > 0, `Kanji segment missing reading: ${seg.text}`);
        assert.equal(
          /[\u4E00-\u9FAF\u3400-\u4DBF\uF900-\uFAFF]|[A-Za-z]/.test(seg.reading),
          false,
          `Invalid characters in ruby reading ${seg.reading} for ${seg.text}`
        );
      }
    }
  }

  const romajiNotes = res.blurbs.filter((b) => ROMAJI_WORD.test(b.notes || ''));
  assert.equal(romajiNotes.length, 0, `Romaji leaked into notes: ${JSON.stringify(romajiNotes)}`);

  const nonEmptyNotes = res.blurbs.filter((b) => (b.notes || '').trim().length > 0);
  assert.ok(nonEmptyNotes.length >= 4, `Expected >= 4 insightful nuance notes, got ${nonEmptyNotes.length}`);

  console.log('[live-ocr] ALL ACCURATE MANGA OCR QUALITY GATES PASSED!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
