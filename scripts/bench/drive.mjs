/**
 * Bench'in uygulama arayüzünü süren TEK modül. Oynatıcı yeniden tasarlanınca yalnızca
 * burası güncellenir; ölçüm (bench.mjs) arayüzden habersizdir.
 *
 * Seçiciler rol / erişilebilir ad / metin üzerinden yazılır (sınıf adı ya da DOM yapısı yok).
 * Her işlem profilin giriş türüyle yapılır:
 *   remote → odakla + Enter (TV kumandası, D-pad / OK)
 *   mouse  → tıklama (masaüstü)
 *   touch  → dokunma (telefon)
 *
 * Sözleşme (bench.mjs bunları çağırır):
 *   seedStorage(context)                  ilk açılış ipuçlarını kapatır (ölçümü bozan pencereler)
 *   enterApp(page, profile)               "Kim izliyor?" → ana ekran
 *   openVod(page, profile)                bir filmin oynat düğmesine kadar gelir; {play} döner.
 *                                         play() oynatmayı BAŞLATAN son kullanıcı eylemidir (TTFF buradan ölçülür).
 *   openLive(page, profile)               Canlı TV'yi açar; {play} döner (ilk kanalı başlatır).
 *   channelNext(page, profile)            canlı oynatıcıda sonraki kanal (PageDown = kumandada CH+/CH−).
 *   inputActions(profile)                 gecikme ölçümü için oynatıcıda yapılacak eylemler [{label, run(page)}].
 *   closePlayer(page, profile)            oynatıcıyı kapatır (Escape = kumandada Geri).
 */

const TIMEOUT = 60_000;

/** İlk açılışta çıkan, ölçümle ilgisiz pencereler (localStorage anahtarları uygulamadakiyle aynı). */
const FIRST_RUN_FLAGS = {
  'ozgurceizle.phoneRemoteHint.v1': '1', // TV: "Kontrolleri elinde tutmak ister misin?" (PhoneRemote.tsx)
};

export async function seedStorage(context) {
  await context.addInitScript(flags => {
    try {
      for (const [k, v] of Object.entries(flags)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
    } catch {
      /* depolama yok */
    }
  }, FIRST_RUN_FLAGS);
}

/**
 * Bir öğeyi profilin giriş türüyle etkinleştirir. Astryx kartları (ClickableCard) görünmez 1×1
 * bir düğmeye odaklanır; fare/dokunma için kartın kendisine (düğmenin görünür kabı) basılır.
 */
export async function activate(page, profile, locator) {
  await locator.waitFor({state: 'attached', timeout: TIMEOUT});
  if (profile.input === 'remote') {
    await locator.focus();
    await page.keyboard.press('Enter');
    return;
  }
  await locator.scrollIntoViewIfNeeded().catch(() => undefined);
  let target = locator;
  const box = await locator.boundingBox();
  if (!box || box.width < 4 || box.height < 4) {
    const card = locator.locator('xpath=ancestor::*[@data-pressable-container][1]');
    if (await card.count()) target = card;
  }
  if (profile.input === 'touch') await target.tap({timeout: TIMEOUT});
  else await target.click({timeout: TIMEOUT});
}

export async function enterApp(page, profile) {
  await activate(page, profile, page.getByRole('button', {name: /olarak izle$/}).first());
  // Ana ekranın içerik kartları gelene kadar bekle (katalog yüklendi).
  await vodCard(page).waitFor({state: 'attached', timeout: TIMEOUT});
}

/** Örnek katalogdaki film; masaüstü kartı "1. Sintel" gibi sıra numaralı olabilir. Vitrin seçicisi (nav) hariç. */
const VOD_TITLE = 'Sintel';
function vodCard(page) {
  return page
    .getByRole('button', {name: new RegExp(`^(\\d+\\. )?${VOD_TITLE}$`)})
    .and(page.locator(':not(nav *)'))
    .first();
}

export async function openVod(page, profile) {
  await activate(page, profile, vodCard(page));
  // Ayrıntı sayfasının oynat düğmesi: "Oynat — Sintel" / "İzlemeye devam et (%12) — Sintel".
  const playButton = page.getByRole('button', {name: new RegExp(`^(Oynat|İzlemeye devam et).* — ${VOD_TITLE}$`)}).first();
  await playButton.waitFor({state: 'visible', timeout: TIMEOUT});
  if (profile.input === 'remote') {
    // TV: kaynak seçici atlanır, oynat düğmesi doğrudan oynatır.
    return {play: () => activate(page, profile, playButton)};
  }
  // Masaüstü / telefon: oynat → kaynak seçici → "Önerilen kaynakla hemen izle" oynatmayı başlatır.
  await activate(page, profile, playButton);
  const quick = page.getByRole('button', {name: /hemen izle/i}).first();
  try {
    await quick.waitFor({state: 'visible', timeout: 15_000});
  } catch {
    // Kaynak seçici yoksa oynat düğmesi zaten oynatmıştır.
    return {play: async () => undefined, startedEarly: true};
  }
  return {play: () => activate(page, profile, quick)};
}

export async function openLive(page, profile) {
  // TV: üst sekmelerde "Canlı TV"; masaüstü/telefon: üst menüde "Canlı Maç İzle" (canlı sayfa).
  const nav = page.getByRole('button', {name: /^Canlı (TV|Maç İzle)$/}).first();
  await activate(page, profile, nav);
  const cards = page.getByRole('button', {name: / canlı izle$/});
  const all = page.getByRole('button', {name: /^Tümü \(\d+\)$/});
  await cards.or(all).first().waitFor({state: 'attached', timeout: TIMEOUT});
  // Masaüstü sayfası "Canlı Maç İzle" süzgeciyle açılır; tüm kanallara geç.
  if (!(await cards.count()) && (await all.count())) await activate(page, profile, all.first());
  const first = cards.first();
  await first.waitFor({state: 'attached', timeout: TIMEOUT});
  return {play: () => activate(page, profile, first)};
}

export async function channelNext(page) {
  // Player.tsx: ChannelDown / PageDown → sonraki kanal (kumandanın CH tuşu; klavyede PageDown).
  await page.keyboard.press('PageDown');
}

/** Oynatıcıda gecikmesi ölçülecek eylemler. TV/masaüstü: tuşlar; telefon: ekrana dokunma. */
export function inputActions(profile) {
  if (profile.input === 'touch') {
    const tap = {
      label: 'tap',
      run: async page => {
        const vp = page.viewportSize();
        await page.touchscreen.tap(Math.round(vp.width / 2), Math.round(vp.height / 2));
      },
    };
    return Array.from({length: 12}, () => tap);
  }
  const key = k => ({label: k, run: page => page.keyboard.press(k)});
  // Enter çiftler hâlinde: TV'de oynat/duraklat, ikincisi geri alır.
  const cycle = [key('ArrowRight'), key('ArrowLeft'), key('Enter'), key('Enter')];
  return Array.from({length: 5}, () => cycle).flat();
}

export async function closePlayer(page) {
  await page.keyboard.press('Escape');
}
