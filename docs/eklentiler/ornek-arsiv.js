// Örnek Özgürce İzle eklentisi: Internet Archive'daki kamu malı uzun metrajlar.
// Yalnız archive.org'un herkese açık API'lerini kullanır.
// Biçim: docs/eklentiler/README.md

const API = 'https://archive.org';

async function getJson(url) {
  const res = await host.fetch(url, {headers: {Accept: 'application/json'}});
  if (res.status !== 200) throw new Error('HTTP ' + res.status);
  return JSON.parse(res.text);
}

function toItem(doc) {
  return {
    title: String(doc.title || doc.identifier),
    url: API + '/details/' + doc.identifier,
    poster: API + '/services/img/' + doc.identifier,
    year: doc.year ? String(doc.year) : null,
    mediaType: 'movie',
  };
}

async function list(query) {
  const q = query
    ? 'title:(' + query.replace(/[()":]/g, ' ') + ') AND collection:(feature_films) AND mediatype:(movies)'
    : 'collection:(feature_films) AND mediatype:(movies)';
  const url =
    API + '/advancedsearch.php?q=' + encodeURIComponent(q) +
    '&fl[]=identifier&fl[]=title&fl[]=year&sort[]=downloads+desc&rows=30&output=json';
  const data = await getJson(url);
  return (data.response && data.response.docs || []).map(toItem);
}

function identifier(url) {
  const m = /archive\.org\/details\/([^/?#]+)/.exec(url);
  return m ? m[1] : null;
}

registerPlugin({
  search(query) {
    return list(query);
  },

  popular() {
    return list('');
  },

  async details(url) {
    const id = identifier(url);
    if (!id) return null;
    const meta = await getJson(API + '/metadata/' + id);
    const m = meta.metadata || {};
    return {
      title: String(m.title || id),
      url,
      poster: API + '/services/img/' + id,
      year: m.year ? String(m.year) : (m.date ? String(m.date).slice(0, 4) : null),
      description: Array.isArray(m.description) ? m.description.join(' ') : (m.description || null),
      mediaType: 'movie',
    };
  },

  async stream(url) {
    const id = identifier(url);
    if (!id) return null;
    const meta = await getJson(API + '/metadata/' + id);
    const files = (meta.files || []).filter(f => /\.mp4$/i.test(f.name));
    if (!files.length) return null;
    // En büyük MP4 genelde en iyi kalite.
    files.sort((a, b) => Number(b.size || 0) - Number(a.size || 0));
    const sources = files.slice(0, 3).map(f => ({
      label: f.height ? f.height + 'p' : 'MP4',
      streamUrl: API + '/download/' + id + '/' + encodeURIComponent(f.name),
      referer: API + '/',
      quality: f.height ? f.height + 'p' : '',
      isHls: false,
    }));
    return {sources};
  },
});
