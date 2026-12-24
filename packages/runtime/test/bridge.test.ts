// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createBridgeClient } from '../src/bridge-client.js';

describe('crosshairs:v1 bridge client (child frame side)', () => {
  it('feat-0019:happy feat-0007:happy redacts through the token-aware matcher before postMessage and numbers envelopes monotonically', () => {
    const sent: any[] = [];
    const target = { postMessage: (m: unknown, origin: string) => sent.push({ m, origin }) } as unknown as Window;
    const c = createBridgeClient({ mfe: 'frame-widget', targetOrigin: 'http://localhost:4100', target });
    c.send({ op: 'write', resource: 'storage::local::refresh_token', value: 'CANARY-rt-1' });
    c.send({ op: 'write', resource: 'storage::local::prefs', value: JSON.stringify({ theme: 'dark', apiKey: 'CANARY-k-2' }) });
    expect(sent.map((s) => s.m.seq)).toEqual([1, 2]);
    expect(sent.every((s) => s.origin === 'http://localhost:4100' && s.m.protocol === 'crosshairs:v1')).toBe(true);
    const text = JSON.stringify(sent);
    expect(text).not.toContain('CANARY-rt-1');
    expect(text).not.toContain('CANARY-k-2');
    expect(sent[1].m.payload.value).toContain('"theme":"dark"');
  });
});
