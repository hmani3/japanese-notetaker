import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';

const REPO_DIR = path.resolve(process.cwd());
const DIST_DIR = path.join(REPO_DIR, 'dist');
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function readEnvKey() {
  const envPath = path.join(REPO_DIR, '.env');
  const raw = fs.readFileSync(envPath, 'utf8');
  const match = raw.match(/^EXPO_PUBLIC_GEMINI_API_KEY=(.+)$/m);
  if (!match) throw new Error('EXPO_PUBLIC_GEMINI_API_KEY not found in .env');
  return match[1].trim();
}

function parseJpegDimensions(buf) {
  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xff) break;
    const marker = buf[offset + 1];
    const len = buf.readUInt16BE(offset + 2);
    if (marker === 0xc0 || marker === 0xc2) {
      const height = buf.readUInt16BE(offset + 5);
      const width = buf.readUInt16BE(offset + 7);
      return { width, height };
    }
    offset += 2 + len;
  }
  return null;
}

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = (req.url || '/').split('?')[0];
      let relPath = reqUrl;
      if (relPath.startsWith('/japanese-notetaker/')) {
        relPath = relPath.slice('/japanese-notetaker/'.length);
      } else if (relPath === '/japanese-notetaker' || relPath === '/') {
        relPath = 'index.html';
      } else if (relPath.startsWith('/')) {
        relPath = relPath.slice(1);
      }
      if (!relPath) relPath = 'index.html';
      const filePath = path.join(DIST_DIR, relPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        const fallback = path.join(DIST_DIR, 'index.html');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        fs.createReadStream(fallback).pipe(res);
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port });
    });
  });
}

async function waitForJson(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        }
      } else if (msg.method) {
        const list = this.listeners.get(msg.method) || [];
        for (const fn of list) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async () => { ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page eval failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function waitUntil(fn, label, timeoutMs = 45000, intervalMs = 200) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    throw new Error('dist/ not found. Run npm run build:web first.');
  }

  const apiKey = readEnvKey();
  const { server, port } = await startStaticServer();
  const baseUrl = `http://127.0.0.1:${port}/japanese-notetaker/`;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-kanji-e2e-'));
  const testImagePath = path.join(userDataDir, 'transparent_manga_2400x3200.png');
  const cdpPort = 9320 + Math.floor(Math.random() * 400);

  const chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--window-size=430,932',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  let client;
  try {
    const targets = await waitForJson(`http://127.0.0.1:${cdpPort}/json/list`);
    const pageTarget = targets.find((t) => t.type === 'page');
    if (!pageTarget) throw new Error('No Chrome page target found');
    client = new CDPClient(pageTarget.webSocketDebuggerUrl);

    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('DOM.enable');
    await client.send('Network.enable');
    try {
      await client.send('Browser.grantPermissions', {
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
      });
    } catch {}
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 430,
      height: 932,
      deviceScaleFactor: 2,
      mobile: true,
    });

    await client.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__alerts = [];
        window.alert = (m) => { window.__alerts.push(String(m)); };
        window.confirm = (m) => { window.__alerts.push('CONFIRM:' + String(m)); return true; };
      `,
    });

    const consoleErrors = [];
    const pageErrors = [];
    const geminiRequestTasks = [];

    client.on('Runtime.exceptionThrown', (p) => {
      pageErrors.push(p.exceptionDetails?.text || 'exceptionThrown');
    });
    client.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        consoleErrors.push(p.args.map((a) => a.value || a.description || '').join(' '));
      }
    });
    client.on('Network.requestWillBeSent', (p) => {
      const url = p.request?.url || '';
      if (url.includes('generativelanguage.googleapis.com') && p.request?.method === 'POST') {
        const task = (async () => {
          const modelMatch = url.match(/models\/([^:]+):/);
          let postData = p.request.postData || '';
          if (p.request.hasPostData && (!postData || postData.length < 1000 || !postData.endsWith('}'))) {
            try {
              const full = await client.send('Network.getRequestPostData', { requestId: p.requestId });
              if (full?.postData) postData = full.postData;
            } catch {}
          }
          let imageDims = null;
          let mediaResolution = null;
          let thinkingLevel = null;
          let base64Len = 0;
          try {
            const body = JSON.parse(postData);
            thinkingLevel = body?.generationConfig?.thinkingConfig?.thinkingLevel || null;
            const parts = body?.contents?.[0]?.parts || [];
            for (const part of parts) {
              if (part.inlineData?.data) {
                base64Len = part.inlineData.data.length;
                mediaResolution = part.mediaResolution?.level || null;
                const buf = Buffer.from(part.inlineData.data, 'base64');
                imageDims = parseJpegDimensions(buf);
              }
            }
          } catch {}
          return {
            model: modelMatch ? modelMatch[1] : 'unknown',
            thinkingLevel,
            mediaResolution,
            imageDims,
            base64Len,
          };
        })();
        geminiRequestTasks.push(task);
      }
    });

    // Generate 2400x3200 transparent-background PNG manga image
    const pngBase64 = await client.eval(`
      const c = document.createElement('canvas');
      c.width = 2400;
      c.height = 3200;
      const ctx = c.getContext('2d');
      // Leave perimeter transparent to verify white-fill canvas normalization in ScanTab

      ctx.strokeStyle = '#111111';
      ctx.lineWidth = 10;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.ellipse(1720, 740, 320, 460, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(720, 780, 320, 460, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(1200, 2260, 360, 480, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

      function drawVertical(chars, x, y, size) {
        ctx.fillStyle = '#111111';
        ctx.font = 'bold ' + size + 'px "Yu Gothic", "Meiryo", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        for (let i = 0; i < chars.length; i++) {
          ctx.fillText(chars[i], x, y + i * (size + 16));
        }
      }
      drawVertical('図書館で', 1780, 420, 76);
      drawVertical('約束した', 1650, 460, 76);
      drawVertical('秘密の本', 780, 460, 76);
      drawVertical('見つけた', 650, 490, 76);
      drawVertical('明日また', 1270, 1940, 76);
      drawVertical('決意する', 1120, 1940, 76);

      return c.toDataURL('image/png').split(',')[1];
    `);
    fs.writeFileSync(testImagePath, Buffer.from(pngBase64, 'base64'));

    await client.send('Page.navigate', { url: baseUrl });
    await waitUntil(
      () => client.eval(`return /scan manga page/i.test(document.body?.innerText || '');`),
      'Scan tab loaded',
      20000
    );

    // 1. Default mode is Accurate, ScanTab hides AI model names, no-zoom guards active
    const initChecks = await client.eval(`
      const text = document.body.innerText;
      const meta = document.querySelector('meta[name="viewport"]')?.content || '';
      const inputs = Array.from(document.querySelectorAll('input, textarea'));
      const minFontSize = inputs.reduce((m, el) => Math.min(m, parseFloat(getComputedStyle(el).fontSize)), 999);
      return {
        hasAccurateDefault: /ultra-high detail/i.test(text),
        hasGeminiModelName: /gemini-(3|4)/i.test(text),
        meta,
        minFontSize,
      };
    `);
    assert(initChecks.hasAccurateDefault, 'Expected Accurate mode to be default');
    assert(!initChecks.hasGeminiModelName, 'Scan tab should not expose Gemini model names');
    assert(initChecks.meta.includes('user-scalable=no') && initChecks.meta.includes('maximum-scale=1'), 'Viewport zoom lock missing');
    assert(initChecks.minFontSize >= 16, `TextInput fontSize < 16: ${initChecks.minFontSize}`);
    console.log('[E2E] Default Accurate mode & UI guards verified');

    // Save API key via Key modal (notice ApiKeyModal notes AI Pro / Hydrogen fallback)
    await client.eval(`
      const keyBtn = Array.from(document.querySelectorAll('*')).find(e => e.childElementCount === 0 && e.textContent?.trim() === 'Key');
      keyBtn.click();
    `);
    await waitUntil(() => client.eval(`return /save key/i.test(document.body?.innerText || '');`), 'API Key modal open');
    const modalMentionsPro = await client.eval(`return /google one ai pro/i.test(document.body?.innerText || '');`);
    assert(modalMentionsPro, 'Key modal should mention Google One AI Pro credits');
    await client.eval(`
      const key = ${JSON.stringify(apiKey)};
      const input = Array.from(document.querySelectorAll('input')).find(i => i.placeholder?.includes('Paste Gemini API key'));
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, key);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    await new Promise((r) => setTimeout(r, 80));
    await client.eval(`
      const saveBtn = Array.from(document.querySelectorAll('*')).find(e => e.childElementCount === 0 && e.textContent?.trim() === 'Save Key');
      saveBtn.click();
    `);
    await waitUntil(() => client.eval(`return !/save key/i.test(document.body?.innerText || '');`), 'API Key saved');

    // 2. Toggle to Fast -> Reload -> verify persisted -> Toggle back to Accurate
    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Fast').pop();
      btn.click();
    `);
    await waitUntil(() => client.eval(`return localStorage.getItem('@manga_kanji_scan_mode_v1') === 'fast';`), 'Fast mode persisted');
    await client.send('Page.reload', { ignoreCache: true });
    await waitUntil(() => client.eval(`return /quick results/i.test(document.body?.innerText || '');`), 'Fast mode restored after reload');

    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Accurate').pop();
      btn.click();
    `);
    await waitUntil(() => client.eval(`return /ultra-high detail/i.test(document.body?.innerText || '');`), 'Switched back to Accurate');
    console.log('[E2E] Accurate/Fast reload persistence verified');

    // 3. Upload 2400x3200 transparent PNG -> check white fill, rotate Right/Left, submit Accurate scan (2048px + ULTRA_HIGH)
    await client.send('Page.setInterceptFileChooserDialog', { enabled: true });
    let chooserResolved = false;
    client.on('Page.fileChooserOpened', async (params) => {
      if (chooserResolved) return;
      chooserResolved = true;
      await client.send('DOM.setFileInputFiles', {
        files: [testImagePath],
        backendNodeId: params.backendNodeId,
      });
    });

    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Select Photo').pop();
      btn.click();
    `);
    await waitUntil(() => client.eval(`return /check orientation/i.test(document.body?.innerText || '');`), 'Check Orientation modal open');

    // Verify top-left corner pixel of encoded JPEG is white (not black transparent bleed)
    const cornerRgb = await client.eval(`
      const img = document.querySelector('img[src^="data:image/jpeg"]');
      const c = document.createElement('canvas'); c.width = 16; c.height = 16;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 16, 16);
      const d = ctx.getImageData(1, 1, 1, 1).data;
      return [d[0], d[1], d[2]];
    `);
    assert(cornerRgb[0] > 235 && cornerRgb[1] > 235 && cornerRgb[2] > 235, `Expected white canvas background, got RGB ${cornerRgb}`);

    // Rotate 90° Right -> Left
    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.includes('Rotate 90° Right')).pop();
      btn.click();
    `);
    await waitUntil(async () => {
      const a = await client.eval(`const img = document.querySelector('img[src^="data:image/jpeg"]'); return img ? img.naturalWidth / img.naturalHeight : 0;`);
      return a > 1.2;
    }, 'Rotated landscape aspect');
    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.includes('Rotate 90° Left')).pop();
      btn.click();
    `);
    await waitUntil(async () => {
      const a = await client.eval(`const img = document.querySelector('img[src^="data:image/jpeg"]'); return img ? img.naturalWidth / img.naturalHeight : 0;`);
      return a > 0 && a < 0.85;
    }, 'Restored portrait aspect');
    console.log('[E2E] Transparent PNG white-fill & Rotate 90° Right/Left verified');

    const accReqStart = geminiRequestTasks.length;
    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Scan Page').pop();
      btn.click();
    `);
    await waitUntil(() => client.eval(`return /save to catalog & history/i.test(document.body?.innerText || '');`), 'Accurate scan summary opened', 75000);

    const accSent = await Promise.all(geminiRequestTasks.slice(accReqStart));
    assert(accSent.length >= 1, 'No Gemini request captured for Accurate scan');
    assert(accSent[0].model === 'gemini-4-neon', `Expected gemini-4-neon attempted first, got ${accSent[0].model}`);
    assert(accSent[0].mediaResolution === 'MEDIA_RESOLUTION_ULTRA_HIGH', `Expected ULTRA_HIGH, got ${accSent[0].mediaResolution}`);
    assert(Math.max(accSent[0].imageDims.width, accSent[0].imageDims.height) === 2048, `Expected 2048px Accurate upload, got ${JSON.stringify(accSent[0].imageDims)}`);
    console.log('[E2E] Accurate upload verified (2048px + ULTRA_HIGH + gemini-4-neon -> fallback):', JSON.stringify(accSent.map((r) => ({ model: r.model, dims: r.imageDims, res: r.mediaResolution }))));

    // Check stored thumbnail size <= 1024 on Page view
    await client.eval(`
      const pageTab = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Page').pop();
      pageTab.click();
    `);
    await waitUntil(() => client.eval(`return /tap any bubble/i.test(document.body?.innerText || '');`), 'Page tab active');
    const thumbDims = await client.eval(`
      const img = document.querySelector('img[src^="data:image/jpeg"]');
      return img ? { w: img.naturalWidth, h: img.naturalHeight } : null;
    `);
    assert(thumbDims && Math.max(thumbDims.w, thumbDims.h) === 1024, `Expected 1024px preview thumbnail, got ${JSON.stringify(thumbDims)}`);

    // Check CopyChip & aligned RubyText geometry on Translation blurbs
    await client.eval(`
      const transTab = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && (e.textContent || '').trim().startsWith('Translation (')).pop();
      transTab.click();
    `);
    await waitUntil(() => client.eval(`return /bubble #1/i.test(document.body?.innerText || '');`), 'Translation tab active');
    const rubyMetrics = await client.eval(`
      const units = Array.from(document.querySelectorAll('[data-testid="ruby-unit"]')).filter(el => getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0);
      return units.slice(0, 6).map(unit => {
        const rd = unit.querySelector('[data-testid="ruby-reading"]');
        const bs = unit.querySelector('[data-testid="ruby-base"]');
        if (!rd || !bs) return null;
        const rRect = rd.getBoundingClientRect();
        const bRect = bs.getBoundingClientRect();
        const rCx = rRect.left + rRect.width / 2;
        const bCx = bRect.left + bRect.width / 2;
        return {
          readingText: rd.textContent,
          baseText: bs.textContent,
          readingAboveBase: rRect.bottom <= bRect.top + 4,
          centerDeltaX: Math.abs(rCx - bCx),
        };
      }).filter(Boolean);
    `);
    assert(rubyMetrics.length >= 2, `Expected rendered ruby units, got ${rubyMetrics.length}`);
    for (const m of rubyMetrics) {
      assert(m.readingAboveBase, `Ruby reading not directly above base: ${JSON.stringify(m)}`);
      assert(m.centerDeltaX <= 12, `Ruby reading misaligned horizontally (${m.centerDeltaX}px): ${JSON.stringify(m)}`);
    }
    console.log('[E2E] Aligned RubyText geometry verified:', JSON.stringify(rubyMetrics.slice(0, 3)));
    await client.eval(`
      const copyBtn = Array.from(document.querySelectorAll('*')).find(
        e => e.childElementCount === 0 && e.textContent?.trim() === 'Copy' && getComputedStyle(e).visibility === 'visible' && e.getBoundingClientRect().width > 0
      );
      if (!copyBtn) throw new Error('Visible blurb Copy chip not found');
      copyBtn.click();
    `);
    await waitUntil(() => client.eval(`return /copied/i.test(document.body?.innerText || '');`), 'Blurb CopyChip feedback');

    // Verify double-click Save guard (rapid double click creates only 1 history entry!)
    await client.eval(`
      const saveBtn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Save to Catalog & History').pop();
      saveBtn.click();
      saveBtn.click();
    `);
    await waitUntil(() => client.eval(`return !/save to catalog & history/i.test(document.body?.innerText || '');`), 'Saved once cleanly');
    const historyAfterDoubleSave = await client.eval(`return JSON.parse(localStorage.getItem('@manga_kanji_history_v1') || '[]').length;`);
    assert(historyAfterDoubleSave === 1, `Expected 1 history record after double-click save, got ${historyAfterDoubleSave}`);
    console.log('[E2E] 1024px thumbnail, Blurb CopyChip & Double-Save Guard verified');

    // 4. Switch to Scan -> Direct Text scan opens fresh on Kanji tab, Fast photo scan sends 1280px + HIGH
    await client.eval(`
      const scanTab = Array.from(document.querySelectorAll('#app-nav *')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Scan').pop();
      scanTab.click();
    `);
    await waitUntil(() => client.eval(`return /direct text input/i.test(document.body?.innerText || '');`), 'Back on Scan tab');

    await client.eval(`
      const ta = document.querySelector('textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '図書館で秘密の約束をした。');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    await new Promise((r) => setTimeout(r, 80));
    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Catalog from Text').pop();
      btn.click();
    `);
    await waitUntil(() => client.eval(`return /save to catalog & history/i.test(document.body?.innerText || '');`), 'Direct Text summary open', 45000);
    await waitUntil(() => client.eval(`return /order/i.test(document.body?.innerText || '') && !/bubble #1/i.test(document.body?.innerText || '');`), 'Fresh live scan opens at Kanji tab');
    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Save to Catalog & History').pop();
      btn.click();
    `);
    await waitUntil(() => client.eval(`return !/save to catalog & history/i.test(document.body?.innerText || '');`), 'Direct Text scan saved');

    // Switch back to Scan and test Fast image scan dimensions (1280px + HIGH)
    await client.eval(`
      const scanTab = Array.from(document.querySelectorAll('#app-nav *')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Scan').pop();
      scanTab.click();
    `);
    chooserResolved = false;
    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Select Photo').pop();
      btn.click();
    `);
    await waitUntil(() => client.eval(`return /check orientation/i.test(document.body?.innerText || '');`), 'Fast orientation modal open');
    await client.eval(`
      const fastBtn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Fast').pop();
      fastBtn.click();
    `);
    const fastReqStart = geminiRequestTasks.length;
    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Scan Page').pop();
      btn.click();
    `);
    await waitUntil(() => client.eval(`return /save to catalog & history/i.test(document.body?.innerText || '');`), 'Fast image summary open', 60000);
    const fastSent = await Promise.all(geminiRequestTasks.slice(fastReqStart));
    assert(fastSent.length >= 1, 'No Gemini request captured for Fast scan');
    assert(fastSent[0].mediaResolution === 'MEDIA_RESOLUTION_HIGH', `Expected HIGH in Fast mode, got ${fastSent[0].mediaResolution}`);
    assert(Math.max(fastSent[0].imageDims.width, fastSent[0].imageDims.height) === 1280, `Expected 1280px Fast upload, got ${JSON.stringify(fastSent[0].imageDims)}`);
    await client.eval(`
      const btn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Discard').pop();
      btn.click();
    `);
    await waitUntil(() => client.eval(`return !/save to catalog & history/i.test(document.body?.innerText || '');`), 'Fast scan discarded');
    console.log('[E2E] Fast upload (1280px + HIGH) verified');

    // 5. Catalog Tab: Kana-normalized search (しょ -> 書), Clear (✕), Draw canvas touchAction, Jisho scroll persistence
    await client.eval(`
      const tab = Array.from(document.querySelectorAll('#app-nav *')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Catalog').pop();
      tab.click();
    `);
    await waitUntil(() => client.eval(`return Array.from(document.querySelectorAll('*')).some(e => e.childElementCount === 0 && e.textContent?.trim() === 'Draw');`), 'Catalog tab active');

    await client.eval(`
      const inp = Array.from(document.querySelectorAll('input')).find(i => i.placeholder?.includes('Filter'));
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inp, 'しょ');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    await waitUntil(() => client.eval(`return document.body.innerText.includes('書') && Boolean(document.querySelector('[aria-label="Clear search"]'));`), 'Hiragana query matched katakana onyomi ショ on 書');
    await client.eval(`document.querySelector('[aria-label="Clear search"]').click();`);
    await waitUntil(() => client.eval(`
      const inp = Array.from(document.querySelectorAll('input')).find(i => i.placeholder?.includes('Filter'));
      return inp && inp.value === '';
    `), 'Clear search button emptied input');

    // Verify Draw modal canvas touchAction & non-stuck close
    await client.eval(`
      const drawBtn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Draw').pop();
      drawBtn.click();
    `);
    await waitUntil(() => client.eval(`return Boolean(document.getElementById('kanji-draw-canvas'));`), 'Draw canvas open');
    const touchAction = await client.eval(`return getComputedStyle(document.getElementById('kanji-draw-canvas')).touchAction;`);
    assert(touchAction === 'none', `Expected canvas touch-action none, got ${touchAction}`);
    await client.eval(`
      const doneBtn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Done').pop();
      doneBtn.click();
    `);
    await waitUntil(() => client.eval(`return !document.getElementById('kanji-draw-canvas');`), 'Draw modal closed');

    // All Jisho scroll preservation across tab switches
    await client.eval(`
      const allBtn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && (e.textContent || '').trim().startsWith('All Jisho (')).pop();
      allBtn.click();
    `);
    await waitUntil(() => client.eval(`return Boolean(document.querySelector('input[placeholder*="13,108"]'));`), 'All Jisho tab active');
    await new Promise((r) => setTimeout(r, 350));
    const scrolledY = await client.eval(`
      const scrollers = Array.from(document.querySelectorAll('*')).filter(el => el.scrollHeight > el.clientHeight + 200 && getComputedStyle(el).overflowY !== 'hidden');
      const target = scrollers.find(el => el.getBoundingClientRect().height > 200 && el.offsetParent !== null);
      if (!target) return 0;
      target.scrollTop = 320;
      target.dispatchEvent(new Event('scroll', { bubbles: true }));
      return target.scrollTop;
    `);
    assert(scrolledY > 100, `Failed to scroll All Jisho list: ${scrolledY}`);
    await new Promise((r) => setTimeout(r, 150));

    // 6. History Tab: viewMode persistence + return scroll check + Clear All History
    await client.eval(`
      const histTab = Array.from(document.querySelectorAll('#app-nav *')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'History').pop();
      histTab.click();
    `);
    await waitUntil(() => client.eval(`return /clear all history/i.test(document.body?.innerText || '');`), 'History tab active');

    await client.eval(`
      const els = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && /unique\\)/i.test(e.textContent?.trim() || ''));
      const statEl = els.find(e => e.offsetParent !== null || e.getBoundingClientRect().width > 0);
      (statEl.closest('[tabindex]') || statEl).click();
    `);
    await waitUntil(() => client.eval(`return /delete scan/i.test(document.body?.innerText || '');`), 'History detail opened');
    await client.eval(`
      const compBtn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && (e.textContent || '').trim().startsWith('Compounds (')).pop();
      compBtn.click();
    `);
    await new Promise((r) => setTimeout(r, 100));
    await client.eval(`
      const closeBtn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Close').pop();
      closeBtn.click();
    `);
    await waitUntil(() => client.eval(`return !/delete scan/i.test(document.body?.innerText || '');`), 'History detail closed');

    await client.eval(`
      const els = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && /unique\\)/i.test(e.textContent?.trim() || ''));
      const statEl = els.find(e => e.offsetParent !== null || e.getBoundingClientRect().width > 0);
      (statEl.closest('[tabindex]') || statEl).click();
    `);
    await waitUntil(() => client.eval(`return /delete scan/i.test(document.body?.innerText || '');`), 'History detail reopened');
    await new Promise((r) => setTimeout(r, 150));
    const stayedOnCompounds = await client.eval(`
      return Array.from(document.querySelectorAll('*')).some(e => e.childElementCount === 0 && (e.textContent || '').trim() === 'Length');
    `);
    assert(stayedOnCompounds, 'History detail did not restore Compounds tab');
    await client.eval(`
      const closeBtn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Close').pop();
      closeBtn.click();
    `);
    await waitUntil(() => client.eval(`return !/delete scan/i.test(document.body?.innerText || '');`), 'History detail closed again');

    await client.eval(`
      const catTab = Array.from(document.querySelectorAll('#app-nav *')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Catalog').pop();
      catTab.click();
    `);
    await new Promise((r) => setTimeout(r, 250));
    const restoredY = await client.eval(`
      const scrollers = Array.from(document.querySelectorAll('*')).filter(el => el.scrollHeight > el.clientHeight + 200 && getComputedStyle(el).overflowY !== 'hidden');
      const target = scrollers.find(el => el.getBoundingClientRect().height > 200 && el.offsetParent !== null);
      return target ? target.scrollTop : 0;
    `);
    assert(restoredY >= 200, `Catalog scroll position lost on return: ${restoredY}`);

    await client.eval(`
      const histTab = Array.from(document.querySelectorAll('#app-nav *')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'History').pop();
      histTab.click();
    `);
    await waitUntil(() => client.eval(`return /clear all history/i.test(document.body?.innerText || '');`), 'History tab active for legacy ruby & clear');

    // Verify legacy History record without blurb.ruby still renders aligned ruby units retroactively
    await client.eval(`
      const raw = JSON.parse(localStorage.getItem('@manga_kanji_history_v1') || '[]');
      for (const rec of raw) {
        if (Array.isArray(rec.blurbs)) {
          rec.blurbs = rec.blurbs.map(b => {
            const copy = { ...b };
            delete copy.ruby;
            return copy;
          });
        }
      }
      localStorage.setItem('@manga_kanji_history_v1', JSON.stringify(raw));
    `);
    await client.send('Page.reload', { ignoreCache: true });
    await waitUntil(() => client.eval(`return /scan manga page/i.test(document.body?.innerText || '');`), 'Reloaded after stripping ruby');
    await client.eval(`
      const histTab = Array.from(document.querySelectorAll('#app-nav *')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'History').pop();
      histTab.click();
    `);
    await waitUntil(() => client.eval(`return /clear all history/i.test(document.body?.innerText || '');`), 'History tab active after reload');
    await client.eval(`
      const els = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && /unique\\)/i.test(e.textContent?.trim() || ''));
      const statEl = els.find(e => e.offsetParent !== null || e.getBoundingClientRect().width > 0);
      (statEl.closest('[tabindex]') || statEl).click();
    `);
    await waitUntil(() => client.eval(`return /delete scan/i.test(document.body?.innerText || '');`), 'Legacy history modal opened');
    const legacyRubyCount = await client.eval(`
      return Array.from(document.querySelectorAll('[data-testid="ruby-unit"]')).length;
    `);
    assert(legacyRubyCount >= 2, `Expected legacy history blurbs to align ruby dynamically, got ${legacyRubyCount}`);
    console.log('[E2E] Legacy History blurb ruby fallback verified (units=' + legacyRubyCount + ')');
    await client.eval(`
      const closeBtn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Close').pop();
      closeBtn.click();
    `);
    await waitUntil(() => client.eval(`return !/delete scan/i.test(document.body?.innerText || '');`), 'Legacy history modal closed');

    await client.eval(`
      const clearBtn = Array.from(document.querySelectorAll('*')).filter(e => e.childElementCount === 0 && e.textContent?.trim() === 'Clear All History').pop();
      clearBtn.click();
    `);
    await waitUntil(() => client.eval(`return /no scan history yet/i.test(document.body?.innerText || '');`), 'History cleared');

    assert(pageErrors.length === 0, `Uncaught page errors: ${pageErrors.join(' | ')}`);
    assert(consoleErrors.length === 0, `Console errors: ${consoleErrors.join(' | ')}`);
    console.log('[E2E] ALL WEB E2E CHECKS PASSED CLEANLY (0 console/page errors)');
  } finally {
    if (client) client.close();
    try {
      chrome.kill('SIGKILL');
    } catch {}
    server.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
