Two tiny apps built by `../../rsbuild-build.test.ts` with `pluginCrosshairs()` and no options:
a remote whose manifest only names its team, and a host whose federation config lists no Crosshairs runtime plugin.

The remote's package.json sets `"sideEffects": false` on purpose: the registration must survive it.
