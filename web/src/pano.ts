/** Metni panoya yazar. `http://` sayfasında `navigator.clipboard` yoktur; orada eski kopyalama komutu kullanılır. */
export async function panoyaYaz(metin: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(metin);
      return true;
    } catch {
      /* izin verilmedi: eski yol denenir */
    }
  }
  const odak = document.activeElement;
  const alan = document.createElement('textarea');
  alan.value = metin;
  alan.readOnly = true;
  // Görünmez ama seçilebilir; 16px'ten küçük yazıda iOS sayfayı yakınlaştırır.
  alan.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;font-size:16px';
  // Açık pencerenin dışındaki öğeler odak alamaz.
  const pencereler = document.querySelectorAll('dialog[open]');
  (pencereler[pencereler.length - 1] ?? document.body).append(alan);
  try {
    alan.focus({preventScroll: true});
    alan.setSelectionRange(0, metin.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    alan.remove();
    if (odak instanceof HTMLElement) odak.focus({preventScroll: true});
  }
}
