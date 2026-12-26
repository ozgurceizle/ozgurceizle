import {expect, it} from 'vitest';

import {isTmdbAgeBlocked} from './certAge';

it('yaş işareti sınırla karşılaştırılır; sınır yoksa hiçbir şey gizlenmez', () => {
  expect(isTmdbAgeBlocked('18+', [80], 0)).toBe(false);
  expect(isTmdbAgeBlocked('13+', [16], 7)).toBe(true);
  expect(isTmdbAgeBlocked('Genel İzleyici', [18], 7)).toBe(false);
});

it('işareti bilinmeyen yapım 16 yaş altında yalnızca aile / animasyonsa görünür', () => {
  expect(isTmdbAgeBlocked(null, [16], 7)).toBe(false);
  expect(isTmdbAgeBlocked(null, [18], 13)).toBe(true);
  expect(isTmdbAgeBlocked(null, [16, 27], 13)).toBe(true);
  expect(isTmdbAgeBlocked(null, [27], 16)).toBe(false);
});
