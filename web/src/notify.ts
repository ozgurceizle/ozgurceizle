/** Sistem bildirimi (masaüstü ve Android). İzin yoksa bir kez sorulur; reddedilirse sessiz kalınır. */
import {isPermissionGranted, requestPermission, sendNotification} from '@tauri-apps/plugin-notification';

import {ozellikVar} from './kopruModu';
import {getSettings} from './settings';

export async function notifyNewEpisodes(body: string) {
  if (!getSettings().notifyNewEpisodes || !ozellikVar('bildirim')) return;
  try {
    let granted = await isPermissionGranted();
    if (!granted) granted = (await requestPermission()) === 'granted';
    if (granted) sendNotification({title: 'Özgürce İzle', body});
  } catch {
    /* eklenti yok (tarayıcıda önizleme) */
  }
}

/** Ayardan bağımsız sistem bildirimi (kullanıcının kendi kurduğu hatırlatıcılar). */
export async function notifyNow(body: string) {
  if (!ozellikVar('bildirim')) return;
  try {
    let granted = await isPermissionGranted();
    if (!granted) granted = (await requestPermission()) === 'granted';
    if (granted) sendNotification({title: 'Özgürce İzle', body});
  } catch {
    /* eklenti yok (tarayıcıda önizleme) */
  }
}
