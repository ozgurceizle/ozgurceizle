/**
 * v2: platforma özgü kaynak adları. Arka uçtaki sitelerin adları arayüzde
 * görünmez; her site Özgürce İzle'nin kendi adıyla (Vega, Orion…) listelenir.
 * Arka uç ve sağlık kayıtları gerçek adı kullanmaya devam eder: bu yalnızca
 * görünen addır. Ayarlar → "Site adlarını göster" açıkken gerçek ad yanında
 * parantez içinde görünür.
 *
 * Resmî yayıncılar (ATV, Kanal D, Show TV, Star TV, teve2, TV8, puhutv, NOW TV, TRT Çocuk, Minika GO,
 * YouTube, Internet Archive, NASA, Blender) yasal ve tanınır oldukları için kendi adlarıyla kalır.
 */

/** Sağlayıcı kimliği → [sitenin arka uçtaki adı, platform adı]. */
const SOURCES: Record<string, readonly [site: string, alias: string]> = {
  hdfilmcehennemi: ['HDFilmCehennemi', 'Atlas'],
  hdfilmvip: ['HDFilm VIP', 'Vega'],
  filmmakinesi: ['FilmMakinesi', 'Orion'],
  filmmodu: ['Filmmodu', 'Lyra'],
  fullhdfilm: ['FullHDFilm', 'Nova'],
  jetfilm: ['JetFilm', 'Altair'],
  hdfilmizle: ['HDFilmizle', 'Antares'],
  filmizle: ['Filmizle', 'Capella'],
  filmekseni: ['FilmEkseni', 'Pollux'],
  filmkovasi: ['Film Kovası', 'Spica'],
  drfilm: ['DRFilm', 'Castor'],
  izlemovie: ['İzle.movie', 'Aldebaran'],
  sinemaizle: ['SinemaIzle', 'Bellatrix'],
  kultfilmler: ['KültFilmler', 'Arcturus'],
  dizipal: ['DiziPal', 'Sirius'],
  dizilla: ['DiziGOM', 'Polaris'],
  dizipub: ['DiziBOX', 'Rigel'],
  diziyou: ['DiziYou', 'Deneb'],
  dizifon: ['DiziFon', 'Mira'],
  dizirella: ['Dizirella', 'Elara'],
  dizifilmizle: ['DiziFilmizle', 'Kepler'],
  belgeselx: ['BelgeselX', 'Gaia'],
  animecix: ['AnimeciX', 'Sakura'],
  anizm: ['Anizm', 'Sora'],
  tranimeizle: ['TRAnimeİzle', 'Hikari'],
  cizgimax: ['Çizgimax', 'Piksel'],
  rarefilmm: ['Rarefilmm', 'Canopus'],
  hdfilmcenneti: ['HDFilmCenneti', 'Mintaka'],
  ddizi: ['DDizi', 'Saiph'],
  koreanturk: ['KoreanTurk', 'Haneul'],
  diziasya: ['DiziAsya', 'Tsuki'],
  animeizle: ['AniKare', 'Yume'],
  infilmizle: ['Filmci Abi', 'Alnitak'],
  filmcix: ['Filmcix', 'Vela'],
  filmanya: ['Filmanya', 'Hadar'],
  filmizleyin: ['Film İzleyin', 'Electra'],
  dramakolik: ['DramaKolik', 'Byeol'],
  turkceanime: ['Türkçe Anime', 'Hoshi'],
  // Kullanıcının kendi IPTV listesi: kendi adıyla.
  iptv: ['IPTV', 'IPTV'],
  xtream: ['IPTV (Xtream)', 'IPTV'],
};

/**
 * Kapatılan kaynaklar (aggregator.rs'teki listeyle aynı). Uygulama bunlara artık
 * sormaz; geçmişte ve listelerde kayıtlı kalan içerikler kartta bu adları göstermez.
 */
const RETIRED = new Set(['dizipal', 'filmizle', 'filmekseni', 'hdfilmizle', 'fullhdfilm', 'hdfilmcenneti']);

export function isRetiredSource(providerId: string): boolean {
  return RETIRED.has(providerId);
}

/** Tabloda olmayan (yeni eklenen ya da gömülü oynatıcı) kaynaklara sabit bir ad. */
const RESERVE = ['Zenit', 'Kuasar', 'Pulsar', 'Nebula', 'Kuyrukluyıldız', 'Meteor', 'Galaksi', 'Ufuk'];

/** Resmî yayıncılar: kendi adlarıyla görünür. */
const OFFICIAL = /^(atv|kanal\s*d|kanald|show\s*tv|showtv|star\s*tv|startv|teve2|tv2|tv8|puhutv|youtube|internet archive|archive|nasa|now\s*tv|nowtv|trt|minika|blender)/i;

const key = (text: string) => text.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').replace(/\s+/g, ' ').trim();

const BY_KEY = new Map<string, string>();
for (const [id, [site, alias]] of Object.entries(SOURCES)) {
  BY_KEY.set(key(id), alias);
  BY_KEY.set(key(site), alias);
}

function hash(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h;
}

/**
 * Sitenin ya da sağlayıcı kimliğinin platformdaki adı. Resmî yayıncılar kendi
 * adıyla döner; bilinmeyen siteler addan türeyen sabit bir yedek ad alır.
 */
export function sourceAlias(siteOrId: string): string {
  const k = key(siteOrId);
  if (!k) return siteOrId;
  const known = BY_KEY.get(k);
  if (known) return known;
  if (OFFICIAL.test(k)) return siteOrId.trim();
  return RESERVE[hash(k) % RESERVE.length];
}

/** Sağlayıcı listesinde (ayarlar, kaynak süzgeci) görünen ad. */
export function providerDisplayName(p: {id: string; name: string}, showSites: boolean): string {
  const alias = BY_KEY.get(key(p.id)) ?? sourceAlias(p.name);
  return showSites && alias !== p.name ? `${alias} (${p.name})` : alias;
}
