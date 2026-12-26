import {Avatar} from '@astryxdesign/core/Avatar';
import {Button} from '@astryxdesign/core/Button';

import {useAvatarUri} from './avatars';
import {NavItem} from './Navigation';
import {switchProfile, useActiveProfile} from './profiles';
import styles from './avatarPicker.module.css';

/** Seçili profilin resmi ve adı; basınca "Kim izliyor?" ekranına döner. */
export function ProfileSwitcher({size = 'md'}: {size?: 'md' | 'lg'}) {
  const profile = useActiveProfile();
  const avatar = useAvatarUri(profile?.avatarStyle ?? 'adventurer', profile?.avatarSeed ?? '', 32);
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

/** Üst menüdeki profil düğmesi. */
export function ProfileNavItem() {
  const profile = useActiveProfile();
  const avatar = useAvatarUri(profile?.avatarStyle ?? 'adventurer', profile?.avatarSeed ?? '', 32);
  if (!profile) return null;
  return (
    <NavItem iconOnly
      label={`Profil değiştir · ${profile.name}`}
      media={<Avatar className={styles.face} src={avatar || undefined} name={profile.name} size={32} shape="rounded" tooltip={false} />}
      onClick={switchProfile}
    />
  );
}
