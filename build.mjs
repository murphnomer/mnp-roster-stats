// Builds the GitHub Pages site for every mod in mods/<id>/ (manifest.json, content.js, mod.json, page.html):
//   dist/site/index.html                 - hub page listing the mods (hub-page.html)
//   dist/site/<id>/index.html            - the mod's install page (install-page.html + the mod's page.html)
//   dist/site/<id>.user.js               - userscript (Tampermonkey, Violentmonkey, iOS Userscripts app)
//   dist/site/<id>.zip                   - browser extension for Chrome and Firefox
//   dist/site/<id>.payload.js            - the mod's code, fetched and run by the loader
//   dist/site/<id>.bookmarklet.txt       - bookmarklet URL (a loader, so it picks up updates)
//   dist/site/<id>.shortcut.js           - code for the iOS Shortcut's "Run JavaScript on Webpage" (same loader)
// Files live at the site root so URLs that existing installs use keep working (mod.json "legacyFiles"
// also writes MNP's original bookmarklet.txt and shortcut.js). mod.json's shortcutUrl is the shared iOS
// Shortcut's iCloud link; until it's set, the install page shows how to build the shortcut instead.
// Usage: node build.mjs
// The public site URL comes from GITHUB_REPOSITORY (in GitHub Actions) or the git "origin" remote,
// and is used for the userscript's auto-update URLs and the loaders. Override with SITE_URL if needed.

import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const root = import.meta.dirname;
const modsDir = join(root, 'mods');
const distDir = join(root, 'dist');
const siteDir = join(distDir, 'site');

function siteUrl() {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  let repo = process.env.GITHUB_REPOSITORY;
  if (!repo) {
    try {
      const remote = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
      repo = remote.match(/github\.com[:/]([^/]+\/[^/.\s]+)/)?.[1];
    } catch { /* not a git repo yet */ }
  }
  if (!repo) return null;
  const [owner, name] = repo.split('/');
  return `https://${owner.toLowerCase()}.github.io/${name}`;
}
const SITE_URL = siteUrl();
if (!SITE_URL) throw new Error('No site URL: add the GitHub "origin" remote or set SITE_URL.');

// A JavaScript single-quoted string literal.
const jsq = (s) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const installTemplate = readFileSync(join(root, 'install-page.html'), 'utf8');
const fullDocument = (fragment) =>
  '<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n' +
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n' +
  '<style>body { margin: 0; }</style>\n' + fragment + '</html>\n';

rmSync(distDir, { recursive: true, force: true });
mkdirSync(siteDir, { recursive: true });

// Loader: a few lines that fetch the mod's current payload from the site and run it, so the bookmarklet
// and the iOS Shortcut never need re-copying after an update. `done` is called when it finishes (the
// Shortcut's "Run JavaScript on Webpage" action must call completion()). Messages show as a toast,
// since alert() doesn't work from a Shortcut.
const loader = (id, mod, done) => `(function (done) {
  function toast(msg) {
    var d = document.createElement('div');
    d.textContent = msg;
    d.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483647;padding:12px 14px;' +
      'border-radius:8px;background:#17202c;color:#fff;font:15px/1.4 -apple-system,system-ui,sans-serif;' +
      'box-shadow:0 4px 16px rgba(0,0,0,.35)';
    document.body.appendChild(d);
    setTimeout(function () { d.remove(); }, 6000);
  }
  fetch('${SITE_URL}/${id}.payload.js?t=' + Date.now())
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
    .then(function (code) { return new Function(code)(); })
    .then(function () {
      if (!document.querySelector(${jsq(mod.doneSelector)})) {
        toast(${jsq(mod.wrongPageMessage)});
      }
      done('ok');
    }, function (e) {
      toast(${jsq(mod.title + ' could not load: ')} + e.message);
      done('error');
    });
})(${done});`;

const cards = [];
// In the order they appear on the hub page.
const ids = ['mnp-roster-stats', 'matchplay-msnti'];
for (const id of ids) {
  const dir = join(modsDir, id);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const mod = { title: manifest.name, ...JSON.parse(readFileSync(join(dir, 'mod.json'), 'utf8')) };
  const content = readFileSync(join(dir, 'content.js'), 'utf8');
  const matches = manifest.content_scripts[0].matches;

  // Extension zip. Windows' bundled bsdtar writes zips with forward-slash paths, which addons.mozilla.org requires.
  const zipPath = join(siteDir, `${id}.zip`);
  execFileSync(process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'zip',
    process.platform === 'win32'
      ? ['-a', '-c', '-f', zipPath, '-C', dir, 'manifest.json', 'content.js']
      : ['-j', zipPath, join(dir, 'manifest.json'), join(dir, 'content.js')]);

  // Userscript. The namespace (with the name) is how userscript managers recognize an update.
  const userscriptUrl = `${SITE_URL}/${id}.user.js`;
  const header = [
    '// ==UserScript==',
    `// @name         ${manifest.name}`,
    `// @namespace    ${new URL(matches[0].replace(/\*/g, 'x')).origin}/`,
    `// @version      ${manifest.version}`,
    `// @description  ${manifest.description}`,
    ...matches.map((m) => `// @match        ${m}`),
    `// @updateURL    ${userscriptUrl}`,
    `// @downloadURL  ${userscriptUrl}`,
    '// @grant        none',
    '// @run-at       document-idle',
    '// ==/UserScript==',
    '',
    '',
  ].join('\n');
  writeFileSync(join(siteDir, `${id}.user.js`), header + content);

  // Payload: the code as a function body that returns its promise, for the loader. Comment lines and
  // indentation are dropped; newlines stay so there are no ASI surprises.
  const compact = content.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//')).join('\n');
  writeFileSync(join(siteDir, `${id}.payload.js`), 'return ' + compact + '\n');

  const bookmarklet = 'javascript:' + encodeURIComponent(loader(id, mod, 'function () {}') + 'void 0');
  const shortcutJs = loader(id, mod, "typeof completion === 'function' ? completion : function () {}");
  writeFileSync(join(siteDir, `${id}.bookmarklet.txt`), bookmarklet);
  writeFileSync(join(siteDir, `${id}.shortcut.js`), shortcutJs + '\n');
  if (mod.legacyFiles) {
    writeFileSync(join(siteDir, 'bookmarklet.txt'), bookmarklet);
    writeFileSync(join(siteDir, 'shortcut.js'), shortcutJs + '\n');
  }

  // Install page.
  let page = mod.shortcutUrl
    ? installTemplate.replace(/<!--if-no-shortcut-link-->[\s\S]*?<!--\/if-no-shortcut-link-->/g, '')
    : installTemplate.replace(/<!--if-shortcut-link-->[\s\S]*?<!--\/if-shortcut-link-->/g, '');
  const fields = {
    EXAMPLE: readFileSync(join(dir, 'page.html'), 'utf8').trim(),
    TITLE: esc(mod.title),
    SITE: esc(mod.site),
    SUMMARY: mod.summary,
    THING: mod.thing,
    PAGE: mod.page,
    PAGE_FULL: mod.pageFull,
    OPEN_PAGE_STEP: mod.openPageStep,
    AUTO_AFTER: mod.autoAfter,
    SITE_HOST: esc(mod.siteHost),
    SHORT_NAME: esc(mod.shortName),
    FILE: id,
    BOOKMARKLET: esc(bookmarklet),
    SHORTCUT_JS: esc(shortcutJs),
    SHORTCUT_URL: esc(mod.shortcutUrl || ''),
    VERSION: manifest.version,
    BASE: '../',
  };
  page = page.replace(/{{([A-Z_]+)}}/g, (m, key) => {
    if (!(key in fields)) throw new Error(`${id}: unknown placeholder ${m}`);
    return fields[key];
  });
  mkdirSync(join(siteDir, id), { recursive: true });
  writeFileSync(join(siteDir, id, 'index.html'), fullDocument(page));

  cards.push(`    <a class="mod" href="${id}/" style="text-decoration:none;color:inherit">
      <span class="eyebrow">${esc(mod.site)} · v${manifest.version}</span>
      <h2>${esc(mod.title)}</h2>
      <p>${mod.summary}</p>
      <span class="button">Install</span>
    </a>`);
  console.log(`Built ${id} v${manifest.version}: ${id}/index.html, .user.js, .zip, .payload.js, ` +
    `.bookmarklet.txt (${bookmarklet.length} chars), .shortcut.js; shortcut link: ${mod.shortcutUrl || '(not set)'}`);
}

// Hub page, sharing the install page's styles.
const style = installTemplate.match(/<style>[\s\S]*?<\/style>/)[0];
writeFileSync(join(siteDir, 'index.html'), fullDocument(
  readFileSync(join(root, 'hub-page.html'), 'utf8').replace('{{STYLE}}', style).replace('{{MODS}}', cards.join('\n'))));
console.log(`Site URL: ${SITE_URL}`);
