export const EXIT_CODES = Object.freeze({
  ok: 0,
  needsInput: 3,
  needsAuthorization: 4,
  unsupported: 5,
  incomplete: 6,
  failed: 1,
  cleanupIncomplete: 7,
});

export function exitCodeFor(status) {
  return EXIT_CODES[status] ?? 1;
}
