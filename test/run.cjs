// node run.cjs <chrome> <out folder>. Runs the extension in a real Chrome against the stand-in page under the game's address and CSP.
const { chromium } = require('playwright'), https = require('https'), fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const [chrome, out] = process.argv.slice(2), src = path.join(__dirname, '..', 'extension'), ext = path.join(path.resolve(out), 'ext'), sleep = (n) => new Promise((r) => setTimeout(r, n));
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
fs.cpSync(src, ext, { recursive: true });
// Chrome's automatic answer can only pick another tab when the page does not ask for its own first
if (process.env.PART === 'limits') fs.writeFileSync(`${ext}/recorder.js`, fs.readFileSync(`${ext}/recorder.js`, 'utf8').replace('preferCurrentTab: true, ', ''));
execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${out}/k.pem -out ${out}/c.pem -days 2 -subj /CN=game.playwholehog.com 2>/dev/null`);
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' blob: data:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
// The key itself and Chrome's question cannot be pressed here: the permission is given in the copy, the flag stands for the key press.
if (['key', 'move'].includes(process.env.PART)) { const m = JSON.parse(fs.readFileSync(`${ext}/manifest.json`)); m.permissions = m.optional_permissions; delete m.optional_permissions; fs.writeFileSync(`${ext}/manifest.json`, JSON.stringify(m)); }
const ID = [...require('crypto').createHash('sha256').update(Buffer.from(JSON.parse(fs.readFileSync(`${ext}/manifest.json`)).key, 'base64')).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const asked = [];
const server = https.createServer({ key: fs.readFileSync(`${out}/k.pem`), cert: fs.readFileSync(`${out}/c.pem`) }, (q, r) => {
  asked.push(`${q.method} ${q.headers.host}${q.url}`);
  const js = q.url.startsWith('/game.js');
  r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html', 'content-security-policy': CSP, 'permissions-policy': 'microphone=(self), camera=(), geolocation=()' });
  r.end(fs.readFileSync(path.join(__dirname, js ? 'game.js' : 'game.html')));
});
let bad = 0; const check = (name, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', name, more); };
if (process.env.PART === 'move') { // ASK=1: the browser is set to ask where to save each file
  fs.mkdirSync(`${out}/profile/Default`, { recursive: true }); fs.mkdirSync(`${out}/dl`);
  fs.writeFileSync(`${out}/profile/Default/Preferences`, JSON.stringify({ download: { default_directory: path.resolve(out, 'dl'), prompt_for_download: process.env.ASK === '1' } }));
}
(async () => {
  await new Promise((r) => server.listen(0, r));
  const ctx = await chromium.launchPersistentContext(`${out}/profile`, { executablePath: chrome, headless: false, viewport: null, acceptDownloads: true,
    args: ['--headless=new', '--no-sandbox', '--window-size=1300,820', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}`, '--no-proxy-server', '--ignore-certificate-errors',
      '--use-angle=swiftshader', '--enable-unsafe-swiftshader', process.env.PART === 'key' ? `--allowlisted-extension-id=${ID}` : process.env.PART === 'limits' ? '--auto-select-tab-capture-source-by-title=Other' : '--auto-accept-this-tab-capture'], ignoreDefaultArgs: ['--mute-audio', '--disable-extensions'] });
  const page = await ctx.newPage(), log = [];
  page.on('console', (m) => log.push(m.text())); page.on('pageerror', (e) => log.push(`! ${e.message}`));
  await page.goto('https://game.playwholehog.com/?gl'); await sleep(2500);
  console.log('canvas', await page.evaluate(() => kind));
  await page.mouse.click(300, 300); await page.evaluate(() => startSound());
  const id = (await (ctx.serviceWorkers()[0] || ctx.waitForEvent('serviceworker'))).url().split('/')[2];
  const badge = () => ctx.serviceWorkers()[0].evaluate(async () => { const t = await chrome.tabs.query({}); return Promise.all(t.map((x) => chrome.action.getBadgeText({ tabId: x.id }))); });
  check('starts by itself', (await badge()).includes('REC'));
  // The game's own buttons start 22 px below the top edge: the sign and the messages must leave them visible and clickable.
  const free = async (when) => {
    const area = { x: 18, y: 22, width: 240, height: 36 }, sign = (on) => page.evaluate((on) => { document.querySelector('html > div').style.display = on ? '' : 'none'; }, on);
    const top = { x: 0, y: 0, width: 400, height: 22 }, shot = (clip) => page.screenshot({ clip });
    const still = await page.addStyleTag({ content: '#app canvas{visibility:hidden}' });
    const [a, b] = [await shot(area), await shot(top)]; await sign(false); const [c, d] = [await shot(area), await shot(top)]; await sign(true);
    await still.evaluate((s) => s.remove());
    check(`${when}: sign is shown`, !b.equals(d)); check(`${when}: game button not covered`, a.equals(c));
    const n = await page.evaluate(() => window.pressed); await page.mouse.click(60, 30); check(`${when}: game button takes the click`, await page.evaluate(() => window.pressed) === n + 1);
  };
  if (!process.env.PART || process.env.PART === 'sign') await free('recording');
  if (process.env.PART === 'sign') {
    await page.keyboard.press('Shift+F8'); await sleep(500); await page.screenshot({ path: `${out}/sign-off.png` }); await free('message');
    await page.keyboard.press('Shift+F8'); await sleep(500); await page.screenshot({ path: `${out}/sign-on.png` });
    console.log('log', log); await ctx.close(); server.close(); process.exit(bad ? 1 : 0);
  }
  if (process.env.PART === 'key') return key(ctx, page, id, log, server);
  if (process.env.PART === 'moments') return moments(ctx, page, id, log, server);
  if (process.env.PART === 'revive') return revive(ctx, page, id, log, server);
  if (process.env.PART === 'all') return all(ctx, page, id, log, server);
  if (process.env.PART === 'move') return move(ctx, page, id, log, server);
  if (process.env.PART === 'speed') return speed(ctx, page, id, log, server);
  if (process.env.PART === 'limits') return limits(ctx, page, id, log, server);
  await sleep(7000); await page.screenshot({ path: `${out}/1-game.png` });
  await page.keyboard.press('F8'); await sleep(8000); await page.screenshot({ path: `${out}/2-saved.png` });
  // somebody speaks
  await sleep(2000); await page.evaluate(() => { window.t = setInterval(speak, 200); setTimeout(() => clearInterval(t), 3000); }); await sleep(8000);
  await page.keyboard.press('F8'); await sleep(7000);
  // resize during the recording
  await page.evaluate(() => { const c = document.querySelector('canvas'); c.width = 960; c.height = 540; }); await sleep(5000);
  // overlay in the picture
  await page.keyboard.press('F9'); await sleep(3000); await page.screenshot({ path: `${out}/4-hud.png` }); await sleep(3000); await page.keyboard.press('F8'); await sleep(8000);
  await page.keyboard.press('F9'); await sleep(1500);
  await page.keyboard.press('Shift+F8'); await sleep(800); check('Shift+F8 switches off', !(await badge()).includes('REC'));
  await page.keyboard.press('Shift+F8'); await sleep(1500); check('and on again', (await badge()).includes('REC'));

  const clips = await ctx.newPage(); clips.on('console', (m) => log.push(`clips: ${m.text()}`)); clips.on('pageerror', (e) => log.push(`! clips: ${e.message}`));
  await clips.goto(`chrome-extension://${id}/clips.html`); await sleep(1500);
  const n = await clips.locator('article').count(); check('clips on the page', n === 4, String(n));
  await clips.locator('[name=picture]').selectOption('smooth'); const set = await clips.evaluate(() => JSON.parse(localStorage.getItem('settings')));
  check('picture choice is stored', set.max === 1920 && set.fps === 60 && set.way === 'copy' && !('picture' in set), JSON.stringify(set));
  console.log((await clips.locator('.facts').allInnerTexts()).join('\n'));
  await clips.locator('.play').first().click(); await sleep(2000); await clips.screenshot({ path: `${out}/3-clips.png` });
  for (let i = 0; i < n; i++) {
    const card = clips.locator('article').nth(i); await card.locator('.scene').selectOption('dig');
    const [d] = await Promise.all([clips.waitForEvent('download'), card.locator('.get').click()]);
    if (!i) console.log(d.suggestedFilename());
    await d.saveAs(`${out}/clip-${n - i}.mp4`);
  }
  // trimmed copy of the oldest clip
  const old = clips.locator('article').last(); await old.locator('.play').click(); await sleep(1500);
  const seek = (t) => old.locator('video').evaluate((v, t) => new Promise((r) => { v.pause(); v.onseeked = r; v.currentTime = t; }), t);
  await seek(5); await old.locator('.from').click(); await seek(10.5); await old.locator('.to').click();
  const [d] = await Promise.all([clips.waitForEvent('download'), old.locator('.get').click()]); await d.saveAs(`${out}/trim.mp4`);
  // limit: oldest goes, kept one stays
  const left = await clips.evaluate(async () => { const s = await import('./shelf.js'); const all = await s.list(); const o = all.at(-1); o.keep = true; await s.note(o); await s.tidy(0.0000001); return (await s.list()).map((c) => c.id === o.id || c.id === all[0].id); });
  check('limit deletes old clips, keeps newest and kept', left.length === 2 && left.every(Boolean), JSON.stringify(left));
  console.log('log', log); console.log('requests', [...new Set(asked)]);
  await ctx.close(); server.close(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Second part: only the wanted length stays, a wrong tab is refused, the camera of the page is not touched.
async function limits(ctx, page, id, log, server) {
  const clips = await ctx.newPage(); clips.on('pageerror', (e) => log.push(`! clips: ${e.message}`));
  await clips.goto(`chrome-extension://${id}/clips.html`);
  await clips.evaluate(() => localStorage.setItem('settings', JSON.stringify({ minutes: 0.1, form: 3, way: 'direct', fps: 60 }))); // 6 seconds
  const other = await ctx.newPage(); await other.setContent('<title>Other</title><body style="background:red">another site');
  await page.bringToFront(); await sleep(20000);
  await page.keyboard.press('F8'); await sleep(5000);
  await page.keyboard.press('F9'); await sleep(2500); await page.screenshot({ path: `${out}/wrong-tab.png` });
  await page.keyboard.press('F8'); await sleep(6000);
  const all = await clips.evaluate(async () => (await import('./shelf.js')).list());
  console.log(all.map((c) => [c.seconds, c.source, c.size, JSON.stringify(c.marks)].join(' ')));
  check('only the wanted length', all.every((c) => c.seconds > 5 && c.seconds < 12), '');
  check('other tab never recorded', all.length >= 2 && all.every((c) => c.source === 'canvas'));
  console.log('log', log);
  await ctx.close(); server.close(); process.exit(bad ? 1 : 0);
}

async function key(ctx, page, id, log, server) {
  const press = () => ctx.serviceWorkers()[0].evaluate(async () => { const [t] = await chrome.tabs.query({ url: GAME + '*' }); await hud(t); });
  await press(); await sleep(7000); await page.screenshot({ path: `${out}/hud.png` });
  await page.keyboard.press('F8'); await sleep(6000);
  await press(); await sleep(6000); await page.keyboard.press('F8'); await sleep(5500);
  const clips = await ctx.newPage(); clips.on('pageerror', (e) => log.push(`! clips: ${e.message}`));
  await clips.goto(`chrome-extension://${id}/clips.html`); await sleep(1000); await clips.screenshot({ path: `${out}/clips.png` });
  const all = await clips.evaluate(async () => (await import('./shelf.js')).list());
  console.log(all.map((c) => [c.seconds, c.source, c.size].join(' ')));
  check('with HUD, then without', all.some((c) => c.source === 'tab') && all[0].source === 'canvas');
  const i = all.findIndex((c) => c.source === 'tab');
  if (i >= 0) { const [d] = await Promise.all([clips.waitForEvent('download'), clips.locator('.get').nth(i).click()]); await d.saveAs(`${out}/hud.mp4`); }
  console.log('log', log);
  await ctx.close(); server.close(); process.exit(bad ? 1 : 0);
}

async function speed(ctx, page, id, log, server) {
  await page.keyboard.press('Shift+F9'); await sleep(59000); await page.screenshot({ path: `${out}/measured.png` });
  await sleep(9000); await page.keyboard.press('F8'); await sleep(6000);
  const clips = await ctx.newPage(); clips.on('pageerror', (e) => log.push(`! clips: ${e.message}`));
  await clips.goto(`chrome-extension://${id}/clips.html`); await sleep(2500);
  const m = await clips.evaluate(() => JSON.parse(localStorage.getItem('measured') || 'null'));
  check('eight ways measured', m?.rows.length === 8); console.log(await clips.locator('footer').innerText());
  check('none black', m?.rows.every((r) => !r.black && !r.error));
  const all = await clips.evaluate(async () => (await import('./shelf.js')).list());
  console.log(all); check('records again afterwards', all.length >= 1);
  console.log('log', log);
  await ctx.close(); server.close(); process.exit(bad ? 1 : 0);
}

async function move(ctx, page, id, log, server) {
  const cdp = await ctx.browser()?.newBrowserCDPSession() ?? await ctx.newCDPSession(page);
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' }).catch((e) => console.log('cdp', e.message));
  for (let i = 0; i < 3; i++) { await sleep(3000); await page.keyboard.press('F8'); await sleep(4500); }
  const clips = await ctx.newPage(); clips.on('pageerror', (e) => log.push(`! clips: ${e.message}`));
  await clips.goto(`chrome-extension://${id}/clips.html`); await sleep(1500);
  const left = () => clips.evaluate(async () => (await (await import('./shelf.js')).list()).length);
  const before = await left();
  await clips.locator('.scene').last().selectOption('dig');
  const text = () => clips.locator('#movetext').innerText();
  // two clips of the same second need two names
  await clips.evaluate(async () => { const m = await import('./shelf.js'), [a, b] = await m.list(); b.made = a.made; b.scene = a.scene = ''; await m.note(b); }); await clips.reload(); await sleep(1500);
  // first try: the file cannot be written
  await clips.evaluate(() => { const real = chrome.downloads.download; chrome.downloads.download = (o) => real.call(chrome.downloads, { ...o, url: 'blob:null/none' }); });
  await clips.locator('#moveall').click(); await sleep(4000); console.log(await text());
  check('a failure keeps all', before === 3 && (await left()) === 3, `${before} -> ${await left()}`);
  await clips.reload(); await sleep(1500);
  await clips.evaluate(() => { const real = chrome.downloads.download; window.asks = 0; chrome.downloads.download = (o) => { asks++; return real.call(chrome.downloads, o); }; });
  await clips.locator('#moveall').click(); await sleep(6000); console.log(await text());
  await clips.screenshot({ path: `${out}/moved.png` });
  check('then all are out, with one download', (await left()) === 0 && (await clips.evaluate(() => asks)) === 1);
  const dir = `${out}/dl/wholehog`, files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  check('one zip', files.length === 1 && files[0].endsWith('.zip'), files.join(' '));
  if (files[0]) {
    const inside = execSync(`unzip -t "${dir}/${files[0]}"`).toString(); console.log(inside);
    check('three whole clips in it', (inside.match(/\.mp4 +OK/g) || []).length === 3 && inside.includes('No errors') && inside.includes('wholehog-dig'));
  }
  console.log('log', log);
  await ctx.close(); server.close(); process.exit(bad ? 1 : 0);
}

async function moments(ctx, page, id, log, server) {
  const go = (code) => page.evaluate(code);
  const set = await ctx.newPage(); await set.goto(`chrome-extension://${id}/clips.html`);
  const old = await set.evaluate(async () => { const m = await import('./shelf.js'); localStorage.setItem('settings', JSON.stringify({ form: 4, moments: false, m_respawn: true, m_assist: true, m_build: false, minutes: 5, max: 1920, fps: 60 })); const s = m.readSettings(); localStorage.removeItem('settings'); return s; });
  check('old settings: dull ones off, the rest stays', !old.m_respawn && !old.m_assist && !old.m_build && old.m_kill && old.minutes === 5 && old.max === 1920 && old.mode === 'f8' && !('moments' in old));
  const first = await set.evaluate(async () => (await import('./shelf.js')).readSettings());
  check('off at first', !first.m_respawn && !first.m_assist && !first.m_heal && first.m_kill && first.m_shooting);
  await set.locator('[name=m_respawn]').check(); await set.close(); await page.bringToFront(); await sleep(8000);
  await go('kill()'); await sleep(12000); await go('kill(true)'); await go("line('Assist · Somebody')");   // one clip, two kills, no assist
  await sleep(12000);
  await go("line('Order Complete')"); await go('shoot()'); await go('reload()'); for (let k = 0; k < 3; k++) await go('shoot()'); await go('reload()');   // nothing
  await sleep(6000); await go("line('Trench complete')"); await sleep(18000);                              // build
  await go('die()'); await sleep(1500); await go('{ const t = performance.now(); while (performance.now() - t < 14000); }'); await go('born()'); // a standstill while dead
  await sleep(1500); for (let k = 0; k < 9; k++) await go('shoot()');
  await sleep(1000); await page.keyboard.press('Shift+F8'); await sleep(2500);                                    // switched off in the middle: still saved
  const clips = await ctx.newPage(); clips.on('pageerror', (e) => log.push(`! clips: ${e.message}`));
  await clips.goto(`chrome-extension://${id}/clips.html`); await sleep(2500); await clips.screenshot({ path: `${out}/moments.png` });
  const all = (await clips.evaluate(async () => (await import('./shelf.js')).list())).reverse();
  console.log(all.map((c) => `${c.event} kills ${c.kills} ${c.seconds.toFixed(1)}s ${c.marks.map((m) => `${m.event}@${m.at}`).join(' ')}`).join('\n'));
  check('four clips', all.length === 4, String(all.length));
  check('two kills in one', all[0]?.event === 'headshot' && all[0]?.kills === 2 && all[0].marks.length === 2);
  check('building', all[1]?.event === 'build' && all[1].seconds < 18);
  check('no frozen start', all[3]?.marks[0].at < 4, String(all[3]?.marks[0].at)); check('death, respawn and shooting', all.slice(2).flatMap((c) => c.marks.map((m) => m.event)).join() === 'death,respawn,shooting');
  check('no name kept', !JSON.stringify(all).includes('Somebody'));
  const [d] = await Promise.all([clips.waitForEvent('download'), clips.locator('.get').last().click()]); console.log(d.suggestedFilename()); await d.saveAs(`${out}/moment.mp4`);
  console.log('log', log);
  await ctx.close(); server.close(); process.exit(bad ? 1 : 0);
}

async function revive(ctx, page, id, log, server) {
  const go = (code) => page.evaluate(code);
  await sleep(12000);
  await go('down()'); await sleep(20000); await go("born(), revived('Revived by <b>Somebody</b>')");   // hit, then saved: two clips, the second has the whole story
  await sleep(18000); await go("revived('Revived <b>Somebody</b>')"); await sleep(18000);               // as medic
  await go('down()'); await sleep(2500); await go('lost()'); await sleep(2000); await go('born()');      // given up, then a new uniform.
  await sleep(17000); await go('down()'); await sleep(500); await go('leave()'); await sleep(500); await go('born()'); await sleep(1000); // left the game: not a revival
  await page.keyboard.press('Shift+F8'); await sleep(2500);
  const clips = await ctx.newPage(); clips.on('pageerror', (e) => log.push(`! clips: ${e.message}`));
  await clips.goto(`chrome-extension://${id}/clips.html`); await sleep(2000); await clips.screenshot({ path: `${out}/revive.png` });
  const all = (await clips.evaluate(async () => (await import('./shelf.js')).list())).reverse();
  console.log(all.map((c) => `${c.event} ${c.seconds.toFixed(1)}s ${c.marks.map((m) => `${m.event}@${m.at}`).join(' ')}`).join('\n'));
  const marks = all.flatMap((c) => c.marks.map((m) => m.event)), n = (e) => marks.filter((x) => x === e).length;
  check('hit', all[0]?.event === 'down');
  check('revived, from before the hit', all[1]?.event === 'revived' && all[1].seconds > 24 && all[1].marks.at(-1).at > 18);
  check('revive as medic', all[2]?.event === 'revive');
  check('given up is down, not revived', all[3]?.marks.map((m) => m.event).join() === 'down');
  check('each only once', n('revived') === 1 && n('revive') === 1 && n('respawn') === 0 && n('death') === 0, marks.join());
  check('no name kept', !JSON.stringify(all).includes('Somebody'));
  console.log('log', log);
  await ctx.close(); server.close(); process.exit(bad ? 1 : 0);
}

async function all(ctx, page, id, log, server) {
  const go = (code) => page.evaluate(code);
  const set = await ctx.newPage(); await set.goto(`chrome-extension://${id}/clips.html`); await set.setViewportSize({ width: 1300, height: 700 });
  await set.locator('[name=minutes]').selectOption('1'); await set.locator('[name=mode]').selectOption('all'); await sleep(500);
  check('mode is stored', (await set.evaluate(async () => (await import('./shelf.js')).readSettings().mode)) === 'all' && !(await set.locator('#which').isVisible()));
  await set.screenshot({ path: `${out}/all-settings.png` }); await set.close(); await page.bringToFront();
  await sleep(9000); await go('kill()'); await sleep(41000);                       // the first piece ends by itself
  await go('kill(true)'); await sleep(3000); await page.keyboard.press('F8'); await sleep(8000);
  await page.screenshot({ path: `${out}/all-game.png` });
  await go('die()'); await sleep(6000); await go('born()'); await sleep(6000);      // dead: left out
  await go('{ const t = performance.now(); while (performance.now() - t < 4000); }'); await sleep(6000); // no pictures for 4 s: left out
  await page.keyboard.press('Shift+F8'); await sleep(2500);
  const clips = await ctx.newPage(); clips.on('pageerror', (e) => log.push(`! clips: ${e.message}`));
  await clips.goto(`chrome-extension://${id}/clips.html`); await sleep(1500); await clips.screenshot({ path: `${out}/all.png` });
  const a = (await clips.evaluate(async () => (await import('./shelf.js')).list())).reverse();
  console.log(a.map((c) => `${c.event} kills ${c.kills} ${c.seconds.toFixed(1)}s ${c.marks.map((m) => `${m.event || 'F8'}@${m.at}`).join(' ')}`).join('\n'));
  check('five pieces', a.length === 5, String(a.length));
  check('first by itself, with the kill', a[0]?.seconds > 43 && a[0].seconds < 49 && a[0].marks.map((m) => m.event).join() === 'kill');
  check('F8 only closes a piece', a[1]?.marks.map((m) => m.event || 'F8').join() === 'headshot,F8');
  check('no hole and no dead time', Math.abs(a.reduce((n, c) => n + c.seconds, 0) - 76) < 6, String(a.reduce((n, c) => n + c.seconds, 0)));
  console.log('log', log);
  await ctx.close(); server.close(); process.exit(bad ? 1 : 0);
}
