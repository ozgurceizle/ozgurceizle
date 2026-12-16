import {useRef, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Banner} from '@astryxdesign/core/Banner';
import {Icon} from '@astryxdesign/core/Icon';
import {UploadSimple} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {markWatched} from './history';
import {WATCH_LATER_ID, addToList} from './lists';
import {fold} from './robot';
import {setTaste} from './tastes';

interface Row {
  title: string;
  year: number;
  /** 10 üzerinden; puan yoksa null. */
  rating: number | null;
  type: 'movie' | 'series' | null;
}

type Kind = 'watchlist' | 'watched';

/** Tırnak içinde virgül ve çift tırnak kaçışını tanıyan küçük CSV ayrıştırıcı. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(value => value.trim())) rows.push(row);
  return rows;
}

/** Letterboxd (watchlist / watched / ratings / diary) ve IMDb (ratings / watchlist) dışa aktarımları. */
function readRows(text: string, fileName: string): {rows: Row[]; kind: Kind; source: string} | null {
  const table = parseCsv(text.replace(/^﻿/, ''));
  if (table.length < 2) return null;
  const header = table[0].map(h => h.trim().toLowerCase());
  const col = (...names: string[]) => header.findIndex(h => names.includes(h));
  const name = fileName.toLowerCase();

  // IMDb: Const, Your Rating, Title, Title Type, Year …
  if (col('const') >= 0 && col('title') >= 0) {
    const title = col('title');
    const year = col('year');
    const rating = col('your rating');
    const type = col('title type');
    const rows = table.slice(1).map(r => {
      const kind = (r[type] ?? '').toLowerCase();
      return {
        title: r[title] ?? '',
        year: parseInt(r[year] ?? '', 10) || 0,
        rating: rating >= 0 && r[rating] ? Number(r[rating]) || null : null,
        type: kind.includes('series') ? ('series' as const) : kind.includes('movie') ? ('movie' as const) : null,
      };
    });
    const isRatings = rows.some(r => r.rating !== null);
    return {rows, kind: isRatings ? 'watched' : 'watchlist', source: isRatings ? 'IMDb puanları' : 'IMDb izleme listesi'};
  }

  // Letterboxd: Date, Name, Year, Letterboxd URI[, Rating]
  if (col('name') >= 0 && col('letterboxd uri') >= 0) {
    const title = col('name');
    const year = col('year');
    const rating = col('rating');
    const rows = table.slice(1).map(r => ({
      title: r[title] ?? '',
      year: parseInt(r[year] ?? '', 10) || 0,
      // Letterboxd 5 üzerinden puanlar.
      rating: rating >= 0 && r[rating] ? (Number(r[rating]) || 0) * 2 || null : null,
      type: 'movie' as const,
    }));
    const isWatchlist = name.includes('watchlist');
    return {rows, kind: isWatchlist ? 'watchlist' : 'watched', source: isWatchlist ? 'Letterboxd izleme listesi' : 'Letterboxd izlenenler'};
  }
  return null;
}

const cleanTitle = (text: string | null | undefined) => fold(text ?? '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Katalog bir kez sadeleştirilmiş başlığa göre dizinlenir; her satır için tüm
 * kataloğu baştan katlamak (binlerce satır × binlerce içerik) arayüzü kilitliyordu.
 */
function indexCatalog(catalog: MediaItem[]): Map<string, MediaItem[]> {
  const index = new Map<string, MediaItem[]>();
  const add = (key: string, item: MediaItem) => {
    if (!key) return;
    const bucket = index.get(key);
    if (!bucket) index.set(key, [item]);
    else if (!bucket.includes(item)) bucket.push(item);
  };
  for (const item of catalog) {
    add(cleanTitle(item.title), item);
    add(cleanTitle(item.originalTitle), item);
  }
  return index;
}

function findInCatalog(index: Map<string, MediaItem[]>, row: Row): MediaItem | null {
  const wanted = cleanTitle(row.title);
  if (!wanted) return null;
  return (
    index.get(wanted)?.find(item => {
      if (row.type && item.mediaType !== row.type) return false;
      const year = parseInt(item.year ?? '', 10) || 0;
      return !row.year || !year || Math.abs(year - row.year) <= 1;
    }) ?? null
  );
}

interface Result {
  source: string;
  kind: Kind;
  total: number;
  matched: number;
  liked: number;
  disliked: number;
}

/** Letterboxd / IMDb dışa aktarım dosyasından izleme listesi, izlenenler ve puanlar. */
export function CsvImportDialog({catalog, onClose}: {catalog: MediaItem[]; onClose: () => void}) {
  const input = useRef<HTMLInputElement | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const load = async (file: File | undefined) => {
    if (!file || isBusy) return;
    setError(null);
    setResult(null);
    let text: string;
    setIsBusy(true);
    try {
      text = await file.text();
    } catch {
      setError('Dosya okunamadı. Başka bir konuma kopyalayıp yeniden dene.');
      return;
    } finally {
      setIsBusy(false);
    }
    const parsed = readRows(text, file.name);
    if (!parsed) {
      setError('Bu dosya tanınmadı. Letterboxd’den “watchlist.csv”, “watched.csv”, “ratings.csv” ya da IMDb’den dışa aktarılan CSV olmalı.');
      return;
    }
    let matched = 0;
    let liked = 0;
    let disliked = 0;
    const index = indexCatalog(catalog);
    for (const row of parsed.rows) {
      const item = findInCatalog(index, row);
      if (!item) continue;
      matched += 1;
      if (parsed.kind === 'watchlist') {
        addToList(WATCH_LATER_ID, item);
        continue;
      }
      markWatched(item);
      if (row.rating !== null && row.rating >= 7) {
        setTaste(item, 'like');
        liked += 1;
      } else if (row.rating !== null && row.rating <= 4) {
        setTaste(item, 'dislike');
        disliked += 1;
      }
    }
    setResult({source: parsed.source, kind: parsed.kind, total: parsed.rows.length, matched, liked, disliked});
  };

  return (
    <Dialog isOpen width={560} onOpenChange={open => !open && onClose()}>
      <Layout
        header={<DialogHeader title="Letterboxd / IMDb içe aktar" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={4}>
              <Text color="secondary">
                Letterboxd (Ayarlar → Data → Export) ya da IMDb (listede “Export”) dosyasını seç. İzleme listesi
                “İzlenecekler” listene eklenir; izlenenler izlendi olarak işaretlenir, yüksek puan verdiklerin “beğendim”,
                düşük puan verdiklerin “beğenmedim” sayılır ve öneriler buna göre şekillenir.
              </Text>
              <Text type="supporting" color="secondary">
                Yalnızca şu an katalogda bulunan yapımlar eşleşir ({catalog.length} içerik). Dosya cihazından çıkmaz.
              </Text>
              <input
                ref={input}
                type="file"
                accept=".csv,text/csv"
                hidden
                onChange={event => {
                  void load(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
              <HStack>
                <Button
                  label="CSV dosyası seç"
                  variant="primary"
                  icon={<Icon icon={UploadSimple} />}
                  isDisabled={catalog.length === 0 || isBusy}
                  onClick={() => input.current?.click()}
                />
              </HStack>
              {error && <Banner status="error" title="İçe aktarılamadı" description={error} collapsible={false} />}
              {result && (
                <Banner
                  status={result.matched > 0 ? 'success' : 'warning'}
                  title={`${result.source}: ${result.total} satırdan ${result.matched} tanesi katalogda bulundu`}
                  description={
                    result.kind === 'watchlist'
                      ? `${result.matched} içerik “İzlenecekler” listesine eklendi.`
                      : `${result.matched} içerik izlendi olarak işaretlendi; ${result.liked} beğenildi, ${result.disliked} beğenilmedi.`
                  }
                  collapsible={false}
                />
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label="Kapat" variant="secondary" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
