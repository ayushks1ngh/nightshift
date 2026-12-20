/**
 * Plain UTF-16 code-unit order, as git lists paths and as a bare `.sort()` would.
 * `localeCompare` would change with the locale, so it is not used for paths.
 */
export function byCodeUnit(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}
