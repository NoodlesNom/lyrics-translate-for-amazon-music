// 1.3.12: Cantonese as a translation target, and per-song Chinese romanization (Auto / Pinyin / Jyutping).
// Invented placeholder phrases only — not lyrics. Google and Gemini are mocked. lrclib.net is mocked for one unsynced Chinese song (404 otherwise).
const { chromium } = require('playwright');
const fs = require('fs');
const EXT = require('path').resolve(__dirname, '..', 'extension');
const FAKE_KEY = 'placeholder-not-a-real-key-TEST';
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : '')); if (!ok) failed++; };
const YUE_LINES = ['我喺度等你', '佢哋冇嘢做', '今日天氣好好'];
const LRC_HAN = ['風聲穿過巷口', '燈亮在對岸', '行人慢慢走'];

(async () => {
  const gReqs = [], gemReqs = [];
  let gemOmitLang = false;
  const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, viewport: { width: 1600, height: 820 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
  await ctx.route(/api\.github\.com/, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ tag_name: 'v' + JSON.parse(fs.readFileSync(EXT + '/manifest.json', 'utf8')).version, html_url: 'https://github.com/NoodlesNom/lyrics-translate-for-amazon-music/releases/latest' }) }));
  await ctx.route(/lrclib\.net/, (r) => {
    const u = new URL(r.request().url());
    const t = u.searchParams.get('track_name') || '';
    if (t === 'Harbour Notes (Test)') {
      const rec = { id: 60, name: t, trackName: t, artistName: 'Mock Yue', albumName: 'Mock Album', duration: 200,
        instrumental: false, plainLyrics: LRC_HAN.join('\n'), syncedLyrics: null };
      if (u.pathname === '/api/get' || u.pathname === '/api/search') {
        return r.fulfill({ contentType: 'application/json', body: JSON.stringify(u.pathname === '/api/search' ? [rec] : rec) });
      }
    }
    return r.fulfill({ status: 404, body: '' });
  });
  await ctx.route(/clients5\.google\.com|translate\.googleapis\.com/, (r) => {
    const u = new URL(r.request().url());
    const sl = u.searchParams.get('sl'), tl = u.searchParams.get('tl');
    const q = new URLSearchParams(r.request().postData() || '').get('q') || '';
    gReqs.push({ sl, tl, q });
    const ls = q.split('\n|\n');
    const t = ls.map((_, i) => 'Invented translation ' + (i + 1)).join('\n|\n');
    const isLrcHan = ls.some((l) => LRC_HAN.includes(l));
    // Live bug: Google auto-detect reports "en" for some Han batches. Still return a translation and pinyin.
    const det = sl === 'yue' ? 'yue' : sl === 'zh-CN' ? 'zh-CN'
      : isLrcHan ? 'en' : (q.includes('喺') || q.includes('佢') ? 'yue' : 'zh-CN');
    const rm = det === 'yue'
      ? ls.map((_, i) => 'jyut test ' + (i + 1)).join(' | ')
      : ls.map((_, i) => 'pin yin ' + (i + 1)).join(' | ');
    r.fulfill({ contentType: 'application/json', body: JSON.stringify([[[t, q, null, null], [null, null, null, rm]], null, det]) });
  });
  await ctx.route(/generativelanguage\.googleapis\.com/, (r) => {
    const body = JSON.parse(r.request().postData() || '{}');
    const text = (body.contents && body.contents[0].parts[0].text) || '';
    const sys = (body.systemInstruction && body.systemInstruction.parts && body.systemInstruction.parts[0].text) || '';
    gemReqs.push({ text, sys, schema: body.generationConfig && body.generationConfig.responseSchema });
    const numbered = text.split('\n').map((s) => s.replace(/^\d+\.\s/, '')).filter((s) => YUE_LINES.includes(s) || /[\u4e00-\u9fff]/.test(s));
    const lines = (numbered.length ? numbered : YUE_LINES).map((l, i) => ({ t: 'Gemini translation ' + (i + 1), r: 'gem jyut ' + (i + 1) }));
    const lang = /Mock Zh/.test(text) ? 'zh' : 'yue'; // song 19 is Mandarin, the others Cantonese
    const payload = gemOmitLang ? { lines: lines.map((x) => ({ t: x.t })) } : { lang, lines };
    r.fulfill({ contentType: 'application/json', body: JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(payload) }] } }] }) });
  });
  await ctx.route('https://music.amazon.com/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: fs.readFileSync(__dirname + '/mock.html') }));
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  await sw.evaluate(() => chrome.storage.sync.set({ translator: 'google', tl: 'en', trans: true, rom: true, lrclib: false }));

  const page = await ctx.newPage();
  const pop = await ctx.newPage();
  const musicTabId = () => sw.evaluate(async () => {
    for (const t of await chrome.tabs.query({})) {
      const s = await chrome.tabs.sendMessage(t.id, { type: 'song' }).catch(() => null);
      if (s && (s.key || s.title)) return t.id;
    }
  });
  const pointPopupAt = async () => {
    const id = await musicTabId();
    if (!id) throw new Error('no Amazon tab');
    await pop.evaluate(async (id) => { chrome.tabs.getCurrent = async () => undefined; chrome.tabs.query = async () => [{ id }]; await findSong(); }, id);
  };
  const songMsg = () => sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      try {
        const s = await chrome.tabs.sendMessage(tab.id, { type: 'song' });
        if (s && (s.title || s.key || s.lrc || s.source)) return s;
      } catch (e) {}
    }
    return null;
  });

  // ---------- Popup language list and hidden per-song control when nothing is playing ----------
  await pop.goto(`chrome-extension://${extId}/popup.html`);
  await pop.waitForTimeout(400);
  const opts = await pop.evaluate(() => ({
    yue: [...document.querySelectorAll('#tl option')].some((o) => o.value === 'yue' && /Cantonese/.test(o.textContent)),
    yueValue: (document.querySelector('#tl option[value="yue"]') || {}).value,
    han: [...document.querySelectorAll('#hanRom option')].map((o) => o.value),
    hanHidden: document.getElementById('hanRomRow').hidden,
  }));
  check('popup lists Cantonese (Traditional) as tl=yue', opts.yue && opts.yueValue === 'yue', JSON.stringify(opts));
  check('popup has Auto / Pinyin / Jyutping, hidden when nothing is playing', JSON.stringify(opts.han) === JSON.stringify(['auto', 'pinyin', 'jyutping']) && opts.hanHidden, JSON.stringify(opts));

  // ---------- English song: control stays hidden ----------
  await page.goto('https://music.amazon.com/?song=5');
  await page.waitForFunction(() => document.querySelectorAll('h4[role="heading"]').length >= 3, null, { timeout: 10000 });
  await pop.reload();
  await pointPopupAt();
  await pop.waitForTimeout(400);
  check('English song: Chinese romanization control stays hidden', await pop.evaluate(() => document.getElementById('hanRomRow').hidden));

  // ---------- Cantonese-style song, Google, per-song Jyutping / Pinyin ----------
  await page.goto('https://music.amazon.com/?song=18&stagehref=tracks');
  await page.waitForFunction(() => document.querySelectorAll('.amlt-trans').length >= 3, null, { timeout: 15000 });
  await pop.reload();
  await pointPopupAt();
  await pop.waitForTimeout(400);
  const shown = await pop.evaluate(() => ({ hidden: document.getElementById('hanRomRow').hidden, value: document.getElementById('hanRom').value, label: (document.getElementById('hanRomRow').firstChild || {}).textContent }));
  check('Chinese song: control is shown and defaults to Auto', !shown.hidden && shown.value === 'auto', JSON.stringify(shown));

  // Target language yue is sent
  gReqs.length = 0;
  await pop.selectOption('#tl', 'yue');
  await page.waitForTimeout(2000);
  check('target yue: Google is asked with tl=yue', gReqs.some((r) => r.tl === 'yue'), JSON.stringify(gReqs.map((r) => r.tl)));
  await pop.selectOption('#tl', 'en');
  await page.waitForTimeout(800);

  const song = await songMsg();
  check('song message has a cache key', !!(song && song.key), JSON.stringify(song && { key: song.key, title: song.title }));

  gReqs.length = 0;
  await pop.selectOption('#hanRom', 'jyutping');
  await page.waitForFunction(() => [...document.querySelectorAll('.amlt-rom')].some((n) => /jyut test/.test(n.textContent)), null, { timeout: 10000 }).catch(() => {});
  const jyutRom = await page.evaluate(() => [...document.querySelectorAll('.amlt-rom')].map((n) => n.textContent));
  const stored = await sw.evaluate((k) => chrome.storage.local.get('hanRom:' + k), song.key);
  check('Jyutping choice is stored under the song key (not a global setting)', stored['hanRom:' + song.key] === 'jyutping', JSON.stringify(stored));
  check('Jyutping: Google is asked with sl=yue and Jyutping is painted', gReqs.some((r) => r.sl === 'yue') && jyutRom.some((t) => /jyut test/.test(t)), JSON.stringify({ sl: gReqs.map((r) => r.sl), jyutRom }));

  const yueHits = gReqs.filter((r) => r.sl === 'yue').length;
  gReqs.length = 0;
  await pop.selectOption('#hanRom', 'pinyin');
  await page.waitForFunction(() => [...document.querySelectorAll('.amlt-rom')].some((n) => /pin yin/.test(n.textContent)), null, { timeout: 10000 }).catch(() => {});
  const pinRom = await page.evaluate(() => [...document.querySelectorAll('.amlt-rom')].map((n) => n.textContent));
  check('Pinyin: Google is asked with sl=zh-CN and Pinyin is painted (Jyutping is not reused)', gReqs.some((r) => r.sl === 'zh-CN') && pinRom.some((t) => /pin yin/.test(t)) && !pinRom.some((t) => /jyut test/.test(t)), JSON.stringify({ sl: gReqs.map((r) => r.sl), pinRom }));

  // Switch back: cached Jyutping is reused, no new sl=yue request needed
  gReqs.length = 0;
  await pop.selectOption('#hanRom', 'jyutping');
  await page.waitForFunction(() => [...document.querySelectorAll('.amlt-rom')].some((n) => /jyut test/.test(n.textContent)), null, { timeout: 10000 }).catch(() => {});
  const back = await page.evaluate(() => [...document.querySelectorAll('.amlt-rom')].map((n) => n.textContent));
  check('switching back to Jyutping reuses the cached Jyutping (no new sl=yue request)', back.some((t) => /jyut test/.test(t)) && !gReqs.some((r) => r.sl === 'yue'), JSON.stringify({ sl: gReqs.map((r) => r.sl), back, earlierYueHits: yueHits }));

  // Auto again: remove the per-song key
  await pop.selectOption('#hanRom', 'auto');
  await page.waitForTimeout(400);
  const cleared = await sw.evaluate((k) => chrome.storage.local.get('hanRom:' + k), song.key);
  check('Auto clears the per-song override', !cleared['hanRom:' + song.key], JSON.stringify(cleared));

  // ---------- Gemini stays the main path: Auto decides, title/artist are sent, override asks for Jyutping ----------
  await sw.evaluate((k) => chrome.storage.local.remove(['geminiStatus', 'hanRom:' + k, ...Object.keys({})]), song.key);
  await sw.evaluate(async (key) => {
    const all = await chrome.storage.local.get(null);
    await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith('song:') || k === 'idx' || k.startsWith('hanRom:')));
    await chrome.storage.local.set({ geminiKey: key });
    await chrome.storage.sync.set({ translator: 'gemini', tl: 'en' });
  }, FAKE_KEY);
  gemReqs.length = 0;
  await page.goto('https://music.amazon.com/?song=18&stagehref=tracks&title=Harbour%20Walk%20Gemini%20(Test)');
  await page.waitForFunction(() => [...document.querySelectorAll('.amlt-rom')].some((n) => /gem jyut/.test(n.textContent)) || [...document.querySelectorAll('.amlt-trans')].some((n) => /Gemini translation/.test(n.textContent)), null, { timeout: 15000 }).catch(() => {});
  const autoGem = gemReqs[0];
  const autoOk = !!(autoGem && /Harbour Walk/.test(autoGem.text) && /Mock Yue/.test(autoGem.text)
    && autoGem.schema && autoGem.schema.properties && autoGem.schema.properties.lang
    && /Jyutping when "lang" is "yue"/.test(autoGem.sys));
  check('Gemini Auto: one request includes title and artist, and asks for Jyutping or pinyin from lang', autoOk && gemReqs.length >= 1, autoGem ? JSON.stringify({ text: autoGem.text.slice(0, 180), sys: autoGem.sys.slice(0, 240) }) : 'no request');
  const gemRom = await page.evaluate(() => [...document.querySelectorAll('.amlt-rom')].map((n) => n.textContent));
  check('Gemini Auto: Jyutping from Gemini is painted', gemRom.some((t) => /gem jyut/.test(t)), JSON.stringify(gemRom));

  // The popup's "This song" line must name the source language on this path too (Gemini romanized, Google never asked).
  const songLine = async (re) => { await pop.reload(); await pointPopupAt(); await pop.waitForFunction((src) => new RegExp(src).test(document.getElementById('song').textContent), re.source, { timeout: 8000 }).catch(() => {}); return pop.textContent('#song'); };
  let line = await songLine(/Translated with Gemini/);
  check('Gemini Cantonese song: "This song" names the language ("Cantonese · Translated with Gemini")', /Cantonese · Translated with Gemini/.test(line), line);
  // An entry cached by the earlier build (Gemini verdict stored, no per-line language) gets its language back on the next load.
  await sw.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    for (const k of Object.keys(all).filter((k) => k.startsWith('song:'))) { for (const c of Object.values(all[k].lines)) delete c.sl; await chrome.storage.local.set({ [k]: all[k] }); }
  });
  await page.goto('https://music.amazon.com/?song=18&stagehref=tracks&title=Harbour%20Walk%20Gemini%20(Test)');
  await page.waitForTimeout(2500);
  line = await songLine(/Translated with Gemini/);
  check('cached entry without per-line language: the name is back ("Cantonese · Translated with Gemini (from cache)")', /Cantonese · Translated with Gemini/.test(line), line);
  await page.goto('https://music.amazon.com/?song=19&stagehref=tracks&title=Paper%20Window%20Gemini%20(Test)');
  await page.waitForFunction(() => [...document.querySelectorAll('.amlt-trans')].some((n) => /Gemini translation/.test(n.textContent)), null, { timeout: 15000 }).catch(() => {});
  line = await songLine(/Translated with Gemini/);
  check('Gemini Mandarin song: "This song" says "Chinese · Translated with Gemini"', /^This song: .*Chinese · Translated with Gemini/.test(line), line);

  gemReqs.length = 0;
  // Re-open popup (new song key) and force Jyutping
  await page.goto('https://music.amazon.com/?song=18&stagehref=tracks&title=Harbour%20Walk%20Gemini%20(Test)');
  await pop.reload();
  await pointPopupAt();
  await pop.waitForFunction(() => !document.getElementById('hanRomRow').hidden, null, { timeout: 6000 }).catch(() => {});
  const visible = await pop.evaluate(() => !document.getElementById('hanRomRow').hidden);
  if (visible) await pop.selectOption('#hanRom', 'jyutping');
  await page.waitForTimeout(3000);
  const forced = gemReqs.find((r) => /use Jyutping \(Cantonese\)/.test(r.sys));
  check('Gemini with per-song Jyutping: prompt overrides the Auto decision and asks for Jyutping', !!forced, gemReqs.map((r) => r.sys.slice(0, 160)).join(' || '));

  // If Gemini translates but does not return lang or romanization, Auto must not default the lines to Mandarin (sl=zh-CN / pinyin).
  gemOmitLang = true;
  gReqs.length = 0;
  await sw.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith('song:') || k === 'idx' || k.startsWith('hanRom:')));
    await chrome.storage.sync.set({ translator: 'gemini', tl: 'en', rom: true, trans: true });
  });
  await page.goto('https://music.amazon.com/?song=18&stagehref=tracks&title=Harbour%20Walk%20NoLang%20(Test)');
  await page.waitForFunction(() => [...document.querySelectorAll('.amlt-rom')].some((n) => /jyut test|pin yin/.test(n.textContent)), null, { timeout: 15000 }).catch(() => {});
  const noLangRom = await page.evaluate(() => [...document.querySelectorAll('.amlt-rom')].map((n) => n.textContent));
  const noLangSl = gReqs.map((r) => r.sl);
  check('Gemini with no lang verdict: Google Auto is used (sl=auto), Jyutping is painted, not pinyin',
    noLangSl.includes('auto') && !noLangSl.includes('zh-CN') && noLangRom.some((t) => /jyut test/.test(t)) && !noLangRom.some((t) => /pin yin/.test(t)),
    JSON.stringify({ sl: noLangSl, rom: noLangRom }));
  line = await songLine(/Translated with Gemini|Translated with Google|Already in English|Cantonese|Chinese/);
  check('Gemini with no lang verdict: "This song" does not name the language as Chinese',
    !/Chinese ·/.test(line), line);

  // ---------- Unsynced LRCLIB + Google only: auto-detect "en" on Han lines must not mean "Already in English" ----------
  gemOmitLang = false;
  gReqs.length = 0;
  await sw.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith('song:') || k === 'idx' || k.startsWith('hanRom:') || k.startsWith('lrc:') || k.startsWith('skip:')));
    await chrome.storage.sync.set({ translator: 'google', tl: 'en', trans: true, rom: true, lrclib: true });
  });
  await page.goto('https://music.amazon.com/?song=24&stagehref=tracks');
  await page.waitForFunction(() => [...document.querySelectorAll('.amlt-trans')].some((n) => /Invented translation/.test(n.textContent)), null, { timeout: 20000 }).catch(() => {});
  const lrcStage = await page.evaluate(() => {
    const root = document.querySelector('.amlt-stage');
    const credit = root && root.querySelector('.amlt-stage-credit');
    return {
      credit: credit && credit.textContent,
      trans: [...document.querySelectorAll('.amlt-trans')].map((n) => n.textContent),
      rom: [...document.querySelectorAll('.amlt-rom')].map((n) => n.textContent),
    };
  });
  const lrcEntry = await sw.evaluate(async () => (await chrome.storage.local.get('song:asin:B0MOCK0024'))['song:asin:B0MOCK0024']);
  const lrcSl = lrcEntry && Object.values(lrcEntry.lines || {}).map((c) => c.sl);
  const lrcT = lrcEntry && Object.values(lrcEntry.lines || {}).map((c) => c.t && c.t.en);
  check('LRCLIB plain Han + Google auto "en": translations are painted, credit is unsynced',
    lrcStage.credit === 'Lyrics from LRCLIB · not synced' && lrcStage.trans.some((t) => /Invented translation/.test(t)),
    JSON.stringify(lrcStage));
  check('LRCLIB plain Han + Google auto "en": stored sl is Chinese (not en) and translations are kept',
    lrcSl && lrcSl.every((sl) => sl && sl !== 'en' && /^(zh|yue)/.test(sl)) && lrcT && lrcT.every((t) => !!t),
    JSON.stringify({ sl: lrcSl, t: lrcT, gReqs: gReqs.map((r) => r.sl) }));
  line = await songLine(/Translated with Google|Already in English|Chinese|Cantonese|Not translated/);
  check('LRCLIB plain Han + Google auto "en": "This song" is not "Already in English"',
    /Translated with Google/.test(line) && !/Already in English/.test(line) && !/^This song: .*English ·/.test(line),
    line);

  // A leftover cache that stored empty translations under sl=en must be looked up again.
  gReqs.length = 0;
  await sw.evaluate(async (lines) => {
    const key = 'asin:B0MOCK0024', entry = { ts: Date.now(), lines: {} };
    for (const l of lines) entry.lines[l] = { sl: 'en', r: 'pin yin stale', rm: { auto: 'pin yin stale' }, t: { en: '' } };
    const { idx = {} } = await chrome.storage.local.get('idx');
    idx[key] = Date.now();
    await chrome.storage.local.set({ ['song:' + key]: entry, idx });
  }, LRC_HAN);
  await page.goto('https://music.amazon.com/?song=24&stagehref=tracks&title=Harbour%20Notes%20Stale%20(Test)');
  await page.waitForFunction(() => [...document.querySelectorAll('.amlt-trans')].some((n) => /Invented translation/.test(n.textContent)), null, { timeout: 20000 }).catch(() => {});
  const staleEntry = await sw.evaluate(async () => (await chrome.storage.local.get('song:asin:B0MOCK0024'))['song:asin:B0MOCK0024']);
  const staleT = staleEntry && Object.values(staleEntry.lines || {}).map((c) => c.t && c.t.en);
  check('stale sl=en empty cache: Han lines are translated again (not left as English)',
    gReqs.length >= 1 && staleT && staleT.every((t) => !!t),
    JSON.stringify({ reqs: gReqs.map((r) => r.sl), t: staleT }));
  line = await songLine(/Translated with Google|Already in English|Chinese|Cantonese|Not translated/);
  check('stale sl=en empty cache: "This song" is not "Already in English"',
    /Translated with Google/.test(line) && !/Already in English/.test(line), line);

  gReqs.length = 0;
  await pop.reload();
  await pointPopupAt();
  await pop.waitForFunction(() => !document.getElementById('hanRomRow').hidden, null, { timeout: 8000 }).catch(() => {});
  const lrcHanVisible = await pop.evaluate(() => !document.getElementById('hanRomRow').hidden);
  if (lrcHanVisible) await pop.selectOption('#hanRom', 'jyutping');
  await page.waitForFunction(() => [...document.querySelectorAll('.amlt-rom')].some((n) => /jyut test/.test(n.textContent)), null, { timeout: 15000 }).catch(() => {});
  const lrcJyutRom = await page.evaluate(() => [...document.querySelectorAll('.amlt-rom')].map((n) => n.textContent));
  check('LRCLIB plain, no Gemini: Jyutping control asks sl=yue and paints Jyutping',
    lrcHanVisible && gReqs.some((r) => r.sl === 'yue') && lrcJyutRom.some((t) => /jyut test/.test(t)) && !lrcJyutRom.some((t) => /pin yin/.test(t)),
    JSON.stringify({ visible: lrcHanVisible, sl: gReqs.map((r) => r.sl), rom: lrcJyutRom }));

  await ctx.close();
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAIL', e.stack || e.message); process.exit(1); });
