import {useEffect, useMemo, useState} from 'react';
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
import {ArrowsClockwise, PencilSimple, Plus, Trash} from '@phosphor-icons/react';

import {avatarChoices, avatarUri} from './avatars';
import {
  MAIN_PROFILE_ID,
  MAX_PROFILES,
  createProfile,
  deleteProfile,
  selectProfile,
  updateProfile,
  useActiveProfile,
  useProfiles,
} from './profiles';
import type {AvatarStyle, Profile} from './profiles';

const TILE = 168;

/** Kumandada ilk açılışta odak ilk profile gelsin. */
function useFocusFirstTile(deps: unknown[]) {
  useEffect(() => {
    const t = window.setTimeout(() => {
      const first = document.querySelector<HTMLElement>('[data-profile-tile] button, [data-profile-tile]');
      first?.focus({preventScroll: true});
    }, 80);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

function ProfileTile({
  label,
  image,
  name,
  badge,
  onClick,
}: {
  label: string;
  image: ReactNode;
  name: string;
  badge?: ReactNode;
  onClick: () => void;
}) {
  return (
    <VStack gap={3} width={TILE} data-profile-tile="">
      <ClickableCard label={label} padding={0} width={TILE} variant="transparent" onClick={onClick}>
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
  const [round, setRound] = useState(0);
  const [pick, setPick] = useState<{style: AvatarStyle; seed: string}>(() =>
    profile ? {style: profile.avatarStyle, seed: profile.avatarSeed} : avatarChoices(Date.now() % 997, 1)[0]!,
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const choices = useMemo(() => avatarChoices(round), [round]);

  const save = () => {
    if (profile) updateProfile(profile.id, {name, avatarStyle: pick.style, avatarSeed: pick.seed});
    else createProfile(name, pick.style, pick.seed);
    onDone();
  };

  return (
    <Center minHeight="100dvh" padding={8}>
      <VStack gap={6} maxWidth={760} width="100%">
        <Heading level={1} type="display-3">
          {profile ? 'Profili düzenle' : 'Profil ekle'}
        </Heading>
        <HStack gap={6} vAlign="center" wrap="wrap">
          <VStack width={128}>
            <AspectRatio ratio={1} fit="cover">
              <img src={avatarUri(pick.style, pick.seed)} alt="Seçili profil resmi" />
            </AspectRatio>
          </VStack>
          <VStack gap={2} width={360} maxWidth="100%">
            <TextInput
              label="Ad"
              size="lg"
              value={name}
              placeholder="Örn. Ayşe, Çocuklar"
              onChange={value => setName(value.slice(0, 24))}
              onEnter={save}
            />
          </VStack>
        </HStack>
        <VStack gap={3}>
          <HStack gap={3} vAlign="center" justify="between">
            <Text type="large" weight="semibold">
              Profil resmi seç
            </Text>
            <Button
              label="Başka resimler"
              variant="ghost"
              icon={<Icon icon={ArrowsClockwise} />}
              onClick={() => setRound(r => r + 1)}
            />
          </HStack>
          <Grid columns={{minWidth: 72, max: 6}} gap={3}>
            {choices.map(choice => {
              const isSelected = choice.style === pick.style && choice.seed === pick.seed;
              return (
                <ClickableCard
                  key={`${choice.style}-${choice.seed}`}
                  label={isSelected ? 'Seçili profil resmi' : 'Bu profil resmini seç'}
                  padding={0}
                  variant={isSelected ? 'blue' : 'transparent'}
                  elevation={isSelected ? 'med' : 'none'}
                  onClick={() => setPick(choice)}>
                  <AspectRatio ratio={1} fit="cover">
                    <img src={avatarUri(choice.style, choice.seed)} alt="" />
                  </AspectRatio>
                </ClickableCard>
              );
            })}
          </Grid>
        </VStack>
        <HStack gap={3} wrap="wrap">
          <Button label="Kaydet" variant="primary" size="lg" onClick={save} />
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
          </Text>
        )}
      </VStack>
    </Center>
  );
}

/**
 * Netflix'teki gibi "Kim izliyor?" ekranı. Profil seçilene kadar uygulama
 * yüklenmez; böylece geçmiş ve listeler doğrudan seçilen profilden okunur.
 */
export function ProfileGate({children}: {children: () => ReactNode}) {
  const active = useActiveProfile();
  const profiles = useProfiles();
  const [isManaging, setIsManaging] = useState(false);
  const [editing, setEditing] = useState<Profile | null | 'new'>(null);
  useFocusFirstTile([isManaging, editing, profiles.length]);

  if (active) return <>{children()}</>;

  if (editing) {
    return (
      <ProfileEditor
        profile={editing === 'new' ? null : editing}
        onDone={() => setEditing(null)}
      />
    );
  }

  return (
    <Center minHeight="100dvh" padding={8}>
      <VStack gap={10} hAlign="center">
        <VStack gap={2} hAlign="center">
          <Heading level={1} type="display-2">
            {isManaging ? 'Profilleri yönet' : 'Kim izliyor?'}
          </Heading>
          {isManaging && <Text color="secondary">Düzenlemek istediğin profili seç.</Text>}
        </VStack>
        <HStack gap={6} wrap="wrap" hAlign="center">
          {profiles.map(profile => (
            <ProfileTile
              key={profile.id}
              label={isManaging ? `${profile.name} profilini düzenle` : `${profile.name} olarak izle`}
              name={profile.name}
              image={<img src={avatarUri(profile.avatarStyle, profile.avatarSeed)} alt="" />}
              badge={isManaging ? <Icon icon={PencilSimple} color="secondary" /> : undefined}
              onClick={() => (isManaging ? setEditing(profile) : selectProfile(profile.id))}
            />
          ))}
          {profiles.length < MAX_PROFILES && (
            <ProfileTile
              label="Profil ekle"
              name="Profil ekle"
              image={
                <Center>
                  <Icon icon={Plus} size="lg" color="secondary" />
                </Center>
              }
              onClick={() => setEditing('new')}
            />
          )}
        </HStack>
        <Button
          label={isManaging ? 'Bitti' : 'Profilleri yönet'}
          variant={isManaging ? 'primary' : 'secondary'}
          size="lg"
          onClick={() => setIsManaging(m => !m)}
        />
      </VStack>
    </Center>
  );
}
