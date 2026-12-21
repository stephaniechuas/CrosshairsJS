// Module Federation 2 runtime plugin entry. Only listed in runtimePlugins when ENABLE_CROSSHAIRS=true.
import { crosshairsFederationPlugin } from '@crosshairsjs/runtime';

export default function () {
  return crosshairsFederationPlugin({
    mfeNames: { remote_react: 'remote-react', remote_angular: 'remote-angular', remote_wishlist: 'remote-wishlist', remote_legacy: 'remote-legacy' },
    // MF1 Angular remote ships a remoteEntry.json build manifest; the MF2 remote is registered by its mf-manifest.json.
    manifestPaths: { remote_angular: 'remoteEntry.json', remote_wishlist: 'mf-manifest.json' },
  });
}
