import {describe, expect, it} from 'vitest';

import {sampleItem} from './testUtils';
import {indexTvItemsByUrl} from './tvItems';

describe('TV kartı içeriği', () => {
  it('katalog ve arama sonuçlarının dışındaki raf öğelerini de URL ile bulur', () => {
    const catalogItem = sampleItem('Katalog filmi');
    const continueItem = sampleItem('Geçmiş filmi', {url: 'https://ornek.test/gecmis'});
    const listItem = sampleItem('Liste filmi', {url: 'https://ornek.test/liste'});

    const itemsByUrl = indexTvItemsByUrl([catalogItem], [], [continueItem], [listItem]);

    expect(itemsByUrl.get(continueItem.url)).toBe(continueItem);
    expect(itemsByUrl.get(listItem.url)).toBe(listItem);
  });
});
