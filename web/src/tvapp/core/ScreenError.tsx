/** @jsxImportSource solid-js */
import {onMount} from 'solid-js';
import {logError} from '../../errorLog';
import {focused, useScreen} from './focus';

/** Çöken ekranın yeri: menü ve öteki ekranlar çalışmayı sürdürür. */
export function ScreenError(props: {error: unknown; retry: () => void; openNav: () => boolean}) {
  onMount(() => logError('error', props.error instanceof Error ? props.error.message : String(props.error), 'tv'));
  useScreen({
    id: 'broken',
    rows: () => [{id: 'broken', size: () => 1, onEdge: dir => dir === 'left' && props.openNav()}],
    onSelect: props.retry,
    onBack: () => { props.retry(); return true; },
  });
  return <section class="catalog-state">
    <section>
      <h2>Bu ekran açılamadı</h2>
      <p>Yeniden dene ya da menüden başka bir sayfaya geç.</p>
      <button data-focused={focused().screen === 'broken'} onClick={() => props.retry()}>Yeniden dene</button>
    </section>
  </section>;
}
