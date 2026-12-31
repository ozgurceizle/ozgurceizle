/**
 * Kullanıcının sildikleri. Eşitleme yalnız buraya yazılanı öteki cihazlardan siler: kaydın bu
 * cihazda bulunmaması (geçmişin 80'e kırpılması, bozulan depo) silme sayılmaz.
 * Mağazalar içe aktardığı için bu dosya hiçbir modüle bağlı değildir.
 */
/** Eşitleme açıksa "1"; hesaba yeni bağlanılmış, ilk birleştirme bitmemişse "ilk". */
export const ACIK_ANAHTARI = 'ozgurceizle.esitleme';
const KUYRUK = 'ozgurceizle.esitleme.silinen';

export interface Silinen {
  tur: 'gecmis' | 'liste' | 'oge' | 'kanal' | 'profil';
  profil: string;
  anahtar: string;
  /** Verilirse kayıt durur, yalnız bu alanları silinir. */
  alanlar?: string[];
}

export function silindi(kayit: Silinen) {
  try {
    if (!localStorage.getItem(ACIK_ANAHTARI)) return;
    localStorage.setItem(KUYRUK, JSON.stringify([...oku(), kayit]));
  } catch {
    /* depolama kapalı: eşitleme de çalışmıyordur */
  }
}

function oku(): Silinen[] {
  try {
    const kayitli: unknown = JSON.parse(localStorage.getItem(KUYRUK) ?? '[]');
    return Array.isArray(kayitli) ? kayitli : [];
  } catch {
    return [];
  }
}

/** Bekleyenleri verir ve kuyruğu boşaltır. */
export function silinenleriAl(): Silinen[] {
  const bekleyen = oku();
  if (bekleyen.length) localStorage.removeItem(KUYRUK);
  return bekleyen;
}
