import { crosshairsFederationPlugin } from './federation.js';

/**
 * Default-export entry for Module Federation's `runtimePlugins` list, so a build tool can add the Crosshairs
 * runtime plugin by path (the Rsbuild plugin does this on hosts). It imports no collector code: it talks to the
 * collector the host booted through `window.__CROSSHAIRS__`, and does nothing when none is running.
 */
export default function crosshairsFederationRuntimePlugin() {
  return crosshairsFederationPlugin();
}
