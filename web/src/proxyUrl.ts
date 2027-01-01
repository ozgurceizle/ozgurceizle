import {kopruyleCalisir} from './kopruModu';

/**
 * Afişler yerel vekilden geçer. Vekilin portu ve erişim anahtarı (`k`) her
 * açılışta değişir, bu yüzden geçmişte, listelerde ve takipte kayıtlı afiş
 * adresleri bu oturumunkine taşınır. Güncel port ve anahtar kataloğdaki bir
 * afişten okunur.
 */
export interface ProxySession {
  /** "http://127.0.0.1:53124/" */
  origin: string;
  key: string;
}

const SESSION_URL = /^(http:\/\/127\.0\.0\.1:\d+\/)[a-z]+\?k=([0-9a-f]+)&/;
/** Eski (anahtarsız) kayıtları da yakalar. */
const STORED_URL = /^http:\/\/127\.0\.0\.1:\d+\/([a-z]+)\?(?:k=[0-9a-f]*&)?/;

export function proxySession(catalog: readonly {poster: string}[]): ProxySession | null {
  for (const item of catalog) {
    const match = SESSION_URL.exec(item.poster);
    if (match) return {origin: match[1], key: match[2]};
  }
  return null;
}

/** Kayıtlı vekil adresini bu oturumun port ve anahtarına taşır; başka adresleri olduğu gibi bırakır. */
export function toSession(url: string, session: ProxySession | null): string {
  // Köprüden çalışırken bu cihazda vekil yoktur: hesaptan gelen içeriğin afişi sitedeki adresinden açılır.
  if (kopruyleCalisir() && url.startsWith('http://127.0.0.1:0/')) return new URL(url).searchParams.get('u') ?? '';
  if (!session) return url;
  return url.replace(STORED_URL, (_match, route: string) => `${session.origin}${route}?k=${session.key}&`);
}
