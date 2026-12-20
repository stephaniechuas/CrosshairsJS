// Re-export the runtime's redaction so adapters never serialize props unbounded.
export { sanitize } from '@crosshairsjs/runtime';
export const truncate = (s: string, n = 120) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
