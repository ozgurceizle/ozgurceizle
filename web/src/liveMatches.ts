import type {LiveChannel} from './api';

export const MATCH_GROUP = 'Canlı Maç';

// Keep original IPTV groups and channel IDs for favourites, EPG and remote keys.
export function isMatchChannel(channel: Pick<LiveChannel, 'name' | 'group' | 'tvgId'>) {
  if (channel.group === MATCH_GROUP) return true;
  const label = (channel.name + ' ' + channel.tvgId).toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
  return /\b(?:trt\s*spor(?:\s*(?:yildiz|2))?|a\s*spor|bein[\s._-]*sports?(?:[\s._-]*(?:max|xtra))?(?:[\s._-]*[1-9](?:turk)?)?)(?=\b|hd\b|fhd\b)/.test(label);
}

type Station = Pick<LiveChannel, 'name' | 'group' | 'tvgId'>;

export const BEIN_TR = [1, 2, 3, 4].map(number => ({
  number,
  logo: `${import.meta.env.BASE_URL}channels/bein-${number}.png`,
  name: `beIN SPORTS ${number}`,
  schedule: 'https://www.beinsports.com.tr/yayin-akisi/beinsports' + (number === 1 ? '' : '-' + number),
}));

// Prefer explicitly Turkish listings over generic names from the user's subscription.
export function turkishBein<T extends Station>(channels: T[]) {
  const matches = new Map<number, T>();
  const preferred = new Set<number>();
  for (const channel of channels) {
    const label = [channel.name, channel.tvgId, channel.group].join(' ').toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
    const match = /\bbein[\s._-]*sports?[\s._-]*([1-4])(?=\b|turk|hd\b|fhd\b)/.exec(label);
    if (!match || /\b(?:fr|france|arabic|ar|mena|us|usa|es|espana|au|australia|id|indonesia|th|thailand)\b|🇫🇷|🇺🇸/.test(label)) continue;
    const number = Number(match[1]);
    const tr = /\btr\b|turk|🇹🇷/.test(label);
    if (!matches.has(number) || (tr && !preferred.has(number))) matches.set(number, channel);
    if (tr) preferred.add(number);
  }
  return matches;
}


export function channelLogo(channel: Pick<LiveChannel, 'tvgId' | 'logo'>) {
  const id = channel.tvgId?.split('@')[0].toLowerCase();
  if (id === 'beinsportsxtra.us') return import.meta.env.BASE_URL + 'channels/bein-xtra.png';
  if (id === 'beinsportsxtraenespanol.us') return import.meta.env.BASE_URL + 'channels/bein-es.png';
  const number = /^beinsports([1-4])turk\.tr$/.exec(id)?.[1];
  return number ? BEIN_TR[Number(number) - 1].logo : channel.logo;
}
