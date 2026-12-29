import {forwardRef, useEffect, useState} from 'react';
import type {ReactNode} from 'react';
import {Icon} from '@astryxdesign/core/Icon';
import {Avatar} from '@astryxdesign/core/Avatar';
import {SideNav, SideNavCollapseButton, SideNavHeading, SideNavItem, SideNavSection} from '@astryxdesign/core/SideNav';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import type {Icon as PhosphorIcon, IconProps} from '@phosphor-icons/react';
import {GearSix} from '@phosphor-icons/react';

import {useAvatarUri} from './avatars';
import {enableLiteGlass, isLowEndDevice} from './liquidGlass';
import {switchProfile, useActiveProfile} from './profiles';
import avatarStyles from './avatarPicker.module.css';

export interface SidebarItem {
  id: string;
  label: string;
  icon: PhosphorIcon;
  isSelected?: boolean;
  isDisabled?: boolean;
  /** Satırın sonundaki sayı ya da kısayol. */
  end?: ReactNode;
  onClick: () => void;
}

/** Seçili satırın dolu simgesi; bileşen kimliği çizimler arasında değişmesin diye saklanır. */
const filledIcons = new Map<PhosphorIcon, PhosphorIcon>();
function filled(icon: PhosphorIcon): PhosphorIcon {
  let solid = filledIcons.get(icon);
  if (!solid) {
    const Outline = icon;
    solid = forwardRef<SVGSVGElement, IconProps>((props, ref) => <Outline {...props} ref={ref} weight="fill" />) as PhosphorIcon;
    filledIcons.set(icon, solid);
  }
  return solid;
}

const COLLAPSED_KEY = 'ozgurceizle.sidebarCollapsed';

function readCollapsed(): boolean | null {
  try {
    const saved = window.localStorage.getItem(COLLAPSED_KEY);
    return saved === null ? null : saved === '1';
  } catch {
    return null;
  }
}

/**
 * Bilgisayar ve tablet: sayfanın solunda sabit duran ana menü. Dar pencerede yalnız
 * simgelere iner; kullanıcının daraltma seçimi cihazda hatırlanır.
 */
export function Sidebar({groups, settingsLabel, onSettings}: {
  groups: {title: string; isTitleHidden?: boolean; items: SidebarItem[]}[];
  settingsLabel: string;
  onSettings: () => void;
}) {
  const isWide = useMediaQuery('(min-width: 75rem)', true);
  const [picked, setPicked] = useState(readCollapsed);
  const profile = useActiveProfile();
  const avatar = useAvatarUri(profile?.avatarStyle ?? 'adventurer', profile?.avatarSeed ?? '', 32);
  useEffect(() => {
    if (isLowEndDevice()) enableLiteGlass();
  }, []);
  const collapse = (next: boolean) => {
    setPicked(next);
    try {
      window.localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      /* gizli mod / kota */
    }
  };

  const isCollapsed = !isWide || picked === true;

  return (
    <SideNav
      collapsible={{isCollapsed, onCollapsedChange: collapse, hasButton: false}}
      header={<SideNavHeading heading="Özgürce İzle" icon={<img src="./logo.svg" width={32} height={32} alt="" />} />}
      footer={
        <>
          <SideNavItem size="lg" label={settingsLabel} icon={<Icon icon={GearSix} />} onClick={onSettings} />
          {profile && (
            <SideNavItem
              size="lg"
              label={profile.name}
              aria-label={`Profil değiştir · ${profile.name}`}
              icon={<Avatar className={avatarStyles.face} src={avatar || undefined} name={profile.name} size={24} shape="rounded" tooltip={false} />}
              onClick={switchProfile}
            />
          )}
          {isWide && <SideNavCollapseButton label={isCollapsed ? 'Menüyü genişlet' : 'Menüyü daralt'} />}
        </>
      }>
      {groups.filter(group => group.items.length > 0).map(group => (
        <SideNavSection key={group.title} title={group.title} isHeaderHidden={group.isTitleHidden}>
          {group.items.map(item => (
            <SideNavItem
              key={item.id}
              size="lg"
              label={item.label}
              icon={<Icon icon={item.icon} />}
              selectedIcon={<Icon icon={filled(item.icon)} />}
              isSelected={item.isSelected}
              isDisabled={item.isDisabled}
              endContent={item.end}
              onClick={item.onClick}
            />
          ))}
        </SideNavSection>
      ))}
    </SideNav>
  );
}
