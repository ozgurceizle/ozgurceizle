# TV Stick oynatıcı kontrolü

Cihaz modelini, Android ve uygulama sürümlerini, bağlantı türünü ve seçili kaliteyi yaz. Bir test profili, iki kaynaklı altyazılı bir bölüm ve duraklatılabilir canlı kanal kullan. Yalnızca kumandayla ilerle.

## Kontrol listesi

- [ ] **Ana ekran** — Bir rafta dört kart sağa, bir sola ilerle. Kartlar odak değişirken 16:9 kalmalı. Seçili kartın tamamı görünmeli.
- [ ] **Kumanda** — Bölümü aç. Oynat ve duraklat tuşlarını ayrı ayrı iki kez dene. İkinci basış durumu tersine çevirmemeli. Ayarlar açıkken OK seçimi uygulamalı, Geri menüyü kapatmalı.
- [ ] **Sarma** — Bir dakika izle. İleri sarma tuşuyla 10 saniye atla. Altı saniye içinde **Geri dön** seçeneğini kullan. Önceki konuma dönmeli.
- [ ] **Sahnelerim** — Oynatıcı ayarlarından **Sahnelerim → Bu anı kaydet** seç. Bölümü kapatıp yeniden aç. Kayıtlı süreyi seçince aynı sahneye gitmeli. Başka profilde bu kayıt görünmemeli.
- [ ] **Tekrar** — Son jenerikte **Sahne tekrarı (A-B) → Son 10 saniyeyi tekrarla** seç. İki tur bekle. Bölüm değişmemeli. **Kapat** ile normal oynatma sürmeli.
- [ ] **Altyazı** — Harici altyazıyı aç. **Ses ve altyazılar → Satırla eşleştir** ile duyduğun repliği seç. Sonraki üç repliği kontrol et. Altyazı dosyası değişince önceki düzeltme temizlenmeli.
- [ ] **Bağlantı** — HLS yayını sırasında cihazın Wi-Fi bağlantısını tampon tükenene kadar kesip yeniden aç. Görüntü kaldığı yerden sürmeli. Kaynak değiştirince eski kaynak kendiliğinden geri gelmemeli.
- [ ] **Canlı TV** — Sarma tuşları yayını sıçratmamalı. Kaydırılabilir kanalı 30 saniye duraklat. **Canlıya dön** görünürse seç. Yayın güncel noktaya yaklaşmalı ve düğme kaybolmalı.

## Ölçüm

Aynı bölüm ve kaliteyle üç kez dene. Kronometreyle OK tuşundan ilk hareketli kareye ve ağ geri geldikten sonra görüntünün sürmesine kadar geçen süreleri ölç. Üç değeri ve ortancasını kaydet.

**Oynatıcı ayarları → Yayın istatistikleri → Göster** ile beş dakikalık kesintisiz izleme yap. Başta ve sonda çözünürlüğü, tampon süresini ve kare sayaçlarını not et. Atlanan kare farkını toplam kare farkına bölüp 100 ile çarp. Desteklenmeyen ölçümleri boş bırak. Donma sayısını ve toplam bekleme süresini ayrıca yaz.
