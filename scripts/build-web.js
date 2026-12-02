/* global __dirname */
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

console.log('[build-web] Exporting web bundle with Expo (secrets stripped for public deployment)...');
// Ensure no private secrets are baked into the public bundle
const env = { ...process.env, EXPO_PUBLIC_GEMINI_API_KEY: '' };
execSync('npx expo export -p web', { stdio: 'inherit', env });

const distDir = path.join(__dirname, '..', 'dist');
const indexPath = path.join(distDir, 'index.html');

if (fs.existsSync(indexPath)) {
  let html = fs.readFileSync(indexPath, 'utf8');

  // 1. Ensure viewport-fit=cover and disable unexpected pinch/double-tap/input auto-zoom on mobile web
  html = html.replace(
    /<meta name="viewport" content="[^"]*"\s*\/?>/i,
    '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, shrink-to-fit=no, viewport-fit=cover" />'
  );

  // 2. Inject dark background reset + touch/zoom guard styles
  const darkStyle = `
    <style>
      html, body, #root {
        background-color: #131317 !important;
        color-scheme: dark;
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        height: 100dvh;
        min-height: 100dvh;
        overflow: hidden;
        overscroll-behavior: none;
        touch-action: manipulation;
        -webkit-text-size-adjust: 100%;
        -webkit-user-select: none;
        user-select: none;
      }
      input, textarea, select {
        font-size: 16px !important;
        touch-action: manipulation;
      }
      #kanji-draw-canvas {
        touch-action: none !important;
        -webkit-user-select: none;
        user-select: none;
        -webkit-touch-callout: none;
      }
      #root {
        display: flex;
        flex-direction: column;
      }
      @media (hover: none) and (pointer: coarse), (max-width: 768px) {
        #app-header {
          padding-top: max(calc(env(safe-area-inset-top, 0px) + 14px), 64px) !important;
        }
        #app-nav {
          padding-bottom: max(calc(env(safe-area-inset-bottom, 0px) + 12px), 24px) !important;
        }
      }
    </style>
  `;

  // 3. Inject iOS standalone PWA meta tags & no-cache directives
  const pwaMeta = `
    <!-- Prevent caching so updates are loaded immediately upon reload -->
    <meta http-equiv="Cache-Control" content="no-cache, no-store, must-revalidate" />
    <meta http-equiv="Pragma" content="no-cache" />
    <meta http-equiv="Expires" content="0" />

    <!-- iOS Full-screen Standalone App Support -->
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
    <meta name="apple-mobile-web-app-title" content="Manga Kanji" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="theme-color" content="#131317" />
    <link rel="apple-touch-icon" href="/japanese-notetaker/apple-touch-icon.png" />
  `;

  html = html.replace('<head>', '<head>' + darkStyle + pwaMeta);

  // 4. Cache-bust bundle script tags to force mobile browsers to fetch fresh code
  const timestamp = Date.now();
  html = html.replace(/\.js" defer>/g, `.js?v=${timestamp}" defer>`);

  fs.writeFileSync(indexPath, html, 'utf8');
  console.log('[build-web] Injected viewport-fit=cover, dark background reset, iOS PWA meta tags, and script cache-buster');
}

// Copy icon to apple-touch-icon.png for iOS Home Screen icon
const iconSrc = path.join(__dirname, '..', 'assets', 'icon.png');
const iconDst = path.join(distDir, 'apple-touch-icon.png');
if (fs.existsSync(iconSrc)) {
  fs.copyFileSync(iconSrc, iconDst);
  console.log('[build-web] Created apple-touch-icon.png');
}

// Crucial: Create .nojekyll so GitHub Pages serves _expo/ directories
const noJekyllPath = path.join(distDir, '.nojekyll');
fs.writeFileSync(noJekyllPath, '', 'utf8');
console.log('[build-web] Created .nojekyll for GitHub Pages');

console.log('[build-web] Standalone web build complete!');
