import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {HStack} from '@astryxdesign/core/Stack';
import {Link} from '@astryxdesign/core/Link';
import {Text} from '@astryxdesign/core/Text';

import type {YoutubeVideo} from './youtube';
import styles from './detail.module.css';

/**
 * Resmî YouTube kanallarındaki film ve bölümler YouTube'un kendi oynatıcısında açılır:
 * akış çıkarılmaz, reklamlar ve sayaçlar kanal sahibine işler.
 */
export function YoutubeDialog({video, onClose}: {video: YoutubeVideo; onClose: () => void}) {
  return (
    <Dialog isOpen width={1100} maxHeight="92dvh" onOpenChange={open => !open && onClose()}>
      <DialogHeader title={video.title} onOpenChange={open => !open && onClose()} />
      <iframe
        className={styles.trailer}
        src={`https://www.youtube.com/embed/${video.id}?autoplay=1&rel=0`}
        title={video.title}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        referrerPolicy="strict-origin-when-cross-origin"
        allowFullScreen
      />
      <HStack gap={2} padding={2} hAlign="end">
        <Text type="supporting" color="secondary">
          Video açılmıyorsa:{' '}
          <Link href={`https://www.youtube.com/watch?v=${video.id}`} isExternalLink target="_blank">
            YouTube’da aç
          </Link>
        </Text>
      </HStack>
    </Dialog>
  );
}
