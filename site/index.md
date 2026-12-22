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
  - title: One dashboard for the whole fleet
    details: crosshairs dashboard turns saved sessions into one static HTML page that ranks findings by team and shows contested state, adoption, and incidents.
    link: /#see-the-whole-fleet-on-one-page
    linkText: See the dashboard
  - title: The evidence stays with you
    details: The runtime sends data to your dev server, or to a sink that your platform provides. A sink on another origin stays blocked until a named person approves it.
---

## How it works

```mermaid
flowchart LR
	BP["Build plugin<br/><small>stamps each function with its MFE, team, file, and line</small>"]
	RT["Runtime<br/><small>records reads and writes on shared state</small>"]
	MW["Dev server or platform sink<br/><small>keeps sessions and incidents</small>"]
	CLI["CLI<br/><small>explain, report, map</small>"]
	Who["Developers, tech leads,<br/>and coding agents"]
	BP --> RT --> MW --> CLI --> Who
```

## See the whole fleet on one page

`npx crosshairs dashboard` writes one static HTML file from the sessions and incidents that you collected. Anyone can open it in a browser, and you can share it like any other file. It needs no server and sends nothing anywhere.

[![The CrosshairsJS dashboard, with a violation leaderboard by team and a findings table that names each writer and its fix location](/dashboard-top.png)](/dashboard.png)

- **Violation leaderboard:** findings by team, with Red, Yellow, and Info counts.
- **Findings:** each finding once, with the writer, the file and line to fix, and the command that explains it.
- **Contested resources:** the shared state that more than one MFE writes.
- **Adoption and compliance:** which remotes are stamped and have a manifest.
- **Incident feed:** each crash, with its writer and victim, filtered by session, journey, or MFE.

This page shows the dashboard from the sandbox's sample sessions. Open [the full dashboard](/dashboard.png) to see every section.

A micro-frontend, or MFE, is a part of a page that one team builds and deploys. When one MFE changes `localStorage`, a window global, a CSS variable, or a cache entry that another MFE reads, CrosshairsJS records both sides.

- **Developers.** Start with [the sandbox tutorial](/tutorial/trace-a-crash), then [add CrosshairsJS to your app](/guide/add-to-your-app).
- **Tech leads.** Start with [decide whether to adopt it](/adopt/evaluate).

The [example output](/examples) shows what the CLI prints. Version 0.5.0 is on npm. To install it, see [install the packages](/guide/add-to-your-app#install-the-packages).
