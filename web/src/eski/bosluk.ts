/**
 * 2020 öncesi motorların yerleşim eksikleri, sayfa çizildikçe tamamlanır.
 *
 * `aspect-ratio` (Chrome 87 ve öncesi): `.eski.css` oranı `--ec-oran` olarak taşır; o kuralların
 * tuttuğu öğelere genişliğinden yükseklik verilir.
 *
 * Esnek kutuda `gap` bilmeyen motorlarda (Chrome 83 ve öncesi) aralıkları kenar boşluğuyla verir.
 * Boşluk ve düzen Astryx'te ayrı sınıflarda durduğu için CSS'ten değil, hesaplanan stilden okunur.
 */
type Side = 'marginTop' | 'marginLeft' | 'marginRight';
const isText = (node: Node | null) => node instanceof Text && !!node.data.trim();
/**
 * Bizim verdiğimiz boşluklar ve öğenin kendi değeri. Yeniden hesaplarken silinip okunmaz: öğenin
 * geçişi (transition) varsa tarayıcı bir süre eski değeri bildirir.
 */
const given = new WeakMap<HTMLElement, Partial<Record<Side, {value: string; own: number}>>>();

function takeBack(el: HTMLElement, keep: Set<Side>) {
  const mine = given.get(el);
  if (!mine) return;
  for (const side of Object.keys(mine) as Side[]) {
    if (keep.has(side)) continue;
    if (el.style[side] === mine[side]!.value) el.style[side] = '';
    delete mine[side];
  }
}

function push(el: HTMLElement, side: Side, amount: number, style: CSSStyleDeclaration, used: Set<Side>) {
  const mine = given.get(el) ?? {};
  const before = mine[side];
  const isOurs = !!before && (el.style[side] === before.value || !el.style[side]);
  const own = isOurs ? before.own : parseFloat(style[side]) || 0;
  // Kendi boşluğu olan ya da `auto` ile itilen öğeye dokunulmaz; eksi boşluk (kenara taşan şerit) korunur.
  if (own > 0 || (el.style[side] && !isOurs) || !amount) return;
  const value = `${own + amount}px`;
  used.add(side);
  if (el.style[side] !== value) el.style[side] = value;
  // Tarayıcının yazdığı biçim saklanır (0.5px / .5px), karşılaştırma tutsun.
  mine[side] = {value: el.style[side], own};
  given.set(el, mine);
}

type Child = [el: HTMLElement, style: CSSStyleDeclaration, used: Set<Side>];

function space(box: HTMLElement) {
  const style = getComputedStyle(box);
  if (!/flex/.test(style.display)) return;
  const row = parseFloat(style.rowGap) || 0;
  const column = parseFloat(style.columnGap) || 0;
  if (!row && !column) return;
  const isColumn = style.flexDirection.indexOf('column') === 0;
  const isWrapping = !isColumn && style.flexWrap !== 'nowrap';
  const children: Child[] = [];
  for (const child of Array.from(box.children) as HTMLElement[]) {
    if (!child.style) continue;
    const own = getComputedStyle(child);
    if (own.display !== 'none' && own.position !== 'absolute' && own.position !== 'fixed') children.push([child, own, new Set()]);
    else takeBack(child, new Set());
  }
  children.forEach(([child, own, used], i) => {
    if (i || isText(child.previousSibling)) push(child, isColumn ? 'marginTop' : 'marginLeft', isColumn ? row : column, own, used);
    // Düz yazıya boşluk verilemez, yanındaki simgeye verilir.
    if (!isColumn && isText(child.nextSibling)) push(child, 'marginRight', column, own, used);
  });
  if (isWrapping && box.offsetWidth) spaceLines(children, row);
  for (const [child, , used] of children) takeBack(child, used);
}

/** Alt satıra geçenler: satır başı kenara dayanır, satırların arası açılır. */
function spaceLines(children: Child[], row: number) {
  let isFirstLine = true;
  let previous = -Infinity;
  for (const [child, own, used] of children) {
    if (child.offsetLeft - (parseFloat(child.style.marginLeft) || 0) < previous + 1) {
      isFirstLine = false;
      const mine = given.get(child)?.marginLeft?.value;
      if (mine && child.style.marginLeft === mine) {
        const top = child.offsetTop;
        child.style.marginLeft = '';
        // Boşluksuz kalınca üst satıra sığdıysa yerinde kalsın: bitişik durmasından iyidir.
        if (child.offsetTop < top) child.style.marginLeft = mine;
      }
    }
    previous = child.offsetLeft;
    if (!isFirstLine) push(child, 'marginTop', row, own, used);
  }
}

/** `--ec-oran` taşıyan kuralların seçicileri. Miras kalan değere bakılmaz, yoksa içindekiler de boyutlanır. */
function ratioSelectors(): string {
  const found = new Set<string>();
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        if (rule.style.getPropertyValue('--ec-oran') && !/::?(before|after)\b/.test(rule.selectorText)) found.add(rule.selectorText);
      } else if ('cssRules' in rule && (!(rule instanceof CSSMediaRule) || window.matchMedia(rule.media.mediaText).matches)) {
        visit((rule as CSSGroupingRule).cssRules);
      }
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      visit(sheet.cssRules);
    } catch {
      // Başka kökenden gelen ya da henüz inmemiş dosya.
    }
  }
  return Array.from(found).join(',');
}

export function installLayout(missing: {gap: boolean; ratio: boolean}) {
  const waiting = new Set<HTMLElement>();
  let frame = 0;
  let ratios = missing.ratio ? ratioSelectors() : '';
  const fit = (el: HTMLElement) => {
    const [over, under = '1'] = getComputedStyle(el).getPropertyValue('--ec-oran').split('/');
    const share = parseFloat(over!) / parseFloat(under);
    if (el instanceof HTMLButtonElement) {
      // Simge düğmesinin yüksekliği bellidir, genişliği ondan çıkar.
      const width = Math.round(el.offsetHeight / share);
      if (width > el.offsetWidth) el.style.minWidth = `${width}px`;
      return;
    }
    // offsetWidth: büyüyen kartın dönüşümü ölçüyü bozmasın.
    const height = Math.round(el.offsetWidth * share);
    if (share && height && el.style.height !== `${height}px`) el.style.height = `${height}px`;
  };
  const sizes = missing.ratio ? new ResizeObserver(entries => entries.forEach(entry => fit(entry.target as HTMLElement))) : null;
  const seen = new WeakSet<Element>();
  const run = () => {
    frame = 0;
    const boxes = Array.from(waiting);
    waiting.clear();
    if (missing.gap) for (const box of boxes) if (box.isConnected) space(box);
    if (!sizes || !ratios) return;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(ratios))) {
      if (seen.has(el)) continue;
      seen.add(el);
      fit(el);
      sizes.observe(el);
    }
  };
  const add = (box: Node | null) => {
    if (box instanceof HTMLElement) waiting.add(box);
    if (!frame) frame = requestAnimationFrame(run);
  };
  const addTree = (node: Node) => {
    if (!(node instanceof HTMLElement)) return;
    add(node.parentElement);
    add(node);
    for (const inner of Array.from(node.querySelectorAll<HTMLElement>('*'))) if (inner.firstElementChild) add(inner);
  };
  new MutationObserver(records => {
    for (const record of records) {
      add(record.target);
      record.addedNodes.forEach(addTree);
    }
  }).observe(document.body, {childList: true, subtree: true});
  // Stil dosyası içerikten sonra inebilir; genişlik değişince de düzen değişir.
  const all = () => {
    if (missing.ratio) ratios = ratioSelectors();
    addTree(document.body);
  };
  document.addEventListener('load', event => { if (event.target instanceof HTMLLinkElement) all(); }, true);
  window.addEventListener('resize', all);
}
