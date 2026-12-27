// What the website's app says of its own; the Chinese is in ui/locales/zh-tw.mjs (TOLD).
export const NOT_HERE_TEXT = 'The website reads saved turn logs and OCR files, and a window you share. A video file or a YouTube link needs the desktop app.';
export const COULD_NOT_START_TEXT = 'The tracker could not start in this browser.';
export const STORE_FULL_TEXT = 'The change could not be kept in this browser: its storage is full. Delete battles you no longer need or free space on this device, then try again.';
// {why}: the browser's own name for what went wrong, for a report of it.
export const notKeptText = (why) => `The change could not be kept in this browser (${why}). Load the page again, then try again.`;
export const storeClosedText = (why) => `The tracker could not open its storage in this browser (${why}). Allow this site to keep data, then load the page again.`;
