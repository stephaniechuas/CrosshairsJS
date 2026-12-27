# @crosshairsjs/cli

The CrosshairsJS CLI. It reads the `.crosshairs/` store offline and answers what broke and why, who owns a resource, what each team has to fix, and whether a team's build and manifest are set up right. No command calls an LLM or sends anything anywhere, except `request`, which reads from a sink that you name.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Setup

Install the CLI in your workspace:

```sh
npm i -D @crosshairsjs/cli
```

Run it from the folder that holds `.crosshairs/`, or pass `--dir`:

```sh
npx crosshairs explain latest
```

`npx crosshairs` runs this CLI only in a workspace that has the package installed. Anywhere else, npx looks on the npm registry for an unrelated package named `crosshairs`. Without installing, use the scoped name, for example `npx @crosshairsjs/cli report`.

The [example output](https://stephaniechuas.github.io/CrosshairsJS/examples) page shows what each command prints.

## Reference

[REFERENCE.md](REFERENCE.md) lists every command, option, and exit code. It is written for agents and ships in the package, at `node_modules/@crosshairsjs/cli/REFERENCE.md`. The docs site has the [CLI reference](https://stephaniechuas.github.io/CrosshairsJS/reference/cli) for people, with examples.
