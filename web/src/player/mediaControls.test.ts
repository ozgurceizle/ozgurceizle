import {expect, it, vi} from 'vitest';
import {bindMediaControls} from './mediaControls';

function setup(live = false) {
  const actions = new Map<string, MediaSessionActionHandler | null>();
  const session = {setActionHandler(action: string, fn: MediaSessionActionHandler | null) {
    if (action === 'seekbackward') throw new Error('unsupported');
    actions.set(action, fn);
  }} as MediaSession;
  const make = () => ({play: vi.fn(), pause: vi.fn(), seekTo: vi.fn(), getCurrentTime: () => 55, getDuration: () => 60});
  const ref = {current: make()};
  const next = vi.fn();
  const cleanup = bindMediaControls(session, () => ref.current, live, undefined, next);
  return {actions, ref, make, next, cleanup};
}

it('retains supported actions on source replacement and clamps system seeks', () => {
  const {actions, ref, make, cleanup} = setup();
  ref.current = make();
  actions.get('seekforward')?.({action: 'seekforward'});
  expect(ref.current.seekTo).toHaveBeenCalledWith(60);
  actions.get('seekto')?.({action: 'seekto', seekTime: -1});
  expect(ref.current.seekTo).toHaveBeenCalledWith(0);
  actions.get('seekto')?.({action: 'seekto'});
  expect(ref.current.seekTo).toHaveBeenCalledTimes(2);
  cleanup();
  expect([...actions.values()].every(fn => fn === null)).toBe(true);
});

it('keeps channel navigation but disables live seeking', () => {
  const {actions, next} = setup(true);
  expect(actions.get('seekto')).toBeNull();
  expect(actions.get('seekforward')).toBeNull();
  actions.get('nexttrack')?.({action: 'nexttrack'});
  expect(next).toHaveBeenCalledOnce();
});
