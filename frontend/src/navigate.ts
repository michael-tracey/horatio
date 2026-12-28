/**
 * Loading a page in full, out of the app's router: Discord's, or one of ours
 * started afresh. On an object so a unit test can spy on it: the tests run in a vm
 * context (vitest's vmThreads, #1336), where jsdom's window.location can be neither
 * replaced nor changed.
 */
export const page = {
  load(url: string) {
    window.location.assign(url);
  },
  reload() {
    window.location.reload();
  },
};
