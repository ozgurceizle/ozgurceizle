import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {AspectRatio} from '@astryxdesign/core/AspectRatio';
import {Skeleton} from '@astryxdesign/core/Skeleton';
import {useMediaQuery} from '@astryxdesign/core/hooks';

import cardStyles from './card.module.css';
import heroStyles from './hero.module.css';

/** Ana sayfanın iskeleti: vitrin ve ilk raflar, gelecek içerikle aynı yerde durur. */
export function HomeSkeleton() {
  const isPhone = useMediaQuery('(max-width: 45rem)', false);
  const cards = isPhone ? 3 : 8;
  return (
    <VStack gap={8} role="status" aria-label="İçerikler yükleniyor">
      <VStack gap={4} vAlign="end" className={`${heroStyles.skeleton} ${cardStyles.gutter}`}>
        <Skeleton height={isPhone ? 48 : 88} width={isPhone ? '70%' : 380} />
        <Skeleton height={16} width={isPhone ? '90%' : 460} index={1} />
        <HStack gap={3}>
          <Skeleton height={44} width={132} index={2} />
          <Skeleton height={44} width={132} index={3} />
        </HStack>
      </VStack>
      {[0, 1].map(row => (
        <VStack key={row} gap={3} className={cardStyles.gutter}>
          <Skeleton height={20} width={200} index={row} />
          <HStack gap={3}>
            {Array.from({length: cards}, (_, i) => (
              <StackItem key={i} size="fill">
                <AspectRatio ratio={2 / 3}>
                  <Skeleton index={i} />
                </AspectRatio>
              </StackItem>
            ))}
          </HStack>
        </VStack>
      ))}
    </VStack>
  );
}
