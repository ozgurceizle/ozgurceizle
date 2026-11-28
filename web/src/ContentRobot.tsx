import {useCallback, useRef, useState} from 'react';
import {ChatComposer, ChatLayout, ChatMessage, ChatMessageBubble, ChatMessageList} from '@astryxdesign/core/Chat';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Robot} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {api} from './api';
import {MediaCard} from './MediaGrid';
import {ROBOT_SUGGESTIONS, askRobot} from './robot';

interface Message {
  id: number;
  sender: 'user' | 'assistant';
  text: string;
  items: MediaItem[];
}

interface ContentRobotProps {
  catalog: MediaItem[];
  busyUrl: string | null;
  onOpen: (item: MediaItem) => void;
}

const GREETING: Message = {
  id: 0,
  sender: 'assistant',
  text: 'Merhaba, ben içerik robotu. Ne izlemek istediğini yaz ya da bir öneri seç: “yüksek puanlı dizi”, “2024 filmleri”, “şaşırt beni”…',
  items: [],
};

export function ContentRobot({catalog, busyUrl, onOpen}: ContentRobotProps) {
  const [messages, setMessages] = useState<Message[]>([GREETING]);
  const [draft, setDraft] = useState('');
  const [isThinking, setIsThinking] = useState(false);
  const nextId = useRef(1);

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || isThinking) return;
      setDraft('');
      setMessages(list => [...list, {id: nextId.current++, sender: 'user', text, items: []}]);
      setIsThinking(true);
      try {
        const reply = await askRobot(text, catalog, api.search);
        setMessages(list => [...list, {id: nextId.current++, sender: 'assistant', ...reply}]);
      } catch {
        setMessages(list => [
          ...list,
          {id: nextId.current++, sender: 'assistant', text: 'Şu an sağlayıcılara ulaşamadım, birazdan tekrar dene.', items: []},
        ]);
      } finally {
        setIsThinking(false);
      }
    },
    [catalog, isThinking],
  );

  const robotAvatar = <Icon icon={Robot} color="secondary" />;

  // ChatLayout scrolls its own message list when its parent is a flex column
  // with a definite height; the panel itself is a plain block.
  return (
    <VStack height="100%">
    <ChatLayout
      density="compact"
      composer={
        <ChatComposer
          density="compact"
          value={draft}
          onChange={setDraft}
          onSubmit={value => void send(value)}
          placeholder="Robot'a sor…"
          isDisabled={isThinking}
          drawer={
            <HStack gap={2} wrap="wrap" paddingBlockEnd={1}>
              {ROBOT_SUGGESTIONS.map(s => (
                <Token key={s.label} label={s.label} size="sm" onClick={() => void send(s.prompt)} />
              ))}
            </HStack>
          }
        />
      }>
      <ChatMessageList density="compact" gap={3} isStreaming={isThinking}>
        <VStack gap={1} paddingBlockStart={2} paddingBlockEnd={3}>
          <HStack gap={2} vAlign="center">
            {robotAvatar}
            <Heading level={3}>İçerik Robotu</Heading>
          </HStack>
          <Text type="supporting" color="secondary">
            {catalog.length > 0 ? `${catalog.length} içerik arasından seçiyor` : 'Katalog yükleniyor…'}
          </Text>
        </VStack>
        {messages.map(m => (
          <ChatMessage key={m.id} sender={m.sender} avatar={m.sender === 'assistant' ? robotAvatar : undefined}>
            <VStack gap={2}>
              <ChatMessageBubble variant={m.sender === 'assistant' ? 'ghost' : 'filled'}>{m.text}</ChatMessageBubble>
              {m.items.length > 0 && (
                <Grid columns={{minWidth: 120, max: 3}} gap={3}>
                  {m.items.map(item => (
                    <MediaCard key={item.url} item={item} isBusy={busyUrl === item.url} onOpen={onOpen} />
                  ))}
                </Grid>
              )}
            </VStack>
          </ChatMessage>
        ))}
        {isThinking && (
          <ChatMessage sender="assistant" avatar={robotAvatar}>
            <HStack gap={2} vAlign="center">
              <Spinner size="sm" />
              <Text type="supporting" color="secondary">
                Düşünüyorum…
              </Text>
            </HStack>
          </ChatMessage>
        )}
      </ChatMessageList>
    </ChatLayout>
    </VStack>
  );
}
