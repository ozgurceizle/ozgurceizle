import {useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Text} from '@astryxdesign/core/Text';
import {DropdownMenu} from '@astryxdesign/core/DropdownMenu';
import {Icon} from '@astryxdesign/core/Icon';
import {useToast} from '@astryxdesign/core/Toast';
import {BookmarkSimple, Check, Plus} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {addToList, createList, toggleInList, useListIdsFor, useLists} from './lists';

/** Small dialog that asks for a list name (new list or rename). */
export function ListNameDialog({
  title,
  initialName = '',
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  initialName?: string;
  confirmLabel: string;
  onConfirm: (name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(initialName);
  const submit = () => {
    if (!name.trim()) return;
    onConfirm(name.trim());
    onClose();
  };
  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={420}>
      <Layout
        header={<DialogHeader title={title} onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={2}>
              <Text weight="semibold">Liste adı</Text>
              <TextInput
                label="Liste adı"
                isLabelHidden
                value={name}
                onChange={setName}
                onEnter={submit}
                placeholder="Örn. Hafta sonu filmleri"
                hasAutoFocus
                width="100%"
              />
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label="Vazgeç" variant="secondary" onClick={onClose} />
              <Button label={confirmLabel} variant="primary" isDisabled={!name.trim()} onClick={submit} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

/**
 * "Listeye ekle" button: a menu of the user's lists with a check on the ones
 * that already hold this title; picking one adds or removes it.
 */
export function AddToListButton({item, size = 'lg'}: {item: MediaItem; size?: 'md' | 'lg'}) {
  const showToast = useToast();
  const lists = useLists();
  const inLists = useListIdsFor(item);
  const [isNaming, setIsNaming] = useState(false);

  const label = inLists.size > 0 ? `Listede (${inLists.size})` : 'Listeye ekle';

  return (
    <>
      <DropdownMenu
        button={{label, variant: 'secondary', size, icon: <Icon icon={inLists.size > 0 ? Check : BookmarkSimple} />}}
        menuWidth={240}
        items={[
          ...lists.map(list => ({
            id: list.id,
            label: list.name,
            description: `${list.entries.length} içerik`,
            endContent: inLists.has(list.id) ? <Icon icon={Check} color="accent" /> : undefined,
            onClick: () => {
              const had = inLists.has(list.id);
              toggleInList(list.id, item);
              showToast({
                body: had ? `“${list.name}” listesinden çıkarıldı` : `“${list.name}” listesine eklendi`,
                uniqueID: 'list-toggle',
              });
            },
          })),
          {type: 'divider' as const},
          {id: 'new', label: 'Yeni liste…', icon: <Icon icon={Plus} />, onClick: () => setIsNaming(true)},
        ]}
      />
      {isNaming && (
        <ListNameDialog
          title="Yeni liste"
          confirmLabel="Oluştur ve ekle"
          onConfirm={name => {
            const id = createList(name);
            addToList(id, item);
            showToast({body: `“${name}” oluşturuldu, ${item.title} eklendi`, uniqueID: 'list-toggle'});
          }}
          onClose={() => setIsNaming(false)}
        />
      )}
    </>
  );
}
