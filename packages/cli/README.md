# @crosshairsjs/cli

The CrosshairsJS CLI. It reads the `.crosshairs/` store offline and answers what broke and why, who owns a resource, what each team should fix, and whether a team's build and manifest are set up. No command calls an LLM or sends data anywhere, except `request`, which reads from a sink that you name.

Part of [CrosshairsJS](https://github.com/stephaniechuas/CrosshairsJS). Version 0.5.1.

## Install

```sh
npm i -D @crosshairsjs/cli
```

Install it in the workspace before you run `npx crosshairs`. Outside a workspace that has it, run `npx @crosshairsjs/cli`. A bare `npx crosshairs` asks the npm registry for a package named `crosshairs`, which is not CrosshairsJS.

## Set up

Write a micro-frontend's first manifest, then check its build:

```sh
npx crosshairs init --mfe remote-cart --team team-cart
npx crosshairs doctor --dist dist
```

After a crash in dev, explain the incident:

```sh
npx crosshairs explain latest
```

## Reference

The [CLI reference](https://stephaniechuas.github.io/CrosshairsJS/reference/cli) lists every command, option, and exit code, with example output. The [example output](https://stephaniechuas.github.io/CrosshairsJS/examples) page shows real output from sandbox sessions.
