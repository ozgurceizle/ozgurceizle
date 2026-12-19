import {afterEach, expect, it, vi} from 'vitest';
import {AudioGraph} from './audioGraph';
import {WebGlUpscaler} from './upscaler';

afterEach(() => vi.unstubAllGlobals());

it('ses zinciri kurulamazsa bağlamı kapatır ve videoyu bağlamaz', () => {
  const close = vi.fn().mockResolvedValue(undefined);
  const bind = vi.fn();
  vi.stubGlobal('AudioContext', class {
    close = close;
    createMediaElementSource = bind;
    createAnalyser() { throw new Error('unavailable'); }
  });
  expect(() => new AudioGraph(document.createElement('video'))).toThrow('unavailable');
  expect(close).toHaveBeenCalledOnce();
  expect(bind).not.toHaveBeenCalled();
});

it('eski WebView duraklatıldığında çizim döngüsü uyur ve yalnız bir kez uyanır', () => {
  const request = vi.fn((_cb: FrameRequestCallback) => 12);
  const cancel = vi.fn();
  vi.stubGlobal('requestAnimationFrame', request);
  vi.stubGlobal('cancelAnimationFrame', cancel);
  const video = document.createElement('video');
  Object.defineProperty(video, 'requestVideoFrameCallback', {value: undefined});
  const canvas = document.createElement('canvas');
  const gl = new Proxy({}, {get: (_, key) => {
    if (key === 'getExtension') return () => null;
    if (key === 'isContextLost') return () => false;
    return () => true;
  }});
  Object.defineProperty(canvas, 'getContext', {value: () => gl});
  const upscaler = new WebGlUpscaler(video, canvas);
  request.mock.calls[0][0](0);
  expect(request).toHaveBeenCalledOnce();
  video.dispatchEvent(new Event('playing'));
  video.dispatchEvent(new Event('playing'));
  expect(request).toHaveBeenCalledTimes(2);
  upscaler.destroy();
  video.dispatchEvent(new Event('playing'));
  expect(request).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledWith(12);
});
