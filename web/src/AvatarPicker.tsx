import {memo, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {CSSProperties, KeyboardEvent, ReactNode, RefObject, SyntheticEvent} from 'react';
import {AspectRatio} from '@astryxdesign/core/AspectRatio';
import {Button} from '@astryxdesign/core/Button';
import {Center} from '@astryxdesign/core/Center';
import {ClickableCard} from '@astryxdesign/core/ClickableCard';
import {Dialog} from '@astryxdesign/core/Dialog';
import {Divider} from '@astryxdesign/core/Divider';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Icon} from '@astryxdesign/core/Icon';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Layout, LayoutContent, LayoutHeader} from '@astryxdesign/core/Layout';
import {Link} from '@astryxdesign/core/Link';
import {Skeleton} from '@astryxdesign/core/Skeleton';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {TextInput} from '@astryxdesign/core/TextInput';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {ArrowLeft, CaretRight, CheckCircle, MagnifyingGlass} from '@phosphor-icons/react';
import type {IconProps} from '@phosphor-icons/react';

import {Rail} from './Rail';
import {AVATAR_STYLES, avatarChoices, useAvatarUri} from './avatars';
import {MIN_IMAGE_PX} from './avatarSources';
import {
  MAX_ROWS,
  MIN_TILES,
  addRows,
  fetchAvatarRow,
  fetchAvatarTitles,
  searchAvatarTitles,
  storeCatalog,
  storedCatalog,
} from './avatarTitles';
import type {AvatarRow, AvatarTitle} from './avatarTitles';
import {useT} from './i18n';
import type {AvatarStyle} from './profiles';
import {avatarImageUrl, decodeTitleAvatar, encodeTitleAvatar} from './titleAvatar';
import type {Crop, TitleAvatar} from './titleAvatar';
import styles from './avatarPicker.module.css';

const SelectedMark = (props: IconProps) => <CheckCircle weight="fill" {...props} />;

export interface AvatarPick {
  style: AvatarStyle;
  seed: string;
}

const TILE = 136;
/** Üç tam resim ve dördüncünün ucu görünür. */
const TILE_PHONE = 96;
/** Başlıktaki seçili resim: döşemenin 0,6 katı. */
const CURRENT = 80;
const CURRENT_PHONE = 48;
/** Onay ekranındaki resimler. */
const CONFIRM = 160;
const CONFIRM_PHONE = 120;
/** Bir seferde istenen yapım, saklanan listeden bir seferde çizilen satır. */
const BATCH = 5;
const STORED_BATCH = 8;
const SEARCH_DELAY_MS = 350;

/* ------------------------------------------------------------ klavye */

/** Satırdaki odaklanabilir düğmeler (şeridin kaydırma okları sayılmaz). */
function buttonsOf(row: Element): HTMLElement[] {
  const tiles = [...row.querySelectorAll<HTMLElement>('[data-avatar-tile] button')];
  return tiles.length ? tiles : [...row.querySelectorAll<HTMLElement>('button')];
}

/** ClickableCard'ın düğmesi 1×1 pikseldir; konum için karta bakılır. */
const boxOf = (button: HTMLElement) => button.closest<HTMLElement>('[data-avatar-tile]') ?? button;

function focusButton(button: HTMLElement) {
  button.focus({preventScroll: true, focusVisible: true} as FocusOptions);
  boxOf(button).scrollIntoView?.({block: 'nearest', inline: 'nearest'});
}

/** Ok tuşları: yanlara satır içinde, yukarı / aşağı en yakın sütuna. */
function moveInRows(e: KeyboardEvent<HTMLElement>, onLeaveTop: () => void) {
  const current = e.target as HTMLElement;
  const row = current.closest('[data-avatar-row]');
  if (!row || e.altKey || e.ctrlKey || e.metaKey) return;
  const inRow = buttonsOf(row);
  const at = inRow.indexOf(current);
  let target: HTMLElement | undefined;
  if (e.key === 'ArrowLeft') target = inRow[at - 1];
  else if (e.key === 'ArrowRight') target = inRow[at + 1];
  else if (e.key === 'Home') target = inRow[0];
  else if (e.key === 'End') target = inRow.at(-1);
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    const rows = [...e.currentTarget.querySelectorAll('[data-avatar-row]')];
    const next = rows[rows.indexOf(row) + (e.key === 'ArrowUp' ? -1 : 1)];
    if (next) {
      const middle = (el: HTMLElement) => {
        const box = boxOf(el).getBoundingClientRect();
        return box.left + box.width / 2;
      };
      const from = middle(current);
      const distance = new Map(buttonsOf(next).map(el => [el, Math.abs(middle(el) - from)]));
      target = [...distance].sort((a, b) => a[1] - b[1])[0]?.[0];
    } else if (e.key === 'ArrowUp') onLeaveTop();
  } else return;
  e.preventDefault();
  if (target) focusButton(target);
}

/* ------------------------------------------------------------ döşemeler */

function Tile({
  size,
  label,
  isSelected,
  image,
  onPick,
}: {
  size: number;
  label: string;
  isSelected: boolean;
  image: ReactNode;
  onPick: () => void;
}) {
  const t = useT();
  return (
    <VStack padding={1.5} data-avatar-tile="">
      <ClickableCard
        className={styles.tile}
        data-selected={isSelected ? '' : undefined}
        label={isSelected ? `${label} (${t('avatar.selected')})` : label}
        padding={0}
        width={size}
        variant="muted"
        onClick={onPick}>
        <AspectRatio ratio={1} fit="cover">
          {image}
        </AspectRatio>
        {isSelected && <Icon className={styles.check} icon={SelectedMark} color="accent" />}
      </ClickableCard>
    </VStack>
  );
}

/** Çizimler ve daha önce kullanılan resimler. */
function PickTile({choice, size, label, isSelected, onPick}: {choice: AvatarPick; size: number; label: string; isSelected: boolean; onPick: (pick: AvatarPick) => void}) {
  const uri = useAvatarUri(choice.style, choice.seed, size);
  return (
    <Tile
      size={size}
      label={label}
      isSelected={isSelected}
      image={uri ? <img className={styles.face} src={uri} alt="" title={label} /> : <Skeleton radius="none" />}
      onPick={() => onPick(choice)}
    />
  );
}

/** Boy resminden yalnızca yüzü gösteren büyütme; oranlar kutuya göredir. */
function cropStyle([x, y, side]: Crop): CSSProperties {
  const percent = (value: number) => `${(value * 100) / side}%`;
  // Yüklenmeden önce de yer kaplar: sıfır yükseklikli resim kadraj dışında sayılıp hiç istenmez.
  return {width: percent(1000), maxWidth: 'none', height: 'auto', minHeight: percent(1000), left: percent(-x), top: percent(-y)};
}

function CharacterTile({
  picture,
  size,
  isSelected,
  onPick,
  onBroken,
}: {
  picture: TitleAvatar;
  size: number;
  isSelected: boolean;
  onPick: (pick: AvatarPick) => void;
  onBroken: (path: string) => void;
}) {
  const {path, crop, character, person, title} = picture;
  const label = `${character || person}, ${title}`;
  return (
    <Tile
      size={size}
      label={label}
      isSelected={isSelected}
      image={
        <img
          className={crop ? `${styles.face} ${styles.cropped}` : styles.face}
          style={crop && cropStyle(crop)}
          src={avatarImageUrl(path, size, undefined, !!crop)}
          alt=""
          title={label}
          loading="lazy"
          decoding="async"
          onError={() => onBroken(path)}
          onLoad={e => {
            const width = e.currentTarget.naturalWidth;
            if (width > 0 && width < Math.min(MIN_IMAGE_PX, size * 1.4)) onBroken(path);
          }}
        />
      }
      onPick={() => onPick({style: 'title', seed: encodeTitleAvatar(picture)})}
    />
  );
}

/* ------------------------------------------------------------ satırlar */

/**
 * Logo zeminde kaybolmasın: neredeyse tamamı zeminle aynı tondaysa metin rengine
 * boyanır; yarısı kayboluyorsa yerine ad yazılır.
 */
function logoTone(image: HTMLImageElement): 'ok' | 'paint-light' | 'paint-dark' | 'unreadable' {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 80;
    canvas.height = 32;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    if (!context) return 'ok';
    const lightness = (d: ArrayLike<number>, i: number) => (d[i]! * 0.3 + d[i + 1]! * 0.59 + d[i + 2]! * 0.11) / 255;
    context.fillStyle = getComputedStyle(image).color;
    context.fillRect(0, 0, 1, 1);
    const isTextLight = lightness(context.getImageData(0, 0, 1, 1).data, 0) > 0.5;
    context.clearRect(0, 0, 80, 32);
    context.drawImage(image, 0, 0, 80, 32);
    const {data} = context.getImageData(0, 0, 80, 32);
    let solid = 0;
    let hidden = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! < 128) continue;
      solid++;
      const light = lightness(data, i);
      if (isTextLight ? light < 0.22 : light > 0.8) hidden++;
    }
    const share = solid ? hidden / solid : 1;
    if (share < 0.45) return 'ok';
    if (share < 0.85) return 'unreadable';
    return isTextLight ? 'paint-light' : 'paint-dark';
  } catch {
    return 'ok';
  }
}

/** Satır başlığı: yapımın logosu, yoksa adı. İkisi de aynı yüksekliği kaplar. */
function RowTitle({title, logo}: {title: string; logo?: string | null}) {
  const [tone, setTone] = useState<ReturnType<typeof logoTone> | null>(null);
  const hasLogo = !!logo && tone !== 'unreadable';
  return (
    <VStack className={styles.rowTitle} justify="end">
      <Heading level={2} maxLines={1}>
        {hasLogo ? (
          <img
            className={styles.logo}
            data-tone={tone ?? undefined}
            src={`https://image.tmdb.org/t/p/w300${logo}`}
            alt={title}
            crossOrigin="anonymous"
            onLoad={(e: SyntheticEvent<HTMLImageElement>) => setTone(logoTone(e.currentTarget))}
            onError={() => setTone('unreadable')}
          />
        ) : (
          title
        )}
      </Heading>
    </VStack>
  );
}

function PickerRow({title, logo, children}: {title: string; logo?: string | null; children: ReactNode}) {
  return (
    <VStack gap={1}>
      <RowTitle title={title} logo={logo} />
      <VStack data-avatar-row="" className={styles.strip}>
        <Rail gap={1} label={title} arrows="hover">
          {children}
        </Rail>
      </VStack>
    </VStack>
  );
}

const CharacterRow = memo(function CharacterRow({
  row,
  size,
  selectedPath,
  onPick,
}: {
  row: AvatarRow;
  size: number;
  selectedPath: string | null;
  onPick: (pick: AvatarPick) => void;
}) {
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const onBroken = useCallback((path: string) => setBroken(prev => new Set(prev).add(path)), []);
  const tiles = row.tiles.filter(tile => !broken.has(tile.path));
  if (tiles.length < MIN_TILES) return null;
  return (
    <PickerRow title={row.title} logo={row.logo}>
      {tiles.map(picture => (
        <CharacterTile
          key={picture.path}
          picture={picture}
          size={size}
          isSelected={picture.path === selectedPath}
          onPick={onPick}
          onBroken={onBroken}
        />
      ))}
    </PickerRow>
  );
});

function RowSkeleton({size}: {size: number}) {
  return (
    <VStack gap={1} aria-hidden="true">
      <VStack className={styles.rowTitle} justify="end">
        <Skeleton width={size * 1.5} height="var(--spacing-6)" />
      </VStack>
      <HStack gap={1} className={`${styles.strip} ${styles.clip}`}>
        {Array.from({length: 14}, (_, i) => (
          <VStack key={i} padding={1.5}>
            <Skeleton width={size} height={size} index={i} />
          </VStack>
        ))}
      </HStack>
    </VStack>
  );
}

interface RowsState {
  rows: AvatarRow[];
  /** Cihazda saklanan, henüz çizilmemiş satırlar. */
  stored: AvatarRow[];
  /** Satırı henüz çıkarılmamış yapımlar; liste daha gelmediyse null. */
  rest: AvatarTitle[] | null;
  status: 'loading' | 'more' | 'done' | 'error';
}

function initialRows(search: string, maxAge: number): RowsState {
  const saved = search ? null : storedCatalog(maxAge);
  if (!saved) return {rows: [], stored: [], rest: null, status: 'loading'};
  const stored = saved.rows.slice(STORED_BATCH);
  return {
    rows: saved.rows.slice(0, STORED_BATCH),
    stored,
    rest: saved.rest,
    status: stored.length || saved.rest.length ? 'more' : 'done',
  };
}

/**
 * Yapım satırları. Liste sonuna yaklaşınca sıradaki birkaç yapım istenir;
 * uygun olmayanlar hiç çizilmez, çizilen satır da yerinden oynamaz.
 */
function TitleRows({
  search,
  maxAge,
  size,
  scroller,
  selectedPath,
  empty,
  onPick,
}: {
  search: string;
  maxAge: number;
  size: number;
  scroller: RefObject<HTMLDivElement | null>;
  selectedPath: string | null;
  empty: ReactNode;
  onPick: (pick: AvatarPick) => void;
}) {
  const t = useT();
  const [state, setState] = useState<RowsState>(() => initialRows(search, maxAge));
  const latest = useRef(state);
  latest.current = state;
  const {rows, status} = state;
  const sentinel = useRef<HTMLElement>(null);

  useEffect(() => {
    if (status !== 'loading') return undefined;
    let isCurrent = true;
    const run = async () => {
      let {rows, stored, rest} = latest.current;
      if (stored.length) {
        rows = [...rows, ...stored.slice(0, STORED_BATCH)];
        stored = stored.slice(STORED_BATCH);
      } else {
        rest ??= await (search ? searchAvatarTitles(search) : fetchAvatarTitles(maxAge));
        const batch = rest.slice(0, BATCH);
        const jobs = batch.map(title => fetchAvatarRow(title, maxAge, !!search));
        const results = Promise.allSettled(jobs);
        // Hazır olan satır ötekileri beklemez; sıra bozulmasın diye baştan sona gösterilir.
        for (const job of jobs) {
          const row = await job.catch(() => null);
          if (!isCurrent) return;
          if (!row) continue;
          rows = addRows(rows, [row]);
          const next = rows;
          const titles = rest;
          setState(prev => ({...prev, rows: next, rest: titles}));
        }
        // Tek tük hata o yapımı atlar; hepsi hatalıysa bağlantı yoktur.
        const failed = (await results).filter(r => r.status === 'rejected');
        if (failed.length && failed.length === batch.length) throw failed[0]!.reason;
        rest = rows.length >= MAX_ROWS ? [] : rest.slice(batch.length);
        if (isCurrent && !search && rows.length) storeCatalog(maxAge, {rows, rest});
      }
      if (isCurrent) setState({rows, stored, rest, status: stored.length || rest?.length ? 'more' : 'done'});
    };
    run().catch(() => {
      if (isCurrent) setState(prev => ({...prev, status: 'error'}));
    });
    return () => {
      isCurrent = false;
    };
    // Arama ya da yaş sınırı değişince bileşen yeniden kurulur (key).
  }, [status, search, maxAge]);

  const more = useCallback(() => setState(prev => ({...prev, status: 'loading'})), []);

  useEffect(() => {
    const el = sentinel.current;
    if (status !== 'more' || !el) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      more();
      return undefined;
    }
    const observer = new IntersectionObserver(entries => entries.some(e => e.isIntersecting) && more(), {
      root: scroller.current,
      rootMargin: '800px 0px',
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [status, more, scroller]);

  return (
    <>
      {rows.map(row => (
        <CharacterRow key={row.key} row={row} size={size} selectedPath={selectedPath} onPick={onPick} />
      ))}
      {(status === 'loading' || status === 'more') && (
        <VStack ref={sentinel} gap={6} role="status" aria-label={t('avatar.loading')}>
          <RowSkeleton size={size} />
          {rows.length < 2 && <RowSkeleton size={size} />}
        </VStack>
      )}
      {status === 'error' && (
        <VStack data-avatar-row="">
          <EmptyState
            title={t('avatar.error')}
            description={t('avatar.errorDesc')}
            headingLevel={2}
            actions={<Button label={t('avatar.retry')} variant="secondary" onClick={more} />}
          />
        </VStack>
      )}
      {status === 'done' && rows.length === 0 && empty}
    </>
  );
}

/* --------------------------------------------------------------- onay */

function ConfirmPicture({pick, size, label}: {pick: AvatarPick; size: number; label: string}) {
  const uri = useAvatarUri(pick.style, pick.seed, size);
  return (
    <VStack gap={3} width={size} hAlign="center">
      <AspectRatio ratio={1} fit="cover" className={styles.rounded}>
        {uri ? <img className={styles.face} src={uri} alt="" /> : <Skeleton radius="none" />}
      </AspectRatio>
      <Text type="large">{label}</Text>
    </VStack>
  );
}

/** "Şimdiki › Yeni". Esc ve "Şimdi değil" seçiciye, kalınan yere döner. */
function ConfirmDialog({current, next, isPhone, onYes, onNo}: {current: AvatarPick; next: AvatarPick; isPhone: boolean; onYes: () => void; onNo: () => void}) {
  const t = useT();
  const size = isPhone ? CONFIRM_PHONE : CONFIRM;
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => actions.current?.querySelector('button')?.focus({preventScroll: true}));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <Dialog isOpen variant="fullscreen" padding={0} aria-label={t('avatar.confirm')} onOpenChange={open => !open && onNo()}>
      <Center minHeight="100dvh" padding={4} className={styles.surface}>
        <VStack gap={8} width={480} maxWidth="100%" hAlign="center">
          <Heading level={1} type="display-3">
            {t('avatar.confirm')}
          </Heading>
          <Divider />
          <HStack gap={isPhone ? 3 : 6} vAlign="center" hAlign="center">
            <ConfirmPicture pick={current} size={size} label={t('avatar.before')} />
            <Icon icon={CaretRight} size="lg" />
            <ConfirmPicture pick={next} size={size} label={t('avatar.after')} />
          </HStack>
          <Divider />
          <HStack ref={actions} gap={4} hAlign="center">
            <Button label={t('avatar.confirmYes')} variant="primary" size="lg" onClick={onYes} />
            <Button label={t('avatar.confirmNo')} variant="secondary" size="lg" onClick={onNo} />
          </HStack>
        </VStack>
      </Center>
    </Dialog>
  );
}

const isSame = (a: AvatarPick, b: AvatarPick) => a.style === b.style && a.seed === b.seed;

/**
 * Profil resmi seçici: önce çizimler ("Klasik"), sonra bu profilin eski
 * resimleri, ardından her yapım kendi satırında, logosu ve karakterleriyle.
 * Resme basınca onay sorulur. Aramayla başka yapımların karakterleri bulunur.
 */
export function AvatarPicker({
  current,
  name,
  recent,
  maxAge,
  onPick,
  onClose,
}: {
  current: AvatarPick;
  /** Düzenlenen profilin adı (yeni profilde boş olabilir). */
  name: string;
  recent: AvatarPick[];
  /** Profilin yaş sınırı (0: yok); sınırı aşan yapımlar gösterilmez. */
  maxAge: number;
  onPick: (pick: AvatarPick) => void;
  onClose: () => void;
}) {
  const t = useT();
  const isPhone = useMediaQuery('(max-width: 45rem)', false);
  const size = isPhone ? TILE_PHONE : TILE;
  const currentSize = isPhone ? CURRENT_PHONE : CURRENT;
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<AvatarPick | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const lastTile = useRef<Element | null>(null);
  const currentUri = useAvatarUri(current.style, current.seed, currentSize);
  const selectedPath = current.style === 'title' ? decodeTitleAvatar(current.seed)?.path ?? null : null;

  const classics = useMemo(() => {
    const choices: AvatarPick[] = avatarChoices(0);
    // Seçili çizim önerilerde yoksa başa eklenir.
    return current.style === 'title' || choices.some(c => isSame(c, current)) ? choices : [current, ...choices];
  }, [current]);
  const used = useMemo(() => recent.filter(r => !isSame(r, current)), [recent, current]);

  const drawingLabel = ({style}: AvatarPick, i: number) =>
    t('avatar.classicPick')
      .replace('{name}', AVATAR_STYLES.find(s => s.style === style)?.label ?? '')
      .replace('{n}', String(i + 1))
      .trim();
  const usedLabel = (pick: AvatarPick, i: number) => {
    const picture = pick.style === 'title' ? decodeTitleAvatar(pick.seed) : null;
    return picture ? [picture.character || picture.person, picture.title].filter(Boolean).join(', ') : drawingLabel(pick, i);
  };

  useEffect(() => {
    const text = query.trim();
    const timer = window.setTimeout(() => {
      setSearch(text.length >= 2 ? text : '');
      scroller.current?.scrollTo?.({top: 0});
    }, text ? SEARCH_DELAY_MS : 0);
    return () => window.clearTimeout(timer);
  }, [query]);

  // Açılınca odak seçili resme (yoksa ilk resme) gelir; arama kutusu telefonda klavye açmasın.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const tiles = scroller.current;
      const target = tiles?.querySelector<HTMLElement>('[data-selected] button') ?? tiles?.querySelector<HTMLElement>('[data-avatar-tile] button');
      target?.focus({preventScroll: true});
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  // Şimdiki resme basmak bir şey değiştirmez: onay sorulmadan geri dönülür.
  const pick = useCallback(
    (next: AvatarPick) => {
      const isCurrent =
        isSame(next, current) || (next.style === 'title' && decodeTitleAvatar(next.seed)?.path === selectedPath);
      if (isCurrent) onClose();
      else setChosen(next);
    },
    [current, selectedPath, onClose],
  );

  const searchField = (
    <TextInput
      ref={searchInput}
      label={t('avatar.search')}
      isLabelHidden
      type="search"
      width={isPhone ? '100%' : 300}
      hasClear
      startIcon={MagnifyingGlass}
      placeholder={t('avatar.searchHint')}
      value={query}
      onChange={setQuery}
    />
  );

  return (
    <Dialog isOpen variant="fullscreen" padding={0} aria-label={t('avatar.title')} onOpenChange={open => !open && onClose()}>
      <Layout
        header={
          <LayoutHeader padding={isPhone ? 4 : 6} className={styles.header}>
            <VStack gap={3}>
              <HStack gap={isPhone ? 2 : 4} vAlign="center">
                <IconButton label={t('action.back')} tooltip={t('action.back')} variant="ghost" size="lg" icon={<Icon icon={ArrowLeft} size="lg" />} onClick={onClose} />
                <StackItem size="fill">
                  <VStack>
                    <Text type="large" weight="bold" maxLines={1}>
                      {t('avatar.edit')}
                    </Text>
                    <Heading level={1} type={isPhone ? undefined : 'display-3'} maxLines={1}>
                      {t('avatar.title')}
                    </Heading>
                  </VStack>
                </StackItem>
                {!isPhone && searchField}
                {!isPhone && name && (
                  <VStack maxWidth={200}>
                    <Text type="large" maxLines={1}>
                      {name}
                    </Text>
                  </VStack>
                )}
                <VStack width={currentSize}>
                  <AspectRatio ratio={1} fit="cover" className={styles.rounded}>
                    {currentUri ? <img className={styles.face} src={currentUri} alt={t('avatar.current')} /> : null}
                  </AspectRatio>
                </VStack>
              </HStack>
              {isPhone && searchField}
            </VStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent ref={scroller} padding={isPhone ? 4 : 6} className={styles.scroll}>
            <VStack
              gap={6}
              paddingInline={isPhone ? 0 : 6}
              data-own-arrows=""
              onClickCapture={e => (lastTile.current = (e.target as Element).closest('[data-avatar-tile]'))}
              onKeyDown={e => moveInRows(e, () => searchInput.current?.focus())}>
              {!search && (
                <PickerRow title={t('avatar.classic')}>
                  {classics.map((choice, i) => (
                    <PickTile
                      key={`${choice.style}-${choice.seed}`}
                      choice={choice}
                      size={size}
                      label={drawingLabel(choice, i)}
                      isSelected={isSame(choice, current)}
                      onPick={pick}
                    />
                  ))}
                </PickerRow>
              )}
              {!search && used.length > 0 && (
                <PickerRow title={t('avatar.recent')}>
                  {used.map((choice, i) => (
                    <PickTile
                      key={`${choice.style}-${choice.seed}`}
                      choice={choice}
                      size={size}
                      label={usedLabel(choice, i)}
                      isSelected={false}
                      onPick={pick}
                    />
                  ))}
                </PickerRow>
              )}
              <TitleRows
                key={search}
                search={search}
                maxAge={maxAge}
                size={size}
                scroller={scroller}
                selectedPath={selectedPath}
                empty={
                  <EmptyState
                    headingLevel={2}
                    title={search ? t('avatar.noResults').replace('{query}', search) : t('avatar.empty')}
                    description={maxAge ? t('avatar.noKidsResultsDesc') : search ? t('avatar.noResultsDesc') : undefined}
                  />
                }
                onPick={pick}
              />
              {/* TVmaze (CC BY-SA) kaynağın bağlantıyla anılmasını ister. */}
              <Text type="supporting" color="secondary">
                {t('avatar.credits')}{' '}
                <Link type="supporting" color="secondary" hasUnderline href="https://www.tvmaze.com" target="_blank" rel="noreferrer">
                  TVmaze (CC BY-SA)
                </Link>
                {', '}
                <Link type="supporting" color="secondary" hasUnderline href="https://anilist.co" target="_blank" rel="noreferrer">
                  AniList
                </Link>
                {', '}
                <Link type="supporting" color="secondary" hasUnderline href="https://www.themoviedb.org" target="_blank" rel="noreferrer">
                  TMDB
                </Link>
              </Text>
            </VStack>
          </LayoutContent>
        }
      />
      {chosen && (
        <ConfirmDialog
          current={current}
          next={chosen}
          isPhone={isPhone}
          onNo={() => {
            setChosen(null);
            // Kart tıklanınca odak düğmesine gelmez: kapanınca basılan resme verilir.
            requestAnimationFrame(() => lastTile.current?.querySelector('button')?.focus({preventScroll: true}));
          }}
          onYes={() => {
            onPick(chosen);
            onClose();
          }}
        />
      )}
    </Dialog>
  );
}
