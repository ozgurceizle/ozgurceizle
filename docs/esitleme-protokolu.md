# Eşitleme protokolü, sürüm 1

İstemci (`web/src/esitle/`) ile sunucu (`sunucu/esitleme/`) arasındaki tek doğru kaynak. Genel anlatım: [esitleme-plani.md](esitleme-plani.md).

Tehdit modeli: sunucu ve ağ düşmandır. Sunucu hizmeti durdurabilir, veri silebilir ya da saklayabilir; ama içerik okuyamaz, kayıt uyduramaz, cihaz ekleyemez.

## 1. Ortak kurallar

- `b64`: dolgusuz base64url. Çözücü, yeniden kodlayınca aynı metni vermeyen girdiyi reddeder.
- Açık anahtar: P-256, sıkıştırılmamış ham 65 bayt, `b64` (87 karakter).
- İmza: ECDSA P-256 + SHA-256, ham `r||s` 64 bayt, `b64` (86 karakter).
- `H(x)`: SHA-256. `HKDF(ikm, tuz, bilgi)`: HKDF-SHA-256. Metinler UTF-8.
- `E(amaç, a, b, …)`: `"ozgurceizle-esitleme/v1/" + amaç` ve alanlar `"\n"` ile birleştirilir. Alanlarda satır sonu bulunamaz.
- `cihazId = b64(ilk 16 bayt of H(imzaAnahtarı65 || degisimAnahtarı65))` (22 karakter).
- Kurtarma anahtarının imzalayan adı `"kurtarma"`dır.

## 2. Cihaz zinciri

Hesabın cihazları, imzalı ve birbirine bağlı girişlerdir. Giriş `{"govde": string, "imza": string}`; `govde` JSON **metnidir**, metnin kendisi imzalanır, yeniden yazılmaz. İmzalanan: `E("zincir", govde)` (`govde` içinde ham satır sonu bulunamaz).

`govde` alanları:

| alan | anlam |
|---|---|
| `v` | 1 |
| `sira` | 0'dan başlar, birer artar |
| `onceki` | önceki `govde` metninin `b64(H(...))` değeri; ilkinde `""` |
| `tur` | `"ilk"`, `"ekle"`, `"cikar"`, `"kurtarma"`, `"anahtar"` |
| `kim` | imzalayan `cihazId` ya da `"kurtarma"` |
| `zaman` | ms, yalnız bilgi |
| `cihaz` | `ilk` ve `ekle`: `{"id","imza","degisim"}`; `id` anahtarlardan yeniden hesaplanıp denetlenir |
| `kurtarma` | `ilk` ve `kurtarma`: `{"imza","degisim"}` |
| `cikan` | `cikar`: çıkarılan `cihazId` |
| `taahhut` | `ilk`, `cikar`, `kurtarma`, `anahtar`: yeni dönemin içerik anahtarının taahhüdü (§3) |
| `tuz` | `ilk`: rastgele 16 bayt `b64` |

Kurallar:

- `ilk` yalnız `sira` 0'da olur, `kim` kendi cihazıdır. **`hesapId = b64(H(ilk govde metni))`** (43 karakter), böylece zincir değiştirilemez.
- Öteki girişleri o anda etkin bir cihaz imzalar. `ekle` girişini kurtarma anahtarı da imzalayabilir; `cikar`, `kurtarma` ve `anahtar` girişini imzalayamaz.
- Aynı `cihazId` ikinci kez eklenemez; çıkarılan cihaz da geri eklenemez (yeni anahtar üretir). Cihaz kendini çıkarabilir, ama son cihaz çıkarılamaz.
- Dönem 1'den başlar; her `cikar`, `kurtarma` ve `anahtar` dönemi 1 artırır.
- Kendini çıkaran cihaz (`kim` = `cikan`) yeni dönemin anahtarını kendi seçmiştir. Son dönemi böyle açılmış hesapta kalan cihaz, kayıt yazmadan önce `anahtar` girişiyle yeni dönem açar.
- En çok 10 etkin cihaz (kurtarma anahtarının imzaladığı `ekle` 20'ye kadar geçer: on cihazın hepsi kaybolmuş olabilir), 500 giriş; `govde` en çok 1024 karakter.
- İstemci gördüğü son `sira` ve özeti saklar; daha kısa ya da ayrılan zinciri reddeder. Ayrılmayı görmek için bildiği son girişi de ister (`sonra = sira - 1`).
- Yeni dönem açan istemci; dönemi, taahhüdü, `eski`yi ve sarmaları zincirin aynı anlık halinden kurar, göndermeden önce birbirine uyduklarını denetler. Sunucu bunu denetleyemez, yanlışı hesabı kilitler.

## 3. Anahtarlar

- `IA_d`: `d` döneminin rastgele 32 baytlık içerik anahtarı. `taahhut = b64(HKDF(IA_d, "", E("taahhut", d)))`, 32 bayt. Alıcı, açtığı anahtarı zincirdeki taahhütle denetler.
- **Sarma** (alıcı açık anahtarı `P`, alıcı adı `ad`): geçici çift `(g, G)`; `k = HKDF(ECDH(g, P), G || P, E("sarma", d, ad))`; `b64(G(65) || iv(12) || AES-256-GCM(k, iv, IA_d))`, 125 bayt.
- Her dönemde bütün etkin cihazlara ve `"kurtarma"`ya sarılır. `d > 1` için ayrıca `eski_d = b64(iv || AES-256-GCM(HKDF(IA_d, "", E("eski", d)), iv, IA_{d-1}))`, 60 bayt: son anahtarı açan öncekilere de ulaşır.
- **Kurtarma kodu:** 16 rastgele bayt `S` + `H(S)`'nin ilk 12 biti = 140 bit, Crockford base32, 28 karakter, dörtlü gruplar. `yer = b64(HKDF(S, "", E("kurtarma-yer")))` (32 bayt); anahtar `HKDF(S, "", E("kurtarma-anahtar"))`. Kutu: `b64(iv || AES-GCM(JSON{hesap, imza: b64(pkcs8), degisim: b64(pkcs8)}, ek veri = E("kurtarma-kutu", yer)))`.
- Yeni kod sunucuya gönderilmeden önce cihazda saklanır, kullanıcı yazdığını söyleyince silinir. Yanıt kaybolursa kodun geçerli olup olmadığı zincirdeki `kurtarma` anahtarından anlaşılır.
- Yarıda kalan kod yenileme hep aynı kodla sürdürülür. Zincirde henüz görünmeyen kod geçersiz sayılmaz: yolda kalan istek sonradan ulaşırsa geçerli olabilir, bu yüzden cihazdan silinmez.

## 4. Kayıtlar

- `kayitId = b64(HMAC-SHA-256(HKDF(IA_1, "", E("kimlik")), E("kayit-adi", tur, profil, b64(anahtar))))` (43 karakter).
- Düz metin JSON'un önüne 4 baytlık (büyük uçlu) uzunluk konur, sıfırla 256·2ⁿ bayta tamamlanır; en çok 131072.
- `kutu = b64(iv(12) || AES-256-GCM(HKDF(IA_d, "", E("kayit", d)), iv, dolgulu, ek veri = E("kayit-ek", hesapId, kayitId, d, surum)))`.
- `imza`: yazan cihaz, `E("kayit-imza", hesapId, kayitId, d, surum, b64(H(kutu metni)))`.
- İstemci, yazanı zincirde bulunmayan ya da imzası tutmayan kaydı atar.

Kayıt türleri (`web/src/esitle/kopru.ts`). `profil`, profil kimliğidir; ilk profil `main`.

| Tür | Profil | Anahtar | Alanlar |
|---|---|---|---|
| `gecmis` | var | geçmiş anahtarı | `o` içerik, `s` [konum, süre, bitti, tarih, bölüm, sıradaki], `b:<bölüm>` [konum, süre, bitti, tarih] |
| `takip` | var | geçmiş anahtarı | `o` içerik, `g` görülen bölüm sayısı |
| `liste` | var | liste kimliği | `ad`, `t` açılış |
| `oge` | var | JSON [liste, içerik] | `o` içerik, `t` eklenme |
| `kanal` | var | kanal kimliği | `s` sıra |
| `profil` | boş | profil kimliği | `ad`, `r` [resim türü, tohum], `y` yaş sınırı, `s` günlük süre, `u` uyku saati, `t` açılış |
| `cihaz` | boş | cihaz kimliği | `ad`, `g` son görüldüğü gün |

- Bir kayıt yalnız kullanıcı sildiyse silinir. Cihazda bulunmaması (80'e kırpma, bozulan depo) silme sayılmaz.
- İçerik bilgisinde vekilin portu ve anahtarı bulunmaz. Yalnız o cihazda açılan içerik (dosya, yerel sunucu) gönderilmez.
- Silinen içerik defterde yoksa da (ekleme ile silme iki yakalama arasına düşmüş) silindiği yazılır; yalnız o cihazda açılan içerikse yazılmaz.
- Değiştirilip eski değerine döndürülen alan da yeni damgasını alır: kullanıcının son kararıdır.
- Profil PIN'i cihazda kalır.

### Ebeveyn PIN'li cihaz

Bir profilinde PIN olan cihaz korumalıdır. Koruma profil listesinden ayrı saklanır (`ozgurceizle.guardianPin`, son ebeveyn PIN'inin özeti): PIN'li profil silinse ya da liste bozulsa da sürer; yalnız PIN o cihazda bilerek kaldırılınca biter. PIN bilgisi eşitlenmez, öteki cihazlar korumadan etkilenmez.

- Başka cihazdan gelen değişiklik yaş sınırını, günlük süreyi ve uyku saatini gevşetemez, yalnız sıkılaştırabilir.
- PIN'li profil başka cihazda silinirse burada verisiyle durur. Açılmak istenince PIN sorulur; kullanıcı burada da silmeyi ya da tutmayı seçer. Tutulan profil hesaba kayıtlarıyla geri döner.
- Başka cihazdan gelen profil ilk açılışında bir kez ebeveyn PIN'i ister.

PIN'siz cihazda bunların hiçbiri sorulmaz. Her cihazda geçerli olan: başka cihazda silinen profil burada açıksa ya da silindikten sonra burada kullanıldıysa sessizce kaldırılmaz, seçim ekranında tutulup tutulmayacağı sorulur. Adı, resmi ya da sınırı sonradan burada değiştirildiyse sorulmadan yaşar.

## 5. İstek imzası

Başlıklar: `X-Oz-Hesap`, `X-Oz-Cihaz` (`cihazId` ya da `kurtarma`), `X-Oz-Zaman` (ms), `X-Oz-Tek` (rastgele 16 bayt `b64`), `X-Oz-Imza`.

İmzalanan: `E("istek", alan, YÖNTEM, yol+sorgu, b64(H(gövde)), hesap, cihaz, zaman, tek)`. `alan` sunucunun ayarlanmış genel adıdır (`esitle.example.com`), istekteki `Host`'tan okunmaz.

Zaman farkı en çok 5 dk; aynı `(hesap, cihaz, tek)` ikinci kez kabul edilmez. Yalnız etkin cihazlar ve güncel kurtarma anahtarı geçer.

## 6. Uçlar

Gövdeler JSON. Hata: `{"hata": kod}`, gerekirse ek alanlarla. İmzalı uçlar 🔒.

| uç | istek | yanıt |
|---|---|---|
| `GET /v1/saat` | | `{simdi}` |
| `POST /v1/hesap` 🔒 (`ilk` girişteki anahtarla) | `{giris, sarmalar:{ad:sarma}, kurtarma:{yer,kutu}}` | 201 `{hesap}` |
| `DELETE /v1/hesap` 🔒 (yalnız cihaz) | | `{tamam:true}`; her şey silinir |
| `GET /v1/zincir?sonra=N` 🔒 | `sira > N` olanlar; hepsi için `-1` | `{girisler, bas}` (`bas`: son `sira`) |
| `POST /v1/zincir` 🔒 | `{giris, sarmalar, eski?, kurtarma?}` | 201 `{bas}` |
| `GET /v1/anahtar` 🔒 | | `{donem, sarma, eskiler:{"2":…}}`; `sarma` imzalayan içindir |
| `GET /v1/kayitlar?sonra=N&adet=M` 🔒 | `adet` ≤ 200 | `{kayitlar:[{id,surum,donem,cihaz,kutu,imza,sira}], bas, devam}` |
| `POST /v1/kayitlar` 🔒 | `{kayitlar:[{id,surum,donem,kutu,imza}]}`, ≤ 100 | `{sonuc:[{id,sira} ya da {id,cakisma:kayıt ya da null}], bas}` |
| `POST /v1/kurtarma` | `{yer}` | `{hesap, kutu}` |
| `POST /v1/oda` | `{ilk}` | 201 `{kod, anahtar, bitis}` |
| `POST /v1/oda/katil` | `{kod}` | `{ilk, anahtar, bitis}` |
| `POST /v1/oda/yaz` | `{kod, anahtar, veri}` | `{tamam:true}` |
| `POST /v1/oda/oku` | `{kod, anahtar}` | `{mesajlar:[{taraf:"acan"\|"katilan", veri}], katildi}` |

Zincire ekleme (tek işlemde, ya hep ya hiç):

- Sunucu §2 kurallarını ve imzayı kendisi de denetler. `sira`/`onceki` uymuyorsa 409 `{"hata":"zincir-eski","bas":N}`.
- `ekle`: `sarmalar` yalnız yeni cihazı içerir. `cikar` ve `anahtar`: (kalan) bütün cihazlar ve `kurtarma`, artı `eski`. `kurtarma`: bütün cihazlar ve yeni `kurtarma`, artı `eski` ve yeni `kurtarma:{yer,kutu}`; eski kutu silinir.
- Eksik ya da fazla sarma 400 `sarma-eksik`. İsteği, girişin `kim`i imzalamış olmalıdır.
- Kendini çıkaran cihazın yeni sarması olmaz.

Kayıt yazma: `surum` sunucudaki sürüm + 1 olmalı (ilk yazım 1), değilse o öğe `cakisma` döner, ötekiler yazılır. `donem` güncel değilse bütün istek 409 `{"hata":"donem-eski","donem":D}`. Sunucu kayıt imzasını denetler. `sira` hesap içinde her yazımda artar; `bas` son `sira`dır.

Hata kodları: 400 `bicim`, `sarma-eksik`; 401 `imza`, `saat` (`simdi` ile), `tekrar`; 403 `yetki`; 404 `yok`; 409 `var`, `zincir-eski`, `donem-eski`, `oda-dolu`; 413 `buyuk`; 429 `yavas` (`Retry-After` ile); 507 `dolu`; 500 `ic`. Bilinmeyen hesap da, çıkarılmış cihaz da 403 `yetki` alır.

Sınırlar: `hesap`, `zincir` ve `kayitlar` gövdesi 2 MB, ötekiler 16 KB; okuma sayfası yaklaşık 1 MB (`devam` yine doğrudur, `adet`'ten az kayıt gelebilir); kutu 180.000 karakter; hesap başına 10.000 kayıt ve toplam 20 MB kutu. Oda verisi 4 KB, odada 6 mesaj, ömür 5 dk. `kod` 8 karakter Crockford base32'dir; odaya bir kez katılınır.

CORS: `Access-Control-Allow-Origin: *`, kimlik bilgisi yok; `X-Oz-*` ve `Content-Type` izinli, `Max-Age` 86400.

## 7. Eşleştirme

`Y` yeni cihaz, `E` etkin cihaz. Odaya yazılan `veri` JSON metnidir.

1. `Y`, 32 baytlık `rY` seçer. `ilk = taahhut = b64(H(E("esle-taahhut", Y.imza, Y.degisim, b64(rY))))` ile oda açar. Ekranda 8 haneli `kod` ve aynı kodu taşıyan bulut (aşağıda) durur.
2. `E` kodu elle ya da buluttan alıp katılır, taahhüdü alır. Bulutu okuduysa taahhüdün ilk 10 baytı buluttakiyle aynı olmalıdır (sabit süreli karşılaştırma); değilse odaya bir şey yazmadan durur. **Ancak bundan sonra** `rE` seçip yazar: `{hesap, imza, degisim, r}`.
3. `Y` okur ve açar: `{imza, degisim, r}`.
4. `E` taahhüdü denetler. İki taraf da altı haneli sayıyı hesaplar: `HKDF(H(E("esle-ozet", taahhut, hesap, E.imza, E.degisim, rE, Y.imza, Y.degisim, rY)), "", E("esle-sayi"))` ilk 6 bayt, büyük uçlu tamsayı, mod 1.000.000.
5. Kullanıcı **iki ekranda da** onaylar. `E` zincire `ekle` yazar.
6. `Y` zinciri alır; `hesapId`'yi, `E`'nin etkin olduğunu ve kendi eklendiğini denetler. Sarmasını da açar; açamıyorsa bağlanmış sayılmaz.

**Bulut:** uygulamanın kendi kamera kodu (`web/src/bulut/`), 16 bayt taşır: `0x01` (sürüm), 5 bayt `kod` (8 base32 hane = 40 bit), taahhüdün ilk 10 baytı. Başka sürüm okunmaz. Yalnız uygulamanın içindeki kamera okur; dışarıdan açılabilen bir bağlantısı yoktur. Güvenlik buluta dayanmaz: 80 bitlik baş yalnız erken uyarıdır, 4. adımdaki tam taahhüt ve iki ekrandaki sayı her iki yolda da denetlenir.

Vazgeçen ya da süresi dolan `Y`, eklenmişse kendini hesaptan çıkarır (eklenmesi sonradan kesinleşebileceği için bir süre yeniden dener). Kimliği bir daha kullanılmaz; yeni deneme yeni anahtarlarla başlar.

## 8. Birleştirme

Kayıt durumu `{d?: damga, a: {alan: [damga, değer]}}`. Damga: `ms(9 hane, 36 tabanı) + sayaç(4 hane, 36 tabanı) + cihazId`; metin sırasıyla karşılaştırılır. Birleşim: `d` büyüğü; her alanda damgası büyük olan (eşitse JSON'u büyük olan); damgası `d`'den büyük olmayan alanlar düşer. Alan silme, değeri `null` olan alandır. 2100'den ileri damga reddedilir. Damga saati, cihaz ile sunucu saatinin geride olanıdır.

İstemci bir dönemi bütünüyle okuduktan sonra daha eski dönemle gelen kaydı almaz: dürüst sunucuda böyle kayıt oluşmaz.

- Her eşitleme önce sunucu saatini ölçer. İleri kalmış cihaz saatiyle atılmış ve henüz gönderilmemiş damgalar, sıraları korunarak geri alınır; sunucuyla paylaşılmış damgaların altına inmez.
- Canlı alanı da `d`'si de olmayan kayıt geçersizdir.
- Gelen silme, henüz gönderilmemiş daha yeni bir yerel değişikliğe rastlarsa düşen alanlar yeniden yazılır; öteki cihazlar kaydı eksiksiz kurar. Bu alanların damgası şimdiki an değil, aştıkları silmenin 1 ms sonrasıdır: sonradan yapılmış ama henüz gelmemiş bir değişikliği ezmezler. Silme cihazın saatinden ilerideyse olağan yeni damga kullanılır.
- Silindikten sonra değiştirildiği için yaşayan profil ya da liste, onunla birlikte silinen (silme damgası en çok 1 sn uzak) yerel kayıtlarını da yeniden yazar.
- İmzası doğru ama içeriği kabul edilemeyen `cakisma` kaydından yalnız `surum` öğrenilir.

Bilinen sınırlar:

- Çıkarılmış bir cihaz sunucuyla iş birliği yaparsa, eski dönemin anahtarıyla uydurduğu kaydı yalnız **sonradan eklenen** cihaza gösterebilir.
- Aynı iş birliğiyle, adını tahmin ettiği bir içeriğin kaydının değiştiğini görebilir (`kayitId` dönemle değişmez). Kaydın içini okuyamaz.
- Kurtarma kodu zincirin nerede kaldığını bilmez. Düşman sunucu, çıkarılmış bir cihazla iş birliği yaparsa kurtarılan cihaza çıkarmadan önceki zinciri gösterebilir; çıkarılan cihaz listede yeniden görünür ve yeni kayıtları okur. Kurtarmadan sonra cihaz listesi denetlenmeli, tanınmayan cihaz çıkarılmalıdır.
- Cihaz çıkarmak kurtarma kodunu değiştirmez. Çıkarılan cihazın kodu bilmesi olasıysa (kodu o ürettiyse) kod da yenilenmelidir.
- Sunucu cihaz listesi değişmeden önceki yedeğe dönerse, yeni listeyi görmüş cihaz eşitlemeyi durdurur; o cihazda eşitlemeyi kapatıp yeniden bağlanmak gerekir. Cihazdaki veri kalır.
- Sunucu yeni kayıtları saklayıp göstermeyebilir.
