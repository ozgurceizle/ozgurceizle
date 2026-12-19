import {cleanup, renderHook} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {usePlaybackWakeLock} from './usePlaybackWakeLock';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup() {
  const video = document.createElement('video');
  vi.spyOn(video, 'paused', 'get').mockReturnValue(false);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const release = vi.fn().mockResolvedValue(undefined);
  const request = vi.fn().mockResolvedValue({release});
  vi.stubGlobal('navigator', {wakeLock: {request}});
  const hook = renderHook(() => usePlaybackWakeLock(video));
  const emit = (event: string) => video.dispatchEvent(new Event(event));
  return {emit, visibility, release, request, ...hook};
}

it.each(['pause', 'ended', 'error', 'emptied', 'waiting'])('releases on %s', async event => {
  const h = setup();
  h.emit('play');
  expect(h.request).not.toHaveBeenCalled();
  h.emit('playing');
  h.emit('playing');
  await Promise.resolve();
  expect(h.request).toHaveBeenCalledOnce();
  expect(h.request).toHaveBeenCalledWith('screen');
  h.emit(event);
  h.unmount();
  expect(h.release).toHaveBeenCalledOnce();
});

it('releases a late grant after hiding and reacquires on return', async () => {
  const h = setup();
  h.emit('playing');
  h.visibility.mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  expect(h.release).toHaveBeenCalledOnce();
  h.visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  expect(h.request).toHaveBeenCalledTimes(2);
  h.unmount();
  expect(h.release).toHaveBeenCalledTimes(2);
});

it('handles denial and releases a grant arriving after unmount', async () => {
  const h = setup();
  h.request.mockRejectedValueOnce(new Error('denied'));
  h.emit('playing');
  await Promise.resolve();
  h.emit('playing');
  h.unmount();
  await Promise.resolve();
  expect(h.release).toHaveBeenCalledOnce();
});
