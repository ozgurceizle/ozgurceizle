import {describe, expect, it, vi} from 'vitest';
import {untilFilled} from './catalog';

describe('açılış kataloğu', () => {
  it('boş ya da hatalı cevapta yeniden sorar, dolu gelince durur', async () => {
    const ask = vi.fn<() => Promise<number[]>>()
      .mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('ağ yok')).mockResolvedValue([1]);
    await expect(untilFilled(ask, [0, 0, 0])).resolves.toEqual([1]);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('hep boşsa boş döner, son hatayı gizlemez', async () => {
    await expect(untilFilled(async () => [], [0])).resolves.toEqual([]);
    await expect(untilFilled(async () => { throw new Error('ağ yok'); }, [0])).rejects.toThrow('ağ yok');
  });
});
