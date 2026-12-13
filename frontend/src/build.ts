/**
 * Which build of the app this is (#1443): set by vite.config.ts's `define` as the app
 * is built. What the device keeps (src/offline) is stamped with it. Answers kept by an
 * older build are put back all the same, marked old, and asked afresh the moment the
 * device is online (#1462): a field added to an answer since (#1405's `former_names`)
 * may be missing from them, and a screen that breaks on one says so. Only a record in
 * another OFFLINE_FORMAT (offline/store.ts) is not put back.
 */
declare const __BUILD_ID__: string;

export const BUILD: string = __BUILD_ID__;
