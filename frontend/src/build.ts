/**
 * Which build of the app this is (#1443): set by vite.config.ts's `define` as the app
 * is built. What the device keeps (src/offline) is stamped with it, and answers kept
 * by another build are not put back: a field added to an answer since (#1405's
 * `former_names`) would be missing from them.
 */
declare const __BUILD_ID__: string;

export const BUILD: string = __BUILD_ID__;
