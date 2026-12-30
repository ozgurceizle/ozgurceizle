import {forwardRef, useEffect, useLayoutEffect} from 'react';
import type {ButtonHTMLAttributes, ReactNode} from 'react';
import {Icon} from '@astryxdesign/core/Icon';
import {Text} from '@astryxdesign/core/Text';
import type {Icon as PhosphorIcon} from '@phosphor-icons/react';
import {enableLiteGlass, isLowEndDevice} from './liquidGlass';
import styles from './navigation.module.css';

interface NavigationProps {
  label: string;
  children?: ReactNode;
  mobile?: boolean;
  onHome?: () => void;
  actions?: ReactNode;
}

export function Navigation({label, children, mobile, onHome, actions}: NavigationProps) {
  useEffect(() => {
    if (!mobile && isLowEndDevice()) enableLiteGlass();
  }, [mobile]);

  // Kabuğun stilleri (navigation.module.css) hangi çubukların göründüğünü buradan bilir.
  useLayoutEffect(() => {
    const {classList} = document.documentElement;
    const name = mobile ? 'has-bottom-nav' : 'has-top-nav';
    classList.add(name);
    return () => classList.remove(name);
  }, [mobile]);

  if (mobile) return <nav className={styles.bottom} aria-label={label}>{children}</nav>;
  return (
    <nav className={styles.header} aria-label={label}>
      <button type="button" className={styles.brand} onClick={onHome} aria-label="Özgürce İzle, ana sayfa" title="Ana sayfa">
        <img src="./logo.svg" width={36} height={36} alt="" />
        <Text type="large" weight="bold" color="inherit">Özgürce İzle</Text>
      </button>
      {children}
      <section className={styles.tools}>{actions}</section>
    </nav>
  );
}

type ItemProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  label: string;
  icon?: PhosphorIcon;
  media?: ReactNode;
  iconOnly?: boolean;
  shortcut?: string;
  isSelected?: boolean;
};

export const NavItem = forwardRef<HTMLButtonElement, ItemProps>(function NavItem(
  {label, icon, media, isSelected, iconOnly, shortcut, className, title, ...rest}, ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      aria-label={label}
      title={title ?? (iconOnly ? label : undefined)}
      aria-current={isSelected ? 'page' : undefined}
      aria-keyshortcuts={shortcut}
      className={`${styles.item} ${className ?? ''}`}>
      {media ?? (icon && <Icon icon={icon} size={iconOnly ? 'lg' : 'md'} />)}
      {!iconOnly && label}
      {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
    </button>
  );
});
