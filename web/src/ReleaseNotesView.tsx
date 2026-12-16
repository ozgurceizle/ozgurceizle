import {useMemo, useState} from 'react';
import {VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';

type NoteBlock =
  | {kind: 'image'; url: string; alt: string}
  | {kind: 'heading'; text: string}
  | {kind: 'bullet'; text: string}
  | {kind: 'paragraph'; text: string};

function cleanMarkdownInline(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

export function parseReleaseNotes(raw: string): NoteBlock[] {
  const lines = raw.replace(/\r/g, '').split('\n');
  const blocks: NoteBlock[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\*{0,2}Tüm değişiklikler/i.test(line)) continue;

    const img = /^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/.exec(line);
    if (img) {
      blocks.push({kind: 'image', alt: img[1] || 'Arayüz önizlemesi', url: img[2]});
      continue;
    }

    const heading = /^#{1,4}\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({kind: 'heading', text: cleanMarkdownInline(heading[1])});
      continue;
    }

    const bullet = /^[-*•]\s+(.+)$/.exec(line);
    if (bullet) {
      blocks.push({kind: 'bullet', text: cleanMarkdownInline(bullet[1])});
      continue;
    }

    blocks.push({kind: 'paragraph', text: cleanMarkdownInline(line)});
  }

  return blocks;
}

function NoteImage({url, alt}: {url: string; alt: string}) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      style={{
        width: '100%',
        height: 'auto',
        display: 'block',
        borderRadius: 'var(--radius-element)',
      }}
    />
  );
}

export function ReleaseNotesView({notes, compact = false}: {notes: string; compact?: boolean}) {
  // İlerleme çubuğu her güncellendiğinde notlar yeniden ayrıştırılmasın.
  const blocks = useMemo(() => parseReleaseNotes(notes), [notes]);
  const visible = compact ? blocks.slice(0, 7) : blocks;
  const hiddenCount = blocks.length - visible.length;

  return (
    <VStack gap={2}>
      {visible.map((block, idx) => {
        if (block.kind === 'image') {
          return <NoteImage key={`img-${idx}`} url={block.url} alt={block.alt} />;
        }
        if (block.kind === 'heading') {
          return (
            <Text key={`h-${idx}`} weight="semibold">
              {block.text}
            </Text>
          );
        }
        if (block.kind === 'bullet') {
          return (
            <Text key={`b-${idx}`} type="supporting" color="secondary">
              • {block.text}
            </Text>
          );
        }
        return (
          <Text key={`p-${idx}`} color="secondary">
            {block.text}
          </Text>
        );
      })}
      {hiddenCount > 0 && (
        <Text type="supporting" color="secondary">
          {`…ve ${hiddenCount} madde daha`}
        </Text>
      )}
    </VStack>
  );
}
