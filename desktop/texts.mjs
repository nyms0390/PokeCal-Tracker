// The few sentences the desktop app says itself, outside the pages (which have ui/i18n.mjs): English and Traditional
// Chinese, by the language the page is in.
const ZH = {
  'PokéCal Tracker could not start': 'PokéCal Tracker 無法啟動',
  'The log has the details:': '詳細內容在記錄檔：',
  'A live capture is running': '正在即時擷取',
  'Closing the window stops sharing, and the capture ends.': '關閉視窗會停止分享，擷取也會結束。',
  'Close': '關閉',
  'Keep it open': '繼續開著',
  'Whole screen': '整個螢幕',
  'Whole screen {n}': '整個螢幕 {n}',
  'Cancel': '取消',
  'Screen recording is not allowed': '尚未允許螢幕錄製',
  'Allow PokéCal Tracker in System Settings, Privacy & Security, Screen Recording, then start it again.': '請到「系統設定」的「隱私權與安全性」>「螢幕錄製」允許 PokéCal Tracker，然後重新開啟。',
};

export const ENGLISH = Object.keys(ZH);

export function say(lang, text, values = {}) {
  const line = /^zh/i.test(lang ?? '') ? ZH[text] ?? text : text;
  return line.replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? ''));
}
