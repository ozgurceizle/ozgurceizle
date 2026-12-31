/** Çocuk profili seçenekleri; telefon, bilgisayar ve TV'deki düzenleme ekranı aynı listeyi gösterir. */
export const AGE_LIMITS = [
  {value: 0, label: 'Yok'},
  {value: 7, label: '7 yaş ve altı'},
  {value: 13, label: '13 yaş ve altı'},
  {value: 16, label: '16 yaş ve altı'},
];
export const DAILY_LIMITS = [
  {value: 0, label: 'Sınırsız'},
  {value: 30, label: '30 dakika'},
  {value: 60, label: '1 saat'},
  {value: 90, label: '1,5 saat'},
  {value: 120, label: '2 saat'},
  {value: 180, label: '3 saat'},
];
export const BEDTIMES = ['', '19:30', '20:00', '20:30', '21:00', '21:30', '22:00', '22:30', '23:00']
  .map(value => ({value, label: value || 'Yok'}));
