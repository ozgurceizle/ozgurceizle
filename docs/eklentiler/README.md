# Kaynak eklentileri

Özgürce İzle yalnız yasal kaynaklarla gelir: Internet Archive, NASA arşivi,
YouTube ve resmî kanallar. Başka kaynaklar **eklenti** olarak eklenir.
Eklentileri üçüncü kişiler yazar ve kendi depolarında yayınlar. Özgürce İzle
eklenti dağıtmaz. Ayarlar → Eklentiler'den bir depo adresi eklenir ve depodaki
eklentiler tek tek açılır.

Eklentinin hangi içeriğe eriştiğinden, onu yazan ve yayınlayan kişi
sorumludur. Yalnız güvendiğin depoları ekle.

## Depo

Depo, eklentileri listeleyen bir JSON dosyasıdır:

```json
{
  "name": "Depo adı",
  "plugins": [
    {
      "id": "ornek-arsiv",
      "name": "Arşiv (örnek)",
      "version": "1.0.0",
      "url": "ornek-arsiv.js",
      "supportsSeries": false,
      "description": "Kısa açıklama"
    }
  ]
}
```

- `id`: küçük harf, rakam ve tire; 2–40 karakter. Depolar arasında benzersiz olmalı.
- `url`: eklentinin JavaScript dosyası. Göreli adres, deponun adresine göre çözülür.
- `version`: değişince uygulama eklentiyi yeniden indirir.

## Eklenti

Eklenti tek bir JavaScript dosyasıdır ve `registerPlugin` ile kaydolur:

```js
registerPlugin({
  async search(query) { return [/* MediaItem */]; },
  async popular() { return [/* MediaItem */]; },
  async details(url) { return /* MediaItem */ null; },
  async stream(url) { return /* StreamResult */ null; },
});
```

Eklenti kendi Web Worker'ında çalışır. `fetch`, `XMLHttpRequest`, `WebSocket`
ve `importScripts` kapalıdır. İnternete yalnız şununla çıkılır:

```js
const res = await host.fetch(url, {method: 'GET', headers: {}, body: undefined});
// res = {status, url, text}
```

`host.fetch` uygulamanın kendisi üzerinden gider ve CORS'a takılmaz. Bu
bilgisayara ve yerel ağa (localhost, 192.168.x.x…) kapalıdır. `host.log(...)`
konsola yazar. Bir çağrı 25 saniyede bitmezse boş sayılır.

### MediaItem

```js
{
  title: 'Film adı',          // zorunlu
  url: 'https://…/film',      // zorunlu: details ve stream bu adresi alır
  poster: 'https://…/afis.jpg',
  year: '2010',
  description: '…',
  mediaType: 'movie',         // ya da 'series'
  episodes: [                 // dizi ayrıntısında
    {title: '1. Bölüm', url: 'https://…/b1', season: 1, episode: 1}
  ]
}
```

### StreamResult

```js
{
  sources: [
    {
      label: '1080p',
      streamUrl: 'https://…/video.m3u8',
      referer: 'https://…/',   // oynatıcı bu Referer ile ister
      quality: '1080p',
      isHls: true,
      subtitles: [{file: 'https://…/tr.vtt', label: 'Türkçe', language: 'tr'}]
    }
  ]
}
```

Tam bir örnek: [ornek-arsiv.js](ornek-arsiv.js) ve [ornek-depo.json](ornek-depo.json).
