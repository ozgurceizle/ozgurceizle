/**
 * Uyumlu çekirdeğin stil üreticisi. Derlenmiş her stil dosyasının eski motorların
 * (Chrome 80–122, eski Android WebView) anlayacağı bir kopyasını çıkarır; bu kopya yalnız
 * o motorlarda yüklenir (bkz. web/src/eski/motor.ts), güncel motorların dosyası değişmez.
 *
 * - @layer: katman sırası seçici ağırlığına çevrilir
 * - @scope, :is(), :where(), çok seçicili :not(): düz seçicilere açılır
 * - light-dark(): html'deki data-theme'e bağlı iki değişkenle seçilir
 * - oklch(), color-mix(), inset, mantıksal kısayollar, dvh, cqi: eski karşılıkları
 * - anchor(): web/src/eski/katman.ts'in okuduğu işaretlere çevrilir
 * - aspect-ratio: web/src/eski/bosluk.ts'in okuduğu --ec-oran işareti eklenir
 */
import postcss, {type AtRule, type ChildNode, type Container, type Declaration, type Rule} from 'postcss';
import selectorParser from 'postcss-selector-parser';

type Compound = selectorParser.Node[];
/** Birleştiriciler ve aralarındaki parçalar: `a > b` → [{c:'', n:[a]}, {c:'>', n:[b]}] */
type Part = {c: string; n: Compound};
type Complex = Part[];

const PSEUDO_ELEMENT = /^::|^:(before|after|first-line|first-letter)$/;
/** Uygulamanın kökünde data-theme hep yazılıdır; yazılmadığı durumun ve iç içe temanın kuralları gereksiz. */
const UNUSED_THEME_BRANCH = /data-astryx-scheme|data-astryx-media-|:is\(\[data-theme="?light"?\],\s*\[data-theme="?dark"?\]\)|\[data-astryx-media="?(dark|light)"?\] \[data-astryx-media/;
/** Katmanlardaki en yüksek ağırlık 12 kimlik; tema onu, uygulamanın kendi stilleri temayı geçer. */
const WEIGHT: Record<string, number> = {reset: 0, 'astryx-base': 0, 'astryx-theme': 13, '': 14};
const MAX_BRANCHES = 48;

function toComplex(selector: selectorParser.Selector): Complex {
  const parts: Complex = [{c: '', n: []}];
  for (const node of selector.nodes) {
    if (node.type === 'combinator') parts.push({c: node.value.trim() || ' ', n: []});
    else if (node.type !== 'comment') parts[parts.length - 1].n.push(node);
  }
  return parts;
}

const text = (node: selectorParser.Node) => String(node).trim();

function printCompound(nodes: Compound): string {
  const tag = nodes.filter(n => n.type === 'tag' || n.type === 'universal');
  const rest = nodes.filter(n => n.type !== 'tag' && n.type !== 'universal');
  const elements = rest.filter(n => n.type === 'pseudo' && PSEUDO_ELEMENT.test(n.value));
  const named = tag.filter(n => n.type === 'tag');
  const plain = rest.filter(n => !elements.includes(n)).map(text).join('');
  const head = named.length ? text(named[0]) : plain ? '' : tag.length ? '*' : '';
  // Öğeden sonra gelen durum (::-webkit-…:hover) yerinde kalsın diye öğeler en sona yazılır.
  return head + plain + elements.map(text).join('');
}

function print(complex: Complex): string {
  return complex.map((part, i) => (i ? (part.c === ' ' ? ' ' : part.c) : part.c.trim()) + printCompound(part.n)).join('');
}

/** `:not(...)` içindeki parçayı eski motorun anladığı tek tek koşullara böler; olmuyorsa null. */
function negate(node: selectorParser.Pseudo): Compound[] | null {
  let branches: Compound[] = [[]];
  for (const inner of node.nodes) {
    const complex = toComplex(inner);
    if (complex.length !== 1) return null;
    const options: Compound[] = [];
    for (const simple of complex[0].n) {
      if (simple.type === 'universal') continue;
      if (simple.type === 'pseudo' && simple.value === ':not' && simple.nodes.length === 1) {
        const back = toComplex(simple.nodes[0]);
        if (back.length !== 1) return null;
        options.push(back[0].n);
      } else if (simple.type === 'pseudo' && /^:(is|where|has|not)$/.test(simple.value)) {
        return null;
      } else options.push([selectorParser.pseudo({value: `:not(${text(simple)})`} as never)]);
    }
    if (!options.length) return null;
    branches = branches.flatMap(done => options.map(option => [...done, ...option]));
    if (branches.length > MAX_BRANCHES) return null;
  }
  return branches;
}

/** Seçiciyi :is / :where / çoklu :not içermeyen eşdeğerlerine açar. Açılamıyorsa null. */
function flatten(complex: Complex): Complex[] | null {
  for (let at = 0; at < complex.length; at++) {
    const part = complex[at];
    for (let i = 0; i < part.n.length; i++) {
      const node = part.n[i];
      if (node.type !== 'pseudo') continue;
      const rest = [...part.n.slice(0, i), ...part.n.slice(i + 1)];
      if (node.value === ':not') {
        const single = node.nodes.length === 1 ? toComplex(node.nodes[0]) : null;
        if (single?.length === 1 && single[0].n.length === 1 && single[0].n[0].type !== 'pseudo') continue;
        if (single?.length === 1 && single[0].n.length === 1 && single[0].n[0].type === 'pseudo'
          && !/^:(is|where|has|not)$/.test(single[0].n[0].value)) continue;
        const branches = negate(node);
        if (!branches) return null;
        return flattenAll(branches.map(extra => complex.map((p, k) => (k === at ? {c: p.c, n: [...rest, ...extra]} : p))));
      }
      if (node.value !== ':is' && node.value !== ':where') continue;
      const out: Complex[] = [];
      for (const inner of node.nodes) {
        const alt = toComplex(inner);
        const last = alt[alt.length - 1];
        const merged: Part = {c: part.c, n: [...rest, ...last.n]};
        const before = complex.slice(0, at);
        const after = complex.slice(at + 1);
        if (alt.length === 1) out.push([...before, merged, ...after]);
        else if (last.c === ' ' && alt.length > 1 && before.length) {
          // P C:is(X *) → hem P hem X atası; X daha dışta varsayılır.
          out.push([...alt.slice(0, -1), {c: ' ', n: before[0].n}, ...before.slice(1), merged, ...after]);
        } else {
          const lead = alt.slice(0, -1);
          out.push([...before, {...lead[0], c: before.length ? part.c : lead[0].c}, ...lead.slice(1), {c: last.c, n: merged.n}, ...after]);
        }
      }
      return flattenAll(out);
    }
  }
  return [complex];
}

function flattenAll(list: Complex[]): Complex[] | null {
  const out: Complex[] = [];
  for (const item of list) {
    const flat = flatten(item);
    if (!flat) return null;
    out.push(...flat);
    if (out.length > MAX_BRANCHES) return null;
  }
  return out;
}

const parse = (selector: string) => selectorParser().astSync(selector).nodes.map(toComplex);

/** Bir kural seçicisini eski motora çevirir. `weight`: katman sırasını taşıyan kimlik sayısı. */
export function lowerSelector(selector: string, scope: string | null, weight: number): string[] {
  const out: string[] = [];
  const boost = ':not(#\\#)'.repeat(weight);
  for (const one of selectorParser().astSync(selector).nodes) {
    let source = String(one).trim();
    if (scope) {
      source = source.replace(/:where\(:not\(:scope \[data-astryx-media\] \*\)\)/g, '');
      if (UNUSED_THEME_BRANCH.test(source)) continue;
    }
    source = source.replace(/:popover-open/g, '[data-ec-acik]');
    for (const complex of parse(source)) {
      const flat = flatten(complex);
      for (const item of flat ?? [complex]) {
        let printed: Complex = item;
        if (scope) {
          const hasScope = /:scope\b/.test(print(item));
          if (hasScope) printed = parse(print(item).replace(/:scope\b/g, scope))[0];
          else printed = [...parse(scope)[0], {...item[0], c: ' '}, ...item.slice(1)];
        }
        if (boost) {
          const last = printed[printed.length - 1];
          printed = [...printed.slice(0, -1), {c: last.c, n: [...last.n, selectorParser.pseudo({value: boost} as never)]}];
        }
        out.push(print(printed));
      }
    }
  }
  return [...new Set(out)];
}

/** Adı verilen işlev çağrılarını, iç içe olanlar dahil, sırayla çevirir. */
export function replaceCall(value: string, name: string, make: (args: string[]) => string): string {
  const open = `${name}(`;
  let from = 0;
  for (;;) {
    const start = value.indexOf(open, from);
    if (start < 0) return value;
    if (start > 0 && /[\w-]/.test(value[start - 1])) {
      from = start + open.length;
      continue;
    }
    let depth = 1;
    let end = start + open.length;
    const args: string[] = [];
    let last = end;
    for (; end < value.length && depth; end++) {
      const ch = value[end];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if ((ch === ',' && depth === 1) || (ch === ')' && depth === 0)) {
        args.push(value.slice(last, end).trim());
        last = end + 1;
      }
    }
    const made = make(args);
    value = value.slice(0, start) + made + value.slice(end);
    // Çıktı aynı adı içerebilir (iç içe çağrı): baştan taranır ama sonsuza gitmez, her tur bir çağrı eksilir.
    from = start;
  }
}

const round = (n: number, digits = 0) => Number(n.toFixed(digits));

export function oklchToRgb(body: string): string {
  const [color, alpha] = body.split('/').map(s => s.trim());
  const [l, c, h] = color.split(/\s+/);
  const number = (s: string, whole = 1) => (s === 'none' ? 0 : s.endsWith('%') ? (parseFloat(s) / 100) * whole : parseFloat(s));
  const L = number(l);
  const C = number(c, 0.4);
  const H = (number(h) * Math.PI) / 180;
  const a = C * Math.cos(H);
  const b = C * Math.sin(H);
  const x = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const y = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const z = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
    -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
    -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
  ].map(v => {
    const s = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.min(255, Math.max(0, Math.round(s * 255)));
  });
  return `rgba(${rgb.join(',')},${alpha ? round(number(alpha), 3) : 1})`;
}

function mix(args: string[]): string {
  const split = (s: string) => {
    const m = /\s+([\d.]+)%$/.exec(s);
    return {color: m ? s.slice(0, m.index).trim() : s, share: m ? Number(m[1]) : null};
  };
  const a = split(args[1] ?? '');
  const b = split(args[2] ?? '');
  const share = a.share ?? (b.share === null ? 50 : 100 - b.share);
  if (b.color !== 'transparent') return share >= 50 ? a.color : b.color;
  if (share >= 50) return a.color;
  // Değişkenin saydamı hesaplanamaz: aynı yoğunlukta nötr bir ton koyulur.
  return `rgba(128,128,128,${round(share / 100, 3)})`;
}

const SIDES: Record<string, 't' | 'b' | 's' | 'e'> = {
  top: 't', bottom: 'b', 'inset-block-start': 't', 'inset-block-end': 'b',
  left: 's', right: 'e', 'inset-inline-start': 's', 'inset-inline-end': 'e',
};
const VIEWPORT: Record<string, string> = {dvh: 'vh', svh: 'vh', lvh: 'vh', dvw: 'vw', vi: 'vw', vb: 'vh', svw: 'vw', lvw: 'vw', cqi: 'vw', cqw: 'vw', cqh: 'vh'};
const UNITS = /(\d)(dvh|svh|lvh|dvw|svw|lvw|vi|vb|cqi|cqw|cqh)\b/g;

function splitSpaces(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let word = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ' ' && depth === 0) {
      if (word) out.push(word);
      word = '';
    } else word += ch;
  }
  if (word) out.push(word);
  return out;
}

function lowerDeclaration(decl: Declaration) {
  let {value} = decl;
  const {prop} = decl;
  // Pencere arkası (::backdrop) Chrome 122'ye kadar değişkenleri miras almaz.
  if (/::backdrop/.test((decl.parent as Rule).selector ?? '') && /^background/.test(prop) && value.includes('var(')) {
    decl.value = 'rgba(0,0,0,.7)';
    return;
  }
  if (value.includes('anchor(')) {
    const side = SIDES[prop];
    const where = /anchor\((inside|outside)\)/.exec(value)?.[1];
    if (side && where) decl.replaceWith(postcss.decl({prop: `--ec-${side}`, value: where === 'inside' ? 'ic' : 'dis'}));
    else decl.remove();
    return;
  }
  if (value.includes('anchor-size(')) {
    value = replaceCall(value, 'anchor-size', args => `var(--ec-${/height/.test(args[0]) ? 'h' : 'w'},0px)`);
  }
  value = replaceCall(value, 'light-dark', ([light, dark]) => `var(--ec-a,${light})var(--ec-k,${dark})`);
  value = replaceCall(value, 'oklch', args => oklchToRgb(args.join(',')));
  value = replaceCall(value, 'color-mix', mix);
  if (UNITS.test(value)) {
    const old = value.replace(UNITS, (_, digit: string, unit: string) => digit + VIEWPORT[unit]);
    UNITS.lastIndex = 0;
    // Değişken içeren değer ancak çizimde geçersiz sayılır, üstteki yedek kullanılmaz: doğrudan değişir.
    if (value.includes('var(') || prop.startsWith('--')) value = old;
    else decl.cloneBefore({value: old});
  }
  decl.value = value;
  if (prop === 'color-scheme') {
    const light = value.trim() === 'light';
    decl.after(postcss.decl({prop: '--ec-a', value: light ? 'initial' : ' '}));
    decl.after(postcss.decl({prop: '--ec-k', value: light ? ' ' : 'initial'}));
    return;
  }
  const box = /^(inset|padding-inline|padding-block|margin-inline|margin-block|inset-inline|inset-block)$/.exec(prop)?.[1];
  if (box) {
    const v = splitSpaces(value);
    const important = decl.important;
    const sides = box === 'inset' ? ['top', 'right', 'bottom', 'left']
      : box === 'inset-inline' ? ['left', 'right']
        : box === 'inset-block' ? ['top', 'bottom']
          : box.endsWith('-block') ? [`${box.split('-')[0]}-top`, `${box.split('-')[0]}-bottom`]
            : [`${box}-start`, `${box}-end`];
    const pick = (i: number) => v[i] ?? v[i - 2] ?? v[0];
    decl.replaceWith(...sides.map((side, i) => postcss.decl({prop: side, value: pick(i), important})));
    return;
  }
  const physical = ({
    'inset-inline-start': 'left', 'inset-inline-end': 'right', 'inset-block-start': 'top', 'inset-block-end': 'bottom',
  } as Record<string, string>)[prop];
  if (physical) decl.prop = physical;
}

const isKeyframes = (node: Container | undefined) => node?.type === 'atrule' && /keyframes$/.test((node as unknown as AtRule).name);
const readDecl = (rule: Rule, prop: string) => {
  let found: string | undefined;
  rule.each(n => {
    if (n.type === 'decl' && n.prop === prop) found = n.value;
  });
  return found;
};

export function lowerCss(css: string): string {
  const root = postcss.parse(css);
  root.walkAtRules(at => {
    if (at.name === 'property' || at.name === 'starting-style' || at.name === 'view-transition') at.remove();
    else if (at.name === 'media') {
      at.params = at.params
        .replace(/\(width\s*<=\s*([\d.]+)px\)/g, '(max-width:$1px)')
        .replace(/\(width\s*<\s*([\d.]+)px\)/g, (_, n: string) => `(max-width:${Number(n) - 0.02}px)`)
        .replace(/\(width\s*>=\s*([\d.]+)px\)/g, '(min-width:$1px)')
        .replace(/\(width\s*>\s*([\d.]+)px\)/g, (_, n: string) => `(min-width:${Number(n) + 0.02}px)`)
        .replace(/\)and /g, ') and ');
    }
  });

  const visit = (container: Container, layer: string, scope: string | null) => {
    for (const node of [...(container.nodes ?? [])] as ChildNode[]) {
      if (node.type === 'atrule') {
        if (node.name === 'layer') {
          if (!node.nodes) node.remove();
          else {
            visit(node, node.params.trim(), scope);
            node.replaceWith(node.nodes);
          }
        } else if (node.name === 'scope') {
          visit(node, layer, /^\(\s*(.+?)\s*\)(?:\s+to\b|$)/.exec(node.params)?.[1] ?? null);
          node.replaceWith(node.nodes ?? []);
        } else if (node.nodes && !/keyframes$|font-face|page|counter-style/.test(node.name)) visit(node, layer, scope);
        continue;
      }
      if (node.type !== 'rule' || isKeyframes(node.parent as Container)) continue;
      const selectors = lowerSelector(node.selector, scope, WEIGHT[layer] ?? 0);
      if (!selectors.length) {
        node.remove();
        continue;
      }
      // Chrome 87 ve öncesinde aspect-ratio yok: yüksekliği web/src/eski/bosluk.ts bu işareti okuyup verir.
      const ratio = readDecl(node, 'aspect-ratio');
      const sides = /^([\d.]+)(?:\s*\/\s*([\d.]+))?$/.exec(ratio ?? '');
      if (sides) node.append({prop: '--ec-oran', value: String(round(Number(sides[2] ?? 1) / Number(sides[1]), 4))});
      // Bileşen oranı değişkenle veriyorsa değer ancak sayfada bellidir: "1 / en-boy".
      else if (ratio && /^var\([^()]*\)$/.test(ratio)) node.append({prop: '--ec-oran', value: `1 / ${ratio}`});
      const translate = readDecl(node, 'translate');
      const extra: ChildNode[] = [];
      if (translate && translate !== 'none' && !readDecl(node, 'transform')) {
        const v = splitSpaces(translate);
        const only = postcss.atRule({name: 'supports', params: 'not (translate:none)'});
        only.append(postcss.rule({selectors}).append({prop: 'transform', value: `translate(${v[0]},${v[1] ?? '0'})`}));
        extra.push(only);
      }
      // Eski motor listede tanımadığı tek seçici görünce bütün kuralı atar: şüpheliler ayrı yazılır.
      const risky = selectors.filter(s => /:(has|is|where|not)\([^)]*[\s,>~+:]|:has\(|::(?!before|after|placeholder|selection)/.test(s.replaceAll(':not(#\\#)', '')));
      const safe = selectors.filter(s => !risky.includes(s));
      const groups = [safe, ...risky.map(s => [s])].filter(g => g.length);
      node.after(extra);
      groups.slice(1).reverse().forEach(g => node.cloneAfter({selectors: g}));
      node.selectors = groups[0];
    }
  };
  visit(root, '', null);
  root.walkDecls(lowerDeclaration);
  root.walkRules(rule => { if (!rule.nodes.length) rule.remove(); });
  return root.toString();
}
