import {chromium} from 'playwright-core';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const executablePath = process.env.BENCH_CHROME || join(process.env.LOCALAPPDATA,
  'ms-playwright', 'chromium-1243', 'chrome-win64', 'chrome.exe');
const browser = await chromium.launch({executablePath, headless:true});
const page = await browser.newPage({viewport:{width:1920,height:1080}});
page.setDefaultTimeout(9000);
const errors = [];
page.on('pageerror', e => {errors.push(e.message); console.error(e.message);});
const key = async name => {
  await page.keyboard.press(name);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};
const card = page.locator('.tv-card[data-focused=true]');
const hero = page.locator('.billboard [data-focused=true]');
const shot = async name => {
  if (!process.env.TV_SHOTS) return;
  await page.waitForTimeout(750);
  await page.screenshot({path:join('docs','tv-shots',name+'.png')});
};
async function navigate(delta) {
  await key('ArrowLeft');
  await page.locator('nav[data-open=true]').waitFor();
  for (let i=0; i<Math.abs(delta); i++) await key(delta>0?'ArrowDown':'ArrowUp');
  await key('Enter');
}
try {
  // İlk açılıştaki hesap sorusu ana ekranı örtmesin.
  await page.addInitScript(() => localStorage.setItem('ozgurceizle.hesapSoruldu','1'));
  // Use the existing development catalogue. Optional local artwork only for screenshots.
  if (process.env.TV_ART) {
    const folder = process.env.TV_ART;
    const files = ['od1','od2','od3','od5','od6','od7','od8','od9','od12','od13','od14','od16','od17','od18','od20'];
    await page.route(/devart-[pb]\d+\.jpg/, route => {
      const index = Number(route.request().url().match(/devart-[pb](\d+)/)[1]);
      return route.fulfill({path:join(folder,files[index]+'.jpg')});
    });
    await page.addInitScript(count => {
      window.__DEV_ART__ = count;
      localStorage.setItem('ozgurceizle:tmdb-key','dev');
    },files.length);
  }
  await page.goto(process.env.TV_URL || 'http://127.0.0.1:1420/?tv', {waitUntil:'domcontentloaded'});
  // Tek ve PIN'siz profilde "Kim izliyor?" atlanır.
  await hero.waitFor();
  assert.match(await hero.innerText(),/Oynat/);
  await shot('home-hero');
  await key('ArrowLeft');
  await page.locator('nav[data-open=true]').waitFor();
  await shot('nav');
  await key('Escape');
  await key('ArrowDown');
  const first = await card.getAttribute('aria-label');
  await key('ArrowRight');
  const second = await card.getAttribute('aria-label');
  assert.notEqual(second, first);
  await shot('home-rails');
  await key('ArrowDown');
  assert.notEqual(await card.getAttribute('aria-label'), second);
  await key('ArrowUp');
  assert.equal(await card.getAttribute('aria-label'), second);
  await key('Enter');
  await page.locator('.tv-detail').waitFor();
  await shot('detail-film');
  await key('ArrowRight');
  await key('Enter');
  await page.locator('.detail-sources').waitFor();
  await key('Escape');
  await key('Escape');
  assert.equal(await card.getAttribute('aria-label'), second);
  await key('ArrowDown');
  await key('ArrowLeft');
  await key('Enter');
  const season = page.locator('[data-row=season] button[aria-pressed=true]');
  await season.waitFor();
  const initial = await season.innerText();
  await key('ArrowDown');
  await key('ArrowRight');
  await key('Enter');
  assert.notEqual(await season.innerText(),initial);
  await key('ArrowDown');
  await shot('detail-dizi');
  await key('Escape');
  await card.waitFor();
  await key('Escape');
  await hero.waitFor();
  // Detay kartına küçülürken bir an daha sayfadadır; raf sayımı ondan sonra.
  await page.locator('.tv-detail').waitFor({state:'detached'});
  for (let i=0;i<5;i++) {
    await key('ArrowDown');
    await card.waitFor();
    assert.ok(await page.locator('.catalog [data-row]').count() <= 6);
    assert.ok(await page.locator('.backdrop img').count() <= 2);
  }
  await key('Escape');
  await key('ArrowRight');
  await key('ArrowRight');
  await key('Enter');
  assert.match(await hero.innerText(),/Listemde/);
  await key('Enter');
  assert.doesNotMatch(await hero.innerText(),/Listemde/);
  await key('ArrowLeft');
  await key('ArrowLeft');
  await navigate(1);
  await page.locator('.library-filters').waitFor();
  await key('ArrowRight');
  await key('Enter');
  await card.waitFor();
  await shot('filmler');
  await key('Escape');
  await key('ArrowLeft');
  await navigate(2);
  await page.locator('.tv-tile[data-focused=true]').waitFor();
  await shot('kategoriler');
  await key('Enter');
  await page.locator('.library.overlay').waitFor();
  await key('Escape');
  await navigate(1);
  await page.locator('.tv-live').waitFor();
  await key('ArrowRight');
  await page.locator('.tv-channel[data-focused=true]').waitFor();
  await shot('canli-tv');
  await key('ArrowLeft');
  await navigate(1);
  await page.locator('.tv-search').waitFor();
  await key('Enter');
  assert.equal(await page.locator('.tv-query').innerText(),'A');
  await shot('search');
  await navigate(2);
  await page.locator('.settings').waitFor();
  await key('ArrowRight');
  await key('Enter');
  await page.locator('.choice button[data-focused=true]').waitFor();
  await key('Escape');
  await key('ArrowDown');
  const toggle = page.locator('.options [data-focused=true] [role=switch]');
  const before = await toggle.getAttribute('aria-checked');
  await key('Enter');
  const after = await toggle.getAttribute('aria-checked');
  assert.notEqual(before,after);
  await shot('ayarlar');
  await page.reload({waitUntil:'domcontentloaded'});
  await hero.waitFor();
  await navigate(7);
  await page.locator('.settings').waitFor();
  await key('ArrowRight');
  await key('ArrowDown');
  assert.equal(await toggle.getAttribute('aria-checked'),after);
  assert.deepEqual(errors, []);
  console.log('TV profil, vitrin, menü, raflar, detay, sezon, film süzgeci, kategoriler, canlı TV, arama ve kalıcı ayarlar doğrulandı.');
} catch (e) {
  console.error((await page.locator('body').innerText()).slice(0,500));
  throw e;
} finally {
  await browser.close();
}
