import {describe, expect, it} from 'vitest';
import {isNewer, noteLines, pickApk} from './updateCore';

const asset = (name: string) => ({name, url: 'https://x/' + name, size: 1});

describe('updateCore', () => {
  it('sürümleri sayı olarak karşılaştırır', () => {
    expect(isNewer('v3.0.10', '3.0.9')).toBe(true);
    expect(isNewer('3.0.1', '3.0.1')).toBe(false);
    expect(isNewer('2.9.0', '3.0.0')).toBe(false);
  });
  it('cihazın işlemcisine uygun APK, yoksa evrensel olan', () => {
    const list = [asset('Ozgurceizle-Android-universal-v3.0.1.apk'), asset('Ozgurceizle-Android-arm64-v3.0.1.apk'), asset('a.exe')];
    expect(pickApk(list, 'arm64-v8a')?.name).toContain('arm64');
    expect(pickApk(list, 'armeabi-v7a')?.name).toContain('universal');
    expect(pickApk([asset('a.exe')], 'arm64-v8a')).toBeUndefined();
  });
  it('notlardan düz maddeler çıkarır', () => {
    expect(noteLines('## Yeni\n![g](https://a/b.png)\n- **TV**: [ekran](https://x) yenilendi\n* `ikinci`\n- ![yalnız](x)'))
      .toEqual(['TV: ekran yenilendi', 'ikinci']);
    expect(noteLines('Küçük düzeltmeler.')).toEqual(['Küçük düzeltmeler.']);
  });
});
