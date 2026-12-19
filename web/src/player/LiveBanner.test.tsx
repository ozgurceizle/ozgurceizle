import {cleanup, fireEvent, render} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import type {LiveChannel} from '../api';
import type {NowNext} from '../liveChannels';
import {useNowNext} from '../liveChannels';
import {LiveBanner} from './LiveBanner';

vi.mock('../liveChannels', () => ({
  useNowNext: vi.fn(),
  clockLabel: (unix: number) => {
    const date = new Date(unix * 1000);
    const hh = String(date.getUTCHours()).padStart(2, '0');
    const mm = String(date.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  },
}));

const BASE_CHANNEL: LiveChannel = {
  id: 'ch-1',
  name: 'TRT 1',
  logo: 'https://example.com/trt1.png',
  group: 'Ulusal',
  quality: '1080p',
  url: 'https://example.com/trt1.m3u8',
  isPartTime: false,
  isGeoBlocked: false,
  tvgId: 'trt1.tr',
  tvgName: 'TRT 1',
  chno: 1,
  hasCatchup: false,
};

const START = Date.UTC(2026, 0, 1, 21, 0, 0) / 1000;
const STOP = Date.UTC(2026, 0, 1, 22, 30, 0) / 1000;
const NEXT_STOP = Date.UTC(2026, 0, 1, 23, 30, 0) / 1000;

beforeEach(() => {
  vi.mocked(useNowNext).mockReturnValue(null);
});

afterEach(() => {
  cleanup();
});

describe('LiveBanner', () => {
  it('renders channel info, live indicator and accessible status role', () => {
    const view = render(
      <LiveBanner channel={BASE_CHANNEL} mode="banner" scale="large" isLive />,
    );
    const region = view.getByRole('status');
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.getAttribute('data-mode')).toBe('banner');
    expect(region.getAttribute('data-scale')).toBe('large');
    expect(view.getByText('1')).toBeDefined();
    expect(view.getByText('TRT 1')).toBeDefined();
    expect(view.getByText('CANLI')).toBeDefined();
    expect(view.getByText('Ulusal')).toBeDefined();
    expect(view.getByText('1080p')).toBeDefined();
  });

  it('omits channel number when null and hides CANLI when isLive is false', () => {
    const channel: LiveChannel = {...BASE_CHANNEL, chno: null, group: '', quality: ''};
    const view = render(
      <LiveBanner channel={channel} mode="splash" scale="compact" />,
    );
    expect(view.getByText('TRT 1')).toBeDefined();
    expect(view.queryByText('CANLI')).toBeNull();
    expect(view.queryByText('1')).toBeNull();
    expect(view.queryByText('Ulusal')).toBeNull();
    expect(view.queryByText('1080p')).toBeNull();
  });

  it('renders logo image and falls back to Turkish-aware monogram on empty or errored logo', () => {
    const emptyLogo: LiveChannel = {...BASE_CHANNEL, logo: '', name: 'TRT 1'};
    const first = render(<LiveBanner channel={emptyLogo} mode="splash" scale="large" />);
    expect(first.container.querySelector('img')).toBeNull();
    expect(first.getByText('T1')).toBeDefined();
    first.unmount();

    const turkishName: LiveChannel = {...BASE_CHANNEL, logo: '', name: 'İz TV'};
    const second = render(<LiveBanner channel={turkishName} mode="splash" scale="touch" />);
    expect(second.getByText('İT')).toBeDefined();
    second.unmount();

    const singleWord: LiveChannel = {...BASE_CHANNEL, logo: '', name: 'ATV'};
    const third = render(<LiveBanner channel={singleWord} mode="banner" scale="compact" />);
    expect(third.getByText('AT')).toBeDefined();
    third.unmount();

    const view = render(<LiveBanner channel={BASE_CHANNEL} mode="banner" scale="compact" />);
    const img = view.container.querySelector('img');
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.getByText('T1')).toBeDefined();

    const otherChannel: LiveChannel = {
      ...BASE_CHANNEL,
      id: 'ch-2',
      name: 'NTV',
      logo: 'https://example.com/ntv.png',
    };
    view.rerender(<LiveBanner channel={otherChannel} mode="banner" scale="compact" />);
    const nextImg = view.container.querySelector('img');
    expect(nextImg).not.toBeNull();
    expect(nextImg!.getAttribute('src')).toBe('https://example.com/ntv.png');
  });

  it('omits guide rows and progress bar when guide data is missing', () => {
    vi.mocked(useNowNext).mockReturnValue(null);
    const view = render(<LiveBanner channel={BASE_CHANNEL} mode="banner" scale="large" />);
    expect(view.queryByText(/Şu an:/)).toBeNull();
    expect(view.queryByText(/Sonra:/)).toBeNull();
    expect(view.queryByRole('progressbar')).toBeNull();
  });

  it('renders now/next rows and progress bar when guide data exists', () => {
    const guide: NowNext = {
      now: {start: START, stop: STOP, title: 'Ana Haber', desc: ''},
      next: {start: STOP, stop: NEXT_STOP, title: 'Spor Gündemi', desc: ''},
      progress: 42,
    };
    vi.mocked(useNowNext).mockReturnValue(guide);

    const view = render(<LiveBanner channel={BASE_CHANNEL} mode="banner" scale="large" isLive />);
    expect(view.getByText('Şu an: Ana Haber · 21:00–22:30')).toBeDefined();
    expect(view.getByText('Sonra: 22:30 · Spor Gündemi')).toBeDefined();
    const bar = view.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('42');
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
  });

  it('handles now-only and next-only guide states cleanly', () => {
    vi.mocked(useNowNext).mockReturnValue({
      now: {start: START, stop: STOP, title: 'Belgesel', desc: ''},
      next: null,
      progress: 120,
    });
    const nowOnly = render(<LiveBanner channel={BASE_CHANNEL} mode="splash" scale="compact" />);
    expect(nowOnly.getByText('Şu an: Belgesel · 21:00–22:30')).toBeDefined();
    expect(nowOnly.queryByText(/Sonra:/)).toBeNull();
    expect(nowOnly.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100');
    nowOnly.unmount();

    vi.mocked(useNowNext).mockReturnValue({
      now: null,
      next: {start: STOP, stop: NEXT_STOP, title: 'Film Kuşağı', desc: ''},
      progress: 0,
    });
    const nextOnly = render(<LiveBanner channel={BASE_CHANNEL} mode="banner" scale="touch" />);
    expect(nextOnly.queryByText(/Şu an:/)).toBeNull();
    expect(nextOnly.queryByRole('progressbar')).toBeNull();
    expect(nextOnly.getByText('Sonra: 22:30 · Film Kuşağı')).toBeDefined();
  });

  it('renders cleanly in both modes and all three scales', () => {
    const modes = ['splash', 'banner'] as const;
    const scales = ['large', 'touch', 'compact'] as const;

    for (const mode of modes) {
      for (const scale of scales) {
        const view = render(
          <LiveBanner channel={BASE_CHANNEL} mode={mode} scale={scale} isLive />,
        );
        const region = view.getByRole('status');
        expect(region.getAttribute('data-mode')).toBe(mode);
        expect(region.getAttribute('data-scale')).toBe(scale);
        view.unmount();
      }
    }
  });
});
