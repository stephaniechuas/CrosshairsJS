import { previewValue } from './redact.js';

/**
 * Child-frame side of the hardened crosshairs:v1 bridge. Values are redacted through the
 * token-aware matcher *before* postMessage; the host re-validates origin, source, size and sequence.
 */
export function createBridgeClient(opts: { mfe: string; targetOrigin: string; entryUrl?: string; target?: Window }) {
  let seq = 0;
  const target = opts.target ?? window.parent;
  return {
    send(payload: { kind?: 'seam' | 'violation' | 'error'; op?: string; resource?: string; value?: unknown }) {
      const key = String(payload.resource ?? '').split('::').pop() ?? '';
      const envelope = {
        protocol: 'crosshairs:v1', mfe: opts.mfe, seq: ++seq, entryUrl: opts.entryUrl,
        payload: { kind: payload.kind ?? 'seam', op: payload.op ?? 'event', resource: payload.resource, value: previewValue(key, payload.value) },
      };
      target.postMessage(envelope, opts.targetOrigin);
      return envelope;
    },
  };
}
