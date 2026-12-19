import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

/** Tauri pencere API'si: her çağrı kaydedilir, değerler testten ayarlanır. */
const tauri = vi.hoisted(() => {
  const calls: Array<[string, unknown]> = [];
  const state = {
    isTauri: true,
    fullscreen: false,
    maximized: false,
    alwaysOnTop: false,
    size: {width: 1280, height: 720},
    pos: {x: 100, y: 50},
    scale: 1,
    monitor: null as null | {position: {x: number; y: number}; size: {width: number; height: number}},
  };
  const record = (name: string) => (arg?: unknown) => {
    calls.push([name, arg]);
    return Promise.resolve();
  };
  const win = {
    isFullscreen: () => Promise.resolve(state.fullscreen),
    isMaximized: () => Promise.resolve(state.maximized),
    isAlwaysOnTop: () => Promise.resolve(state.alwaysOnTop),
    innerSize: () => Promise.resolve(state.size),
    outerPosition: () => Promise.resolve(state.pos),
    scaleFactor: () => Promise.resolve(state.scale),
    setFullscreen: record('setFullscreen'),
    unmaximize: record('unmaximize'),
    maximize: record('maximize'),
    setMinSize: record('setMinSize'),
    setSize: record('setSize'),
    setPosition: record('setPosition'),
    setAlwaysOnTop: record('setAlwaysOnTop'),
    onMoved: () => Promise.resolve(() => {}),
    onResized: () => Promise.resolve(() => {}),
  };
  return {calls, state, win};
});

vi.mock('@tauri-apps/api/core', () => ({isTauri: () => tauri.state.isTauri}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => tauri.win,
  currentMonitor: () => Promise.resolve(tauri.state.monitor),
}));
vi.mock('../tv', () => ({isAndroid: false}));

import {
  MINI_PLAYER_STORAGE_KEY,
  enterMiniPlayer,
  exitMiniPlayer,
  readMiniPlayerPrefs,
  saveCurrentMiniBounds,
  writeMiniPlayerPrefs,
} from './miniPlayer';

const DEFAULTS = {width: 480, height: 270, corner: 'bottom-right'};

function store(value: unknown) {
  window.localStorage.setItem(MINI_PLAYER_STORAGE_KEY, typeof value === 'string' ? value : JSON.stringify(value));
}

function call(name: string) {
  return tauri.calls.filter(([n]) => n === name).map(([, arg]) => arg as Record<string, number>);
}

beforeEach(() => {
  window.localStorage.clear();
  tauri.calls.length = 0;
  Object.assign(tauri.state, {
    isTauri: true,
    fullscreen: false,
    maximized: false,
    alwaysOnTop: false,
    size: {width: 1280, height: 720},
    pos: {x: 100, y: 50},
    scale: 1,
    monitor: null,
  });
});

afterEach(() => {
  window.localStorage.clear();
});

describe('readMiniPlayerPrefs', () => {
  it('kayıt yoksa varsayılanlar döner', () => {
    expect(readMiniPlayerPrefs()).toMatchObject(DEFAULTS);
    expect(readMiniPlayerPrefs().x).toBeUndefined();
  });

  it('bozuk JSON varsayılana düşer, hata fırlatmaz', () => {
    store('{bozuk: veri');
    expect(readMiniPlayerPrefs()).toMatchObject(DEFAULTS);
    store('null');
    expect(readMiniPlayerPrefs()).toMatchObject(DEFAULTS);
  });

  it('boyut sınırlara kırpılır ve yuvarlanır', () => {
    store({width: 5000, height: 10, corner: 'top-left'});
    expect(readMiniPlayerPrefs()).toMatchObject({width: 960, height: 180, corner: 'top-left'});
    store({width: 320.6, height: 600.4});
    expect(readMiniPlayerPrefs()).toMatchObject({width: 321, height: 600});
  });

  it('sayı olmayan ya da sonsuz değerler ve geçersiz köşe yok sayılır', () => {
    store({width: '640', height: null, x: 'sol', y: 12.7, corner: 'orta-üst'});
    const prefs = readMiniPlayerPrefs();
    expect(prefs).toMatchObject(DEFAULTS);
    expect(prefs.x).toBeUndefined();
    expect(prefs.y).toBe(13);
  });

  it('yazılan tercih aynen geri okunur; negatif konum korunur (ikinci ekran)', () => {
    writeMiniPlayerPrefs({width: 640, height: 360, x: -1920, y: 40, corner: 'top-right'});
    expect(readMiniPlayerPrefs()).toEqual({width: 640, height: 360, x: -1920, y: 40, corner: 'top-right'});
  });
});

describe('Tauri dışında', () => {
  it('tarayıcıda giriş null döner, pencereye dokunulmaz', async () => {
    tauri.state.isTauri = false;
    expect(await enterMiniPlayer()).toBeNull();
    await saveCurrentMiniBounds();
    expect(tauri.calls).toEqual([]);
    expect(window.localStorage.getItem(MINI_PLAYER_STORAGE_KEY)).toBeNull();
  });
});

describe('enterMiniPlayer', () => {
  it('önceki durumu döndürür, tam ekran/büyütmeyi kapatır ve her zaman üstte yapar', async () => {
    Object.assign(tauri.state, {fullscreen: true, maximized: true, alwaysOnTop: false});
    const snapshot = await enterMiniPlayer();
    expect(snapshot).toEqual({width: 1280, height: 720, x: 100, y: 50, maximized: true, fullscreen: true, alwaysOnTop: false});
    expect(call('setFullscreen')).toEqual([false]);
    expect(call('unmaximize')).toHaveLength(1);
    expect(call('setSize')[0]).toMatchObject({width: 480, height: 270});
    expect(call('setAlwaysOnTop')).toEqual([true]);
    // Monitör bilinmiyor ve kayıtlı konum yok: konuma dokunulmaz.
    expect(call('setPosition')).toEqual([]);
  });

  it('kayıtlı köşeye kenar boşluğuyla yerleşir (ölçek 2)', async () => {
    tauri.state.scale = 2;
    tauri.state.monitor = {position: {x: 0, y: 0}, size: {width: 3840, height: 2160}};
    writeMiniPlayerPrefs({width: 480, height: 270, corner: 'bottom-right'});
    await enterMiniPlayer();
    // 3840 - 960 - 48 = 2832; 2160 - 540 - 48 = 1572
    expect(call('setPosition')[0]).toMatchObject({x: 2832, y: 1572});
  });

  it('ekran dışında kalmış kayıtlı konum monitöre kırpılır', async () => {
    tauri.state.monitor = {position: {x: 0, y: 0}, size: {width: 1920, height: 1080}};
    writeMiniPlayerPrefs({width: 480, height: 270, x: 5000, y: -300, corner: 'top-left'});
    await enterMiniPlayer();
    expect(call('setPosition')[0]).toMatchObject({x: 1440, y: 0});
  });
});

describe('exitMiniPlayer', () => {
  it('büyütülmüş pencereyi yeniden büyütür ve tam ekranı geri getirir', async () => {
    tauri.state.size = {width: 640, height: 360};
    tauri.state.pos = {x: 10, y: 20};
    await exitMiniPlayer({width: 1280, height: 720, x: 0, y: 0, maximized: true, fullscreen: true, alwaysOnTop: false});
    expect(call('setAlwaysOnTop')).toEqual([false]);
    expect(call('maximize')).toHaveLength(1);
    expect(call('setSize')).toEqual([]);
    expect(call('setFullscreen')).toEqual([true]);
    // Mini pencerenin son boyutu/konumu hatırlanır.
    expect(readMiniPlayerPrefs()).toMatchObject({width: 640, height: 360, x: 10, y: 20});
  });

  it('restoreFullscreen=false iken tam ekrana dönülmez; boyut ve konum geri yüklenir', async () => {
    await exitMiniPlayer({width: 1280, height: 720, x: 7, y: 8, maximized: false, fullscreen: true, alwaysOnTop: true}, false);
    expect(call('setFullscreen')).toEqual([]);
    expect(call('setSize')[0]).toMatchObject({width: 1280, height: 720});
    expect(call('setPosition')[0]).toMatchObject({x: 7, y: 8});
    expect(call('setAlwaysOnTop')).toEqual([true]);
  });

  it('kaydedilen boyut sınırlara kırpılır, ölçek 0 ise 1 kabul edilir', async () => {
    tauri.state.scale = 0;
    tauri.state.size = {width: 100, height: 5000};
    await saveCurrentMiniBounds();
    expect(readMiniPlayerPrefs()).toMatchObject({width: 320, height: 600});
  });
});
