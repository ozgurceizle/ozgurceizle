import {Heading, Text} from '@astryxdesign/core/Text';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Icon} from '@astryxdesign/core/Icon';
import {useToast} from '@astryxdesign/core/Toast';
import {BookmarkSimple, Heart, Plus} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {useDraggedItem, useDropTarget} from './dnd';
import {FAVORITES_ID, addToList, useLists} from './lists';
import type {UserList} from './lists';
import styles from './dnd.module.css';

function ListTarget({list}: {list: UserList}) {
  const showToast = useToast();
  const target = useDropTarget(item => {
    addToList(list.id, item);
    showToast({body: `“${item.title}” → ${list.name}`, uniqueID: 'drop-list'});
  });
  return (
    <div className={styles.target} data-over={target.isOver} {...target.props}>
      <HStack gap={3} vAlign="center">
        <Icon icon={list.id === FAVORITES_ID ? Heart : BookmarkSimple} />
        <VStack gap={0}>
          <Text weight="semibold" maxLines={1}>{list.name}</Text>
          <Text type="supporting" color="secondary">{`${list.entries.length} içerik`}</Text>
        </VStack>
      </HStack>
    </div>
  );
}

function NewListTarget({onNewList}: {onNewList: (item: MediaItem) => void}) {
  const target = useDropTarget(onNewList);
  return (
    <div className={styles.target} data-over={target.isOver} {...target.props}>
      <HStack gap={3} vAlign="center">
        <Icon icon={Plus} />
        <Text weight="semibold">Yeni listeye</Text>
      </HStack>
    </div>
  );
}

/**
 * Bir kart sürüklenmeye başlayınca sağ kenardan açılan "Listeye bırak"
 * çekmecesi. Kart bir listenin üstüne bırakılınca o listeye eklenir.
 */
export function ListDropDrawer({onNewList}: {onNewList: (item: MediaItem) => void}) {
  const dragged = useDraggedItem();
  const lists = useLists();
  if (!dragged) return null;
  return (
    <div className={styles.drawer} role="region" aria-label="Listeye bırak">
      <VStack gap={3}>
        <Heading level={3}>Listeye bırak</Heading>
        <Text type="supporting" color="secondary" maxLines={2}>
          {dragged.title}
        </Text>
        {lists.map(l => (
          <ListTarget key={l.id} list={l} />
        ))}
        <NewListTarget onNewList={onNewList} />
      </VStack>
    </div>
  );
}
