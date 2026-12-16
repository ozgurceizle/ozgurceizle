// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect, it, vi} from 'vitest';
import {trailerStart, useTrailer} from './useTrailer';

it('skips intros without jumping past short clips', () => {
  expect([12, 60, 120, 300].map(trailerStart)).toEqual([0, 25, 32, 32]);
});

it('accepts only the active embed, seeks once, and recovers from blocked autoplay', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('main'));
  const root = createRoot(host);
  function Test() {
    const {frame, muted, sound} = useTrailer('demo');
    return <iframe ref={frame} title={String(muted)} onClick={() => sound(muted)} />;
  }
  try {
    act(() => root.render(<Test />));
    const frame = host.querySelector('iframe')!;
    const source = frame.contentWindow!;
    const send = vi.spyOn(source, 'postMessage').mockImplementation(() => {});
    const receive = (event: string, info = {}, origin = 'https://www.youtube.com') =>
      act(() => { window.dispatchEvent(new MessageEvent('message', {source, origin, data: JSON.stringify({event, info})})); });
    const commands = () => send.mock.calls.map(([data]) => JSON.parse(data).func);
    receive('onReady', {}, 'https://example.org');
    expect(send).not.toHaveBeenCalled();
    receive('initialDelivery', {duration: 120});
    expect(commands()).not.toContain('seekTo');
    receive('onStateChange', 1);
    receive('infoDelivery', {duration: 120});
    expect(commands()).toContain('unMute');
    expect(commands().filter(f => f === 'seekTo')).toHaveLength(1);
    receive('onAutoplayBlocked');
    expect(commands().slice(-2)).toEqual(['mute', 'playVideo']);
    expect(frame.title).toBe('true');
    act(() => frame.click());
    expect(commands().slice(-3)).toEqual(['unMute', 'setVolume', 'playVideo']);
    receive('infoDelivery', {muted: false});
    expect(frame.title).toBe('false');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
