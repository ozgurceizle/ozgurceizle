import {chromium} from 'playwright-core';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const executablePath = process.env.BENCH_CHROME || join(process.env.LOCALAPPDATA,
  'ms-playwright', 'chromium-1243', 'chrome-win64', 'chrome.exe');
const browser = await chromium.launch({executablePath, headless:true});
const page = await browser.newPage();
page.setDefaultTimeout(9000);
const errors = [];
page.on('pageerror', e => {errors.push(e.message); console.error(e.message);});
const key = async name => {
  await page.keyboard.press(name);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};
const card = page.locator('.tv-card[data-focused=true]');
async function settings() {
  await card.waitFor();
  await key('ArrowLeft');
  await page.locator('nav[data-open=true]').waitFor();
  for (let i=0; i<6; i++) await key('ArrowDown');
  await key('Enter');
  await page.locator('.settings').waitFor();
}
try {
  await page.goto(process.env.TV_URL || 'http://127.0.0.1:1420/?tv', {waitUntil:'domcontentloaded'});
  await page.getByText('Kim izliyor?').waitFor();
  await key('Enter');
  const first = await card.innerText();
  await key('ArrowRight');
  const second = await card.innerText();
  assert.notEqual(second, first);
  await key('ArrowDown');
  assert.notEqual(await card.innerText(), second);
  await key('ArrowUp');
  assert.equal(await card.innerText(), second);
  await key('Enter');
  await page.locator('.tv-detail').waitFor();
  await key('Escape');
  assert.equal(await card.innerText(), second);
  await key('ArrowLeft');
  await settings();
  const selected = page.locator('.settings button[data-focused=true]');
  const before = await selected.innerText();
  await key('Enter');
  const after = await selected.innerText();
  assert.notEqual(before, after);
  await page.reload({waitUntil:'domcontentloaded'});
  await settings();
  assert.equal(await selected.innerText(), after);
  assert.deepEqual(errors, []);
  console.log('TV profil, raflar, detay, geri ve kalıcı ayarlar doğrulandı.');
} catch (e) {
  console.error((await page.locator('body').innerText()).slice(0,500));
  throw e;
} finally {
  await browser.close();
}
