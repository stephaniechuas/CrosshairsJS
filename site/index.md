---
layout: home
hero:
  name: CrosshairsJS
  text: Find which micro-frontend broke another one
  tagline: CrosshairsJS records which micro-frontend wrote shared browser state, which one read it, and whether that write caused the crash.
  actions:
    - theme: brand
      text: Add it to your app
      link: /guide/add-to-your-app
    - theme: alt
      text: Decide whether to adopt it
      link: /adopt/evaluate
    - theme: alt
      text: Trace a crash in the sandbox
      link: /tutorial/trace-a-crash
features:
  - title: It names the writer and the line
    details: When Checkout crashes on a value that Cart wrote, crosshairs explain names the Cart function, its file and line, and whether the write caused the crash.
  - title: It runs in dev, SIT, and UAT only
    details: The build plugin compiles the instrumentation out unless ENABLE_CROSSHAIRS is true. A production build carries no wrapper, stamp, or runtime import.
  - title: The evidence stays with you
    details: The collector sends data to your dev server or to a collector you run. A sink on another origin stays blocked until a named person approves it.
---

## Who this site is for

A micro-frontend, or MFE, is a part of a page that one team builds and deploys on its own. CrosshairsJS is for apps that load several MFEs through Module Federation, where one MFE can change `localStorage`, a window global, a CSS variable, or a cache entry that another MFE depends on.

- **Developers** add the build plugin and the runtime, then use the CLI to find the cause of a crash. Start with [the sandbox tutorial](/tutorial/trace-a-crash), then [add CrosshairsJS to your app](/guide/add-to-your-app).
- **Tech leads** decide whether to adopt CrosshairsJS and how to roll it out across teams. Start with [decide whether to adopt it](/adopt/evaluate).

To see what the CLI tells you before you install anything, read the [example output](/examples).

Version 0.5.0 is not published to npm yet. [Add CrosshairsJS to your app](/guide/add-to-your-app#install-the-packages) shows how to install it from the repository.
