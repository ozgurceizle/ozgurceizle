import {Suspense, lazy, useEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {Center} from '@astryxdesign/core/Center';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {ClickableCard} from '@astryxdesign/core/ClickableCard';
import {AspectRatio} from '@astryxdesign/core/AspectRatio';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Icon} from '@astryxdesign/core/Icon';
import {Grid} from '@astryxdesign/core/Grid';
import {Lock, PencilSimple, Plus, Trash} from '@phosphor-icons/react';
import {Selector} from '@astryxdesign/core/Selector';
import {useMediaQuery} from '@astryxdesign/core/hooks';

import {avatarChoices, useAvatarUri} from './avatars';
import {hideSplash} from './splash';
import {isTvForced} from './tv';
import {useT} from './i18n';
import {AGE_LIMITS, BEDTIMES, DAILY_LIMITS} from './profileOptions';
import styles from './avatarPicker.module.css';

/** Profil resmi; hazır olana kadar boş kutu görünür. `size`: ekrandaki genişliği. */
function AvatarImage({style, seed, alt, size}: {style: AvatarStyle; seed: string; alt: string; size: number}) {
  const uri = useAvatarUri(style, seed, size);
  return uri ? <img className={styles.face} src={uri} alt={alt} decoding="async" /> : null;
}
import {
  MAIN_PROFILE_ID,
  MAX_PROFILES,
  createProfile,
  deleteProfile,
  entryPin,
  entryReason,
  guardian,
  hashPin,
  keepProfile,
  recentAvatarsFor,
  removeGuardian,
  selectProfile,
  startupPinProfile,
  updateProfile,
  useActiveProfile,
  useProfiles,
} from './profiles';
import type {AvatarStyle, Profile} from './profiles';

// Seçici TMDB modüllerini de getirir: "Kim izliyor?" açılışına yük olmasın.
const loadPicker = () => import('./AvatarPicker');
const AvatarPicker = lazy(() => loadPicker().then(m => ({default: m.AvatarPicker})));

const TILE = 168;
/** Profil düzenleme ekranındaki seçili resim. */
const PREVIEW = 144;
/** Telefonda iki profil yan yana sığsın. */
const TILE_PHONE = 128;
const PHONE_QUERY = '(max-width: 45rem)';

/**
 * Kumandada odak ilk profile gelsin. Odak yoksa kumanda bu ekranda hiçbir şey
 * yapamaz; WebView sistem odağını geç alırsa (pencere `focus` olayı) yeniden oturtulur.
 */
function useFocusFirstTile(deps: unknown[]) {
  useEffect(() => {
    let frame = 0;
    let tries = 0;
    const focus = () => {
      const tv = isTvForced || document.documentElement.hasAttribute('data-tv');
      const idle = !document.activeElement || document.activeElement === document.body;
      if (!tv || !idle) return;
      const first = document.querySelector<HTMLElement>('[data-profile-tile] button');
      if (first) first.focus({preventScroll: true, focusVisible: true} as FocusOptions);
      // Profil resimleri ve döşemeler bir sonraki çizimde gelebilir.
      else if (tries++ < 30) frame = requestAnimationFrame(focus);
    };
    window.addEventListener('focus', focus);
    const splashUp = document.querySelector('#boot-splash:not(.is-done)');
    if (splashUp) window.addEventListener('oz-splash-done', focus, {once: true});
    else frame = requestAnimationFrame(focus);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('focus', focus);
      window.removeEventListener('oz-splash-done', focus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

function ProfileTile({
  label,
  image,
  name,
  badge,
  size = TILE,
  onClick,
}: {
  label: string;
  image: ReactNode;
  name: string;
  badge?: ReactNode;
  size?: number;
  onClick: () => void;
}) {
  return (
    <VStack gap={3} width={size} data-profile-tile="">
      <ClickableCard label={label} padding={0} width={size} variant="transparent" onClick={onClick}>
        <AspectRatio ratio={1} fit="cover">
          {image}
        </AspectRatio>
      </ClickableCard>
      <HStack gap={2} hAlign="center" vAlign="center">
        <Text type="large" color="secondary" maxLines={1}>
          {name}
        </Text>
        {badge}
      </HStack>
    </VStack>
  );
}

function ProfileEditor({profile, onDone}: {profile: Profile | null; onDone: () => void}) {
  const [name, setName] = useState(profile?.name ?? '');
  const t = useT();
  const [pick, setPick] = useState<{style: AvatarStyle; seed: string}>(() =>
    profile ? {style: profile.avatarStyle, seed: profile.avatarSeed} : avatarChoices(Date.now() % 997, 1)[0]!,
  );
  const [isPicking, setIsPicking] = useState(false);
  // Resim hangi yaş sınırıyla seçildi: sınır sıkılaşırsa film / dizi resmi klasiğe döner.
  const pickedAge = useRef(profile?.maxAge ?? 0);
  const [isAgeReset, setIsAgeReset] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Ebeveyn denetimi ve PIN.
  const [maxAge, setMaxAge] = useState(String(profile?.maxAge ?? 0));
  const [dailyMinutes, setDailyMinutes] = useState(String(profile?.dailyMinutes ?? 0));
  const [bedtime, setBedtime] = useState(profile?.bedtime ?? '');
  const [pin, setPin] = useState('');
  const [removePin, setRemovePin] = useState(false);
  const pinError = pin.length > 0 && !/^\d{4,8}$/.test(pin) ? 'PIN 4–8 rakam olmalı' : null;
  const isPhone = useMediaQuery(PHONE_QUERY, false);
  // Seçici önceden iner, düğmeye basınca beklemeden açılır.
  useEffect(() => void loadPicker().catch(() => undefined), []);
  const changeMaxAge = (value: string) => {
    setMaxAge(value);
    const limit = Number(value);
    if (pick.style !== 'title' || !limit || (pickedAge.current && limit >= pickedAge.current)) return;
    setPick(avatarChoices(Date.now() % 997, 1)[0]!);
    setIsAgeReset(true);
  };
  // PIN özeti beklenirken ikinci bir tık / Enter aynı profili iki kez oluşturmasın.
  const isSaving = useRef(false);

  const save = async () => {
    if (pinError || isSaving.current) return;
    isSaving.current = true;
    let hashed: string | undefined;
    try {
      hashed = pin ? await hashPin(pin) : undefined;
    } finally {
      isSaving.current = false;
    }
    const extras = {
      maxAge: Number(maxAge) || undefined,
      dailyMinutes: Number(dailyMinutes) || undefined,
      bedtime: bedtime || undefined,
      pin: pin ? hashed : removePin ? undefined : profile?.pin,
    };
    if (profile) updateProfile(profile.id, {name, avatarStyle: pick.style, avatarSeed: pick.seed, ...extras});
    else createProfile(name, pick.style, pick.seed, extras);
    onDone();
  };

  return (
    <Center minHeight="100dvh" padding={isPhone ? 4 : 8}>
      <VStack gap={6} maxWidth={760} width="100%">
        <Heading level={1} type="display-3">
          {profile ? 'Profili düzenle' : 'Profil ekle'}
        </Heading>
        <HStack gap={6} vAlign="center" wrap="wrap">
          <ClickableCard label={t('avatar.change')} padding={0} width={PREVIEW} variant="transparent" onClick={() => setIsPicking(true)}>
            <AspectRatio ratio={1} fit="cover">
              <AvatarImage style={pick.style} seed={pick.seed} size={PREVIEW} alt={t('avatar.current')} />
            </AspectRatio>
          </ClickableCard>
          <VStack gap={3} width={360} maxWidth="100%">
            <TextInput
              label="Ad"
              size="lg"
              value={name}
              placeholder="Örn. Ayşe, Çocuklar"
              onChange={value => setName(value.slice(0, 24))}
              onEnter={() => void save()}
            />
            <HStack>
              <Button
                label={t('avatar.change')}
                variant="secondary"
                icon={<Icon icon={PencilSimple} />}
                onClick={() => setIsPicking(true)}
              />
            </HStack>
          </VStack>
        </HStack>
        {isAgeReset && (
          <Text color="secondary" role="status">
            {t('avatar.ageReset')}
          </Text>
        )}
        <VStack gap={3}>
          <Text type="large" weight="semibold">
            Çocuk profili ve PIN
          </Text>
          <Grid columns={{minWidth: 220, max: 3}} gap={3}>
            <Selector
              label="Yaş sınırı"
              description="Sınırı aşan içerik bu profilde gizlenir."
              options={AGE_LIMITS.map(o => ({...o, value: String(o.value)}))}
              value={maxAge}
              onChange={v => changeMaxAge(v ?? '0')}
            />
            <Selector
              label="Günlük süre"
              description="Dolunca oynatma durur."
              options={DAILY_LIMITS.map(o => ({...o, value: String(o.value)}))}
              value={dailyMinutes}
              onChange={v => setDailyMinutes(v ?? '0')}
            />
            <Selector
              label="Yatma saati"
              description="Bu saatten sabah 06:00’ya kadar izlenemez."
              options={BEDTIMES}
              value={bedtime}
              onChange={v => setBedtime(v ?? '')}
            />
          </Grid>
          <HStack gap={3} vAlign="end" wrap="wrap">
            <VStack width={260} maxWidth="100%">
              <TextInput
                label={profile?.pin && !removePin ? 'PIN’i değiştir' : 'PIN (isteğe bağlı)'}
                description="Bu profile girerken sorulur. Çocukların açmaması gereken profillere koy."
                type="password"
                inputMode="numeric"
                placeholder="4–8 rakam"
                value={pin}
                onChange={value => setPin(value.replace(/\D/g, '').slice(0, 8))}
                status={pinError ? {type: 'error', message: pinError} : undefined}
              />
            </VStack>
            {profile?.pin && (
              <Button
                label={removePin ? 'PIN kaldırılacak (geri al)' : 'PIN’i kaldır'}
                variant={removePin ? 'secondary' : 'ghost'}
                onClick={() => setRemovePin(r => !r)}
              />
            )}
          </HStack>
        </VStack>
        <HStack gap={3} wrap="wrap">
          <Button label="Kaydet" variant="primary" size="lg" onClick={() => void save()} />
          <Button label="Vazgeç" variant="secondary" size="lg" onClick={onDone} />
          {profile && profile.id !== MAIN_PROFILE_ID && (
            <Button
              label={confirmDelete ? 'Evet, profili ve verilerini sil' : 'Profili sil'}
              variant="destructive"
              size="lg"
              icon={<Icon icon={Trash} />}
              onClick={() => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  return;
                }
                deleteProfile(profile.id);
                onDone();
              }}
            />
          )}
        </HStack>
        {confirmDelete && (
          <Text color="secondary">
            Bu profilin izleme geçmişi, listeleri ve favorileri silinir. Geri alınamaz.
            {profile?.pin && ' Cihazdaki ebeveyn PIN’i yine geçerli kalır.'}
          </Text>
        )}
        {isPicking && (
          <Suspense fallback={null}>
            <AvatarPicker
              current={pick}
              name={name.trim()}
              recent={recentAvatarsFor(profile, Number(maxAge) || 0)}
              maxAge={Number(maxAge) || 0}
              onPick={next => {
                setPick(next);
                pickedAge.current = Number(maxAge) || 0;
                setIsAgeReset(false);
              }}
              onClose={() => setIsPicking(false)}
            />
          </Suspense>
        )}
      </VStack>
    </Center>
  );
}

interface Asking {
  /** Beklenen PIN'in özeti. */
  pin: string;
  /** PIN'in sahibi olan profil; artık yoksa adsız. */
  owner?: string;
  reason: string;
  then: () => void;
}

/** PIN sorar; doğruysa `onOk`. */
function PinPrompt({pin: expected, owner, reason, onOk, onCancel}: Omit<Asking, 'then'> & {onOk: () => void; onCancel: () => void}) {
  const [pin, setPin] = useState('');
  const [isWrong, setIsWrong] = useState(false);
  const isPhone = useMediaQuery(PHONE_QUERY, false);
  // Kumandanın Geri / klavyenin Esc tuşu PIN ekranından çıkarır.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  const check = async () => {
    // Enter, düğme kapalıyken de buraya gelir: eksik PIN'i yanlış sayma.
    if (pin.length < 4) return;
    if ((await hashPin(pin)) === expected) onOk();
    else {
      setIsWrong(true);
      setPin('');
    }
  };
  return (
    <Center minHeight="100dvh" padding={isPhone ? 4 : 8}>
      <VStack gap={5} width={360} maxWidth="100%" hAlign="center">
        <Icon icon={Lock} size="lg" color="secondary" />
        <Heading level={1} type="display-3">
          PIN gir
        </Heading>
        <Text color="secondary">{reason}</Text>
        <TextInput
          label={owner ? `${owner} profilinin PIN’i` : 'Ebeveyn PIN’i'}
          type="password"
          inputMode="numeric"
          size="lg"
          hasAutoFocus
          value={pin}
          onChange={value => {
            setPin(value.replace(/\D/g, '').slice(0, 8));
            setIsWrong(false);
          }}
          onEnter={() => void check()}
          status={isWrong ? {type: 'error', message: 'PIN yanlış'} : undefined}
        />
        <HStack gap={3}>
          <Button label="Devam" variant="primary" size="lg" isDisabled={pin.length < 4} onClick={() => void check()} />
          <Button label="Vazgeç" variant="secondary" size="lg" onClick={onCancel} />
        </HStack>
      </VStack>
    </Center>
  );
}

/** Başka cihazda silinen profil burada kullanıcıya sorulmadan kaldırılmaz. */
function DeletedElsewhere({profile, onKeep, onDelete, onCancel}: {profile: Profile; onKeep: () => void; onDelete: () => void; onCancel: () => void}) {
  const isPhone = useMediaQuery(PHONE_QUERY, false);
  return (
    <Center minHeight="100dvh" padding={isPhone ? 4 : 8}>
      <VStack gap={5} width={480} maxWidth="100%" hAlign="center">
        <Icon icon={Trash} size="lg" color="secondary" />
        <Heading level={1} type="display-3">
          {profile.name} başka bir cihazda silindi
        </Heading>
        <Text color="secondary">
          Silersen bu cihazdaki izleme geçmişi ve listeleri de gider. Tutarsan profil öteki cihazlara geri döner.
        </Text>
        <HStack gap={3} wrap="wrap" hAlign="center">
          <Button label="Profili tut" variant="primary" size="lg" onClick={onKeep} />
          <Button label="Bu cihazdan da sil" variant="destructive" size="lg" icon={<Icon icon={Trash} />} onClick={onDelete} />
          <Button label="Vazgeç" variant="secondary" size="lg" onClick={onCancel} />
        </HStack>
      </VStack>
    </Center>
  );
}

/**
 * Netflix'teki gibi "Kim izliyor?" ekranı. Profil seçilene kadar uygulama
 * yüklenmez; böylece geçmiş ve listeler doğrudan seçilen profilden okunur.
 * Tek profil varsa ekran atlanır (bkz. profiles.ts); "Profil değiştir" yine açar.
 */
export function ProfileGate({children}: {children: () => ReactNode}) {
  const active = useActiveProfile();
  const profiles = useProfiles();
  const open = (profile: Profile) => (profile.deletedElsewhere ? setDeciding(profile) : selectProfile(profile.id));
  function entry(profile: Profile, pin: string): Asking {
    const owner = profile.pin ? profile.name : guardian()?.name;
    return {pin, owner, reason: entryReason(profile), then: () => open(profile)};
  }
  const [isManaging, setIsManaging] = useState(false);
  const [editing, setEditing] = useState<Profile | null | 'new'>(null);
  // Tek profil PIN'liyse "Kim izliyor?" atlanır, doğrudan PIN sorulur; Vazgeç seçim ekranına döner.
  const [asking, setAsking] = useState<Asking | null>(() => {
    const profile = startupPinProfile();
    return profile && entry(profile, entryPin(profile)!);
  });
  /** Başka cihazda silinmiş, kalıp kalmayacağı sorulan profil. */
  const [deciding, setDeciding] = useState<Profile | null>(null);
  useFocusFirstTile([isManaging, editing, profiles.length, asking, deciding]);
  const isPhone = useMediaQuery(PHONE_QUERY, false);
  const tile = isPhone ? TILE_PHONE : TILE;
  // Profil seçilmemişse "Kim izliyor?" ekranı hazır demektir.
  useEffect(() => {
    if (!active) hideSplash();
  }, [active]);

  if (active) return <>{children()}</>;

  if (asking) {
    return (
      <PinPrompt
        pin={asking.pin}
        owner={asking.owner}
        reason={asking.reason}
        onOk={() => {
          const next = asking.then;
          setAsking(null);
          next();
        }}
        onCancel={() => setAsking(null)}
      />
    );
  }
  if (deciding) {
    return (
      <DeletedElsewhere
        profile={deciding}
        onKeep={() => {
          keepProfile(deciding.id);
          selectProfile(deciding.id);
        }}
        onDelete={() => {
          deleteProfile(deciding.id);
          setDeciding(null);
        }}
        onCancel={() => setDeciding(null)}
      />
    );
  }
  // Profilleri yönetmek (sınırları değiştirmek, profil eklemek) cihazın ebeveyn PIN'ini ister.
  const guard = guardian();
  const guarded = (then: () => void) =>
    guard ? setAsking({pin: guard.pin, owner: guard.name, reason: 'Profilleri yönetmek için ebeveyn PIN’i gerekli.', then}) : then();
  const enter = (profile: Profile) => {
    const pin = entryPin(profile);
    if (pin) setAsking(entry(profile, pin));
    else open(profile);
  };

  if (editing) {
    return (
      <ProfileEditor
        profile={editing === 'new' ? null : editing}
        onDone={() => setEditing(null)}
      />
    );
  }

  return (
    <Center minHeight="100dvh" padding={isPhone ? 4 : 8}>
      <VStack gap={isPhone ? 6 : 10} hAlign="center">
        <VStack gap={2} hAlign="center">
          <Heading level={1} type="display-2">
            {isManaging ? 'Profilleri yönet' : 'Kim izliyor?'}
          </Heading>
          {isManaging && <Text color="secondary">Düzenlemek istediğin profili seç.</Text>}
        </VStack>
        <HStack gap={isPhone ? 4 : 6} wrap="wrap" hAlign="center">
          {profiles.map(profile => (
            <ProfileTile
              key={profile.id}
              size={tile}
              label={isManaging ? `${profile.name} profilini düzenle` : `${profile.name} olarak izle`}
              name={profile.name}
              image={<AvatarImage style={profile.avatarStyle} seed={profile.avatarSeed} size={tile} alt="" />}
              badge={
                isManaging ? (
                  <Icon icon={PencilSimple} color="secondary" />
                ) : entryPin(profile) ? (
                  <Icon icon={Lock} color="secondary" />
                ) : undefined
              }
              onClick={() => (isManaging ? setEditing(profile) : enter(profile))}
            />
          ))}
          {profiles.length < MAX_PROFILES && (
            <ProfileTile
              label="Profil ekle"
              size={tile}
              name="Profil ekle"
              image={
                <Center>
                  <Icon icon={Plus} size="lg" color="secondary" />
                </Center>
              }
              onClick={() => guarded(() => setEditing('new'))}
            />
          )}
        </HStack>
        <HStack gap={3} wrap="wrap" hAlign="center">
          <Button
            label={isManaging ? 'Bitti' : 'Profilleri yönet'}
            variant={isManaging ? 'primary' : 'secondary'}
            size="lg"
            onClick={() => (isManaging ? setIsManaging(false) : guarded(() => setIsManaging(true)))}
          />
          {/* PIN'in sahibi profil silinmiş: başka yerden kaldırılamaz. */}
          {isManaging && guard && !guard.name && (
            <Button
              label="Ebeveyn PIN’ini kaldır"
              variant="secondary"
              size="lg"
              onClick={() => {
                removeGuardian();
                setIsManaging(false);
              }}
            />
          )}
        </HStack>
      </VStack>
    </Center>
  );
}
