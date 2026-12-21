/**
 * All remotes load through the Module Federation 2 runtime: two MF1 containers (remoteEntry.js, var)
 * and one MF2 remote (mf-manifest.json). Crosshairs attaches through the MF runtime plugin, so this
 * file has no Crosshairs code at all.
 */
import { registerRemotes, loadRemote } from '@module-federation/enhanced/runtime';

export interface RemoteModule { mount(el: HTMLElement): Promise<() => void> | (() => void) }

const REMOTES = {
  'remote-react': { name: 'remote_react', entry: `${__SANDBOX_URLS__.remoteReact}/remoteEntry.js`, type: 'var', entryGlobalName: 'remote_react' },
  'remote-angular': { name: 'remote_angular', entry: `${__SANDBOX_URLS__.remoteAngular}/remoteEntry.js`, type: 'var', entryGlobalName: 'remote_angular' },
  'remote-wishlist': { name: 'remote_wishlist', entry: `${__SANDBOX_URLS__.remoteWishlist}/mf-manifest.json` },
  'remote-legacy': { name: 'remote_legacy', entry: `${__SANDBOX_URLS__.remoteLegacy}/remoteEntry.js`, type: 'var', entryGlobalName: 'remote_legacy' },
} as const;

export type RemoteKey = keyof typeof REMOTES;
let registered = false;

export async function loadRemoteModule(key: RemoteKey): Promise<RemoteModule> {
  if (!registered) { registerRemotes(Object.values(REMOTES) as any); registered = true; }
  const mod = await loadRemote<RemoteModule>(`${REMOTES[key].name}/mount`);
  if (!mod) throw new Error(`remote ${key} did not load`);
  return mod;
}
