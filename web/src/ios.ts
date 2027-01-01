/**
 * iPhone, iPad ya da iPod tarayıcısı mı? Hepsi aynı motoru (WebKit) kullanır. iPadOS kendini Mac diye tanıtır;
 * Mac'lerde dokunmatik ekran olmadığından dokunma noktası ele verir.
 */
export const isIos = typeof navigator !== 'undefined'
  && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
