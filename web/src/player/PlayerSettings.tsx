import { useState } from 'react';
import type { ReactNode } from 'react';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import {
  DropdownMenu, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSubMenu,
} from '@astryxdesign/core/DropdownMenu';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { IconButton } from '@astryxdesign/core/IconButton';
import { List, ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { CaretRight, Check } from '@phosphor-icons/react';
import styles from './player.module.css';

export interface SettingsOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

/** Ayar menüsünün bir bölümü: kalite, altyazı, ses, hız … Tek seçimlik. */
export interface SettingsSection {
  id: string;
  label: string;
  icon?: ReactNode;
  value: string;
  options: SettingsOption[];
  onChange: (value: string) => void;
  /** İsteğe bağlı kısa açıklama/ipucu (ör. Bluetooth gecikme notu). */
  hint?: string;
}

export interface PlayerSettingsProps {
  sections: SettingsSection[];
  /** Tetikleyici düğmenin erişilebilir adı ve sayfanın başlığı. */
  label: string;
  icon: ReactNode;
  onOpenChange?: (open: boolean) => void;
  /** Masaüstü açılır menünün yeri. */
  placement?: 'above' | 'below';
  className?: string;
  /** Tetikleyici düğmenin içeriği yerine özel metin (ör. "1,5×"). */
  triggerContent?: ReactNode;
}

const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';

function currentLabel(section: SettingsSection): string {
  return section.options.find((option) => option.value === section.value)?.label ?? '';
}

/**
 * Oynatıcı ayarları. Fareyle: Astryx açılır menüsü (bölümler yan menü olarak).
 * Dokunmatikte: alttan açılan sayfa; bölüme dokununca üstüne seçenek sayfası açılır,
 * seçim yapılınca ikisi birden kapanır.
 *
 * Her iki yüzey de tarayıcının üst katmanında açılır (popover/dialog), bu yüzden
 * oynatıcı tam ekrandayken de görünür.
 */
export default function PlayerSettings({
  sections, label, icon, onOpenChange, placement = 'above', className, triggerContent,
}: PlayerSettingsProps) {
  const isTouch = useMediaQuery(TOUCH_QUERY, false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sectionId, setSectionId] = useState<string | null>(null);
  const visible = sections.filter((section) => section.options.length > 0);
  if (!visible.length) return null;

  const single = visible.length === 1 ? visible[0] : undefined;
  const active = single ?? visible.find((section) => section.id === sectionId);
  const triggerClass = [styles.control, className].filter(Boolean).join(' ');

  const changeMenu = (open: boolean) => { setMenuOpen(open); onOpenChange?.(open); };
  const changeSheet = (open: boolean) => {
    setSheetOpen(open);
    if (!open) setSectionId(null);
    onOpenChange?.(open);
  };
  const choose = (section: SettingsSection, value: string) => {
    section.onChange(value);
    changeSheet(false);
  };

  if (isTouch) {
    const optionList = (section: SettingsSection) => (
      <>
        {section.hint && (
          <div style={{ padding: '0 16px 8px' }}>
            <Text type="supporting" color="secondary">{section.hint}</Text>
          </div>
        )}
        <List density="spacious">
          {section.options.map((option) => {
            const selected = option.value === section.value;
            return (
              <ListItem
                key={option.value}
                label={option.label}
                description={option.description}
                isSelected={selected}
                isDisabled={option.disabled}
                endContent={selected ? <Check size={18} weight="bold" aria-hidden="true" /> : undefined}
                onClick={() => { if (!option.disabled) choose(section, option.value); }}
              />
            );
          })}
        </List>
      </>
    );

    return (
      <>
        {triggerContent ? (
          <button type="button" className={`${triggerClass} ${styles.textButton} ${styles.rate}`} aria-label={label} aria-haspopup="dialog" aria-expanded={sheetOpen} onClick={() => changeSheet(true)}>
            {triggerContent}
          </button>
        ) : (
          <IconButton className={triggerClass} variant="ghost" size="lg" label={label} icon={icon} onClick={() => changeSheet(true)} />
        )}
        <BottomSheet isOpen={sheetOpen} onOpenChange={changeSheet} label={label} height="hug" padding={0}>
          <div className={styles.sheetBody}>
            <span className={styles.sheetTitle}><Text type="label" weight="semibold">{single ? single.label : label}</Text></span>
            {single ? optionList(single) : (
              <List density="spacious">
                {visible.map((section) => (
                  <ListItem
                    key={section.id}
                    label={section.label}
                    description={currentLabel(section)}
                    startContent={section.icon}
                    endContent={<CaretRight size={16} aria-hidden="true" />}
                    onClick={() => setSectionId(section.id)}
                  />
                ))}
              </List>
            )}
          </div>
          {!single && (
            <BottomSheet
              isOpen={Boolean(active)}
              onOpenChange={(open) => { if (!open) setSectionId(null); }}
              label={active?.label ?? label}
              height="hug"
              padding={0}
            >
              {active ? (
                <div className={styles.sheetBody}>
                  <span className={styles.sheetTitle}><Text type="label" weight="semibold">{active.label}</Text></span>
                  {optionList(active)}
                </div>
              ) : <Text color="secondary">Seçenek yok</Text>}
            </BottomSheet>
          )}
        </BottomSheet>
      </>
    );
  }

  const radioGroup = (section: SettingsSection) => (
    <DropdownMenuRadioGroup
      value={section.value}
      onChange={(nextValue: string) => {
        const picked = section.options.find((option) => option.value === nextValue);
        if (!picked?.disabled) section.onChange(nextValue);
      }}
      label={section.label}
    >
      {section.options.map((option) => (
        <DropdownMenuRadioItem
          key={option.value}
          value={option.value}
          label={option.label}
          description={option.description}
          isDisabled={option.disabled}
        />
      ))}
    </DropdownMenuRadioGroup>
  );

  return (
    <DropdownMenu
      isMenuOpen={menuOpen}
      onOpenChange={changeMenu}
      placement={placement}
      alignment="end"
      menuWidth={240}
      menuMaxHeight={420}
      renderTrigger={(trigger) => (triggerContent ? (
        <button {...trigger} type="button" className={`${triggerClass} ${styles.textButton} ${styles.rate}`} aria-label={label}>
          {triggerContent}
        </button>
      ) : (
        <IconButton {...trigger} className={triggerClass} variant="ghost" size="lg" label={label} icon={icon} tooltip={label} />
      ))}
    >
      {single ? radioGroup(single) : visible.map((section) => (
        <DropdownMenuSubMenu key={section.id} label={section.label} description={currentLabel(section)} icon={section.icon} menuWidth={200}>
          {radioGroup(section)}
        </DropdownMenuSubMenu>
      ))}
    </DropdownMenu>
  );
}
