import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {ErrorBoundary} from './ErrorBoundary';

let isBroken = true;
function Page() {
  if (isBroken) throw new Error('çizilemedi');
  return <p>sayfa</p>;
}

beforeEach(() => {
  isBroken = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(cleanup);

// İlk sırada: logo bir oturumda bir kez kalkar.
it('açılış logosunun arkasında kalmaz', () => {
  const splash = document.body.appendChild(document.createElement('div'));
  splash.id = 'boot-splash';
  vi.stubGlobal('matchMedia', () => ({matches: true}));
  const onError = vi.fn();
  vi.useFakeTimers();
  const {container} = render(<ErrorBoundary onError={onError}><Page /></ErrorBoundary>);
  vi.runAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(document.getElementById('boot-splash')).toBeNull();
  expect(onError).toHaveBeenCalledOnce();
  expect(container.innerHTML).toBe('');
});

it('çöken ekran yalnız kendini düşürür ve yeniden denenebilir', () => {
  render(<><nav>menü</nav><ErrorBoundary><Page /></ErrorBoundary></>);
  expect(screen.getByText('menü')).toBeTruthy();
  isBroken = false;
  fireEvent.click(screen.getByRole('button', {name: 'Tekrar dene'}));
  expect(screen.getByText('sayfa')).toBeTruthy();
});

it('başka bölüme geçince hata ekranı kalkar', () => {
  const {rerender} = render(<ErrorBoundary resetKey="a"><Page /></ErrorBoundary>);
  isBroken = false;
  rerender(<ErrorBoundary resetKey="b"><Page /></ErrorBoundary>);
  expect(screen.getByText('sayfa')).toBeTruthy();
});
