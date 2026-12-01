import {Avatar} from '@astryxdesign/core/Avatar';
import {Button} from '@astryxdesign/core/Button';

import {useAvatarUri} from './avatars';
import {switchProfile, useActiveProfile} from './profiles';

/** Seçili profilin resmi ve adı; basınca "Kim izliyor?" ekranına döner. */
export function ProfileSwitcher({size = 'md'}: {size?: 'md' | 'lg'}) {
  const profile = useActiveProfile();
  const avatar = useAvatarUri(profile?.avatarStyle ?? 'adventurer', profile?.avatarSeed ?? '');
  if (!profile) return null;
  return (
    <Button
      label={profile.name}
      tooltip="Profil değiştir"
      variant="ghost"
      size={size}
      icon={
        <Avatar
          src={avatar || undefined}
          name={profile.name}
          size={size === 'lg' ? 32 : 24}
          shape="rounded"
          tooltip={false}
        />
      }
      onClick={switchProfile}
    />
  );
}
