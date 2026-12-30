import {describe, expect, it} from 'vitest';
import {lowerCss, lowerSelector, oklchToRgb, replaceCall} from '../../../scripts/eski/css';

const ids = (n: number) => ':not(#\\#)'.repeat(n);

describe('eski motor stilleri', () => {
  it('iç içe seçicileri düz seçicilere açar', () => {
    expect(lowerSelector(':where(h1,h2)', null, 0)).toEqual(['h1', 'h2']);
    expect(lowerSelector('.a>:is(img,video)', null, 0)).toEqual(['.a>img', '.a>video']);
    expect(lowerSelector('.x:is([dir=rtl] *)', null, 0)).toEqual(['[dir=rtl] .x']);
    expect(lowerSelector('.x:not(:disabled,[a=b])', null, 0)).toEqual(['.x:not(:disabled):not([a=b])']);
    expect(lowerSelector('.x:not([a]:not([b]))', null, 0)).toEqual(['.x:not([a])', '.x[b]']);
    expect(lowerSelector('.x:where(.b~*):before', null, 0)).toEqual(['.b~.x:before']);
  });

  it('katman sırasını ağırlığa çevirir: temel < tema < uygulama', () => {
    const css = lowerCss('@layer reset,astryx-base,astryx-theme;@layer astryx-base{.a{color:red}}@layer astryx-theme{.a{color:blue}}.a{color:green}');
    expect(css).not.toContain('@layer');
    expect(css).toContain('.a{color:red}');
    expect(css).toContain(`.a${ids(13)}{color:blue}`);
    expect(css).toContain(`.a${ids(14)}{color:green}`);
  });

  it('@scope kökünü seçiciye yazar', () => {
    const css = lowerCss('@scope ([data-t="x"]) to ([data-t]){:scope{color:red}:where(p){color:blue}}');
    expect(css).toContain('[data-t="x"]' + ids(14) + '{color:red}');
    expect(css).toContain('[data-t="x"] p' + ids(14));
  });

  it('light-dark renklerini tema değişkenlerine bağlar', () => {
    const css = lowerCss('html[data-theme=dark]{color-scheme:dark}.a{color:light-dark(rgba(1,2,3,.4),#fff)}');
    expect(css).toContain('color:var(--ec-a,rgba(1,2,3,.4))var(--ec-k,#fff)');
    expect(css).toMatch(/color-scheme:dark;--ec-k:initial;--ec-a: /);
  });

  it('renk ve birimlerin eski karşılığını yazar', () => {
    expect(oklchToRgb('1 0 0')).toBe('rgba(255,255,255,1)');
    expect(oklchToRgb('0 0 0 / 25%')).toBe('rgba(0,0,0,0.25)');
    expect(oklchToRgb('0.628 0.2577 29.23')).toMatch(/^rgba\(25[45],\d,\d,1\)$/);
    const css = lowerCss('.a{height:100dvh;width:min(var(--x),50dvw);inset:0 auto;padding-inline:4px 8px;color:color-mix(in srgb,red 20%,transparent)}');
    expect(css).toContain('height:100vh;height:100dvh');
    expect(css).toContain('width:min(var(--x),50vw)');
    expect(css).toContain('top:0;right:auto;bottom:0;left:auto');
    expect(css).toContain('padding-inline-start:4px;padding-inline-end:8px');
    expect(css).toContain('color:rgba(128,128,128,0.2)');
  });

  it('çapayı ve en-boy oranını işarete çevirir', () => {
    expect(lowerCss('.a{top:calc(anchor(outside) - 2px)}')).toMatch(/--ec-t: ?dis/);
    expect(lowerCss('.a{aspect-ratio:2 / 3}')).toMatch(/--ec-oran: ?1\.5/);
    expect(lowerCss('.a{aspect-ratio:var(--x)}')).toMatch(/--ec-oran: ?1 \/ var\(--x\)/);
  });

  it('iç içe çağrıları tamamlar', () => {
    expect(replaceCall('f(f(1),2)', 'f', args => args.join('+'))).toBe('1+2');
  });
});
