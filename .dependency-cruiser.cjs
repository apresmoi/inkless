let hasTypeScript = false;
try {
  require.resolve("typescript");
  hasTypeScript = true;
} catch {
  // Pure-JS CI runs (npm ci -w inkless) cruise packages/inkless/src without TypeScript.
}

/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Modules must form a strict acyclic dependency graph.",
      from: {},
      to: { circular: true },
    },
    {
      name: "inkless-core-no-node-layer",
      severity: "error",
      comment: "packages/inkless/src/core is browser-safe and must never import src/node.",
      from: { path: "^packages/inkless/src/core/" },
      to: { path: "^packages/inkless/src/node/" },
    },
    {
      name: "inkless-core-no-node-builtins",
      severity: "error",
      comment: "packages/inkless/src/core is browser-safe and must never import Node built-in modules.",
      from: { path: "^packages/inkless/src/core/" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "inkless-core-primitives-is-foundation",
      severity: "error",
      comment: "core/primitives is the lowest layer of core and must not depend on other core domains or core/index.js.",
      from: { path: "^packages/inkless/src/core/primitives/" },
      to: { path: "^packages/inkless/src/core/(?!primitives/)" },
    },
    {
      name: "inkless-core-no-deep-cross-domain-imports",
      severity: "error",
      comment: "Cross-domain imports inside packages/inkless/src/core must enter through each domain's index.js facade.",
      from: { path: "^packages/inkless/src/core/(?:(primitives|printers|design|formats|blueprint)/|index\\.js$)" },
      to: {
        path: "^packages/inkless/src/core/(primitives|printers|design|formats|blueprint)/(?!index\\.js$).+\\.js$",
        pathNot: "^packages/inkless/src/core/$1/",
      },
    },
    {
      name: "inkless-core-no-self-barrel",
      severity: "error",
      comment: "Sibling files inside a core domain folder must import each other directly, not via their own index.js.",
      from: { path: "^packages/inkless/src/core/(primitives|printers|design|formats|blueprint)/(?!index\\.js$).+\\.js$" },
      to: { path: "^packages/inkless/src/core/$1/index\\.js$" },
    },
    {
      name: "inkless-node-uses-core-facades",
      severity: "error",
      comment: "packages/inkless/src/node must import core only through core/index.js or core/blueprint/index.js.",
      from: { path: "^packages/inkless/src/node/" },
      to: {
        path: "^packages/inkless/src/core/",
        pathNot: "^packages/inkless/src/core/(index|blueprint/index)\\.js$",
      },
    },
    {
      name: "inkless-formats-no-console",
      severity: "error",
      comment: "node/formats.js must depend on node/paths.js, not node/console/.",
      from: { path: "^packages/inkless/src/node/formats\\.js$" },
      to: { path: "^packages/inkless/src/node/console/" },
    },
    {
      name: "inkless-commands-no-cli-router",
      severity: "error",
      comment: "CLI command modules must not depend back on node/cli.js.",
      from: { path: "^packages/inkless/src/node/commands/" },
      to: { path: "^packages/inkless/src/node/cli\\.js$" },
    },
    {
      name: "inkless-commands-no-cross-imports",
      severity: "error",
      comment: "Sibling CLI commands share helpers through commands/args.js, not by importing each other.",
      from: { path: "^packages/inkless/src/node/commands/(?!args\\.js$)([^/]+)\\.js$" },
      to: {
        path: "^packages/inkless/src/node/commands/(?!args\\.js$)([^/]+)\\.js$",
        pathNot: "^packages/inkless/src/node/commands/$1\\.js$",
      },
    },
    {
      name: "console-shared-is-foundation",
      severity: "error",
      comment: "console/src/shared is the lowest layer and cannot import state, scene, ui, connections, features, or shell.",
      from: { path: "^packages/console/src/shared/" },
      to: { path: "^packages/console/src/(?!shared/)" },
    },
    {
      name: "console-shared-no-blueprint",
      severity: "error",
      comment: "console/src/shared must never import inkless/blueprint so 3D code stays out of the base bundle.",
      from: { path: "^packages/console/src/shared/" },
      to: { path: "^packages/inkless/src/core/blueprint/" },
    },
    {
      name: "console-state-only-depends-on-shared",
      severity: "error",
      comment: "console/src/state is pure domain state and may only import state/ or shared/.",
      from: { path: "^packages/console/src/state/" },
      to: { path: "^packages/console/src/(?!state/|shared/)" },
    },
    {
      name: "console-scene-only-depends-on-state-and-shared",
      severity: "error",
      comment: "console/src/scene is a shared 3D layer and must never import ui, connections, features, or shell.",
      from: { path: "^packages/console/src/scene/" },
      to: { path: "^packages/console/src/(?!scene/|state/|shared/)" },
    },
    {
      name: "console-ui-no-features-scene-or-connections",
      severity: "error",
      comment: "console/src/ui primitives may only import ui/, state/, shared/, and assets/.",
      from: { path: "^packages/console/src/ui/" },
      to: { path: "^packages/console/src/(?!ui/|state/|shared/|assets/)" },
    },
    {
      name: "console-connections-only-depends-on-shared",
      severity: "error",
      comment: "console/src/connections may only import connections/ and shared/.",
      from: { path: "^packages/console/src/connections/" },
      to: { path: "^packages/console/src/(?!connections/|shared/)" },
    },
    {
      name: "console-connections-encapsulated",
      severity: "error",
      comment: "Only console/src/index.ts (and connections/ itself) may import from console/src/connections/.",
      from: {
        path: "^packages/console/src/",
        pathNot: "^packages/console/src/(connections/|index\\.ts$)",
      },
      to: { path: "^packages/console/src/connections/" },
    },
    {
      name: "console-features-independent",
      severity: "error",
      comment: "Feature folders (label, image, formats, model, blueprint) must not import each other.",
      from: { path: "^packages/console/src/(label|image|formats|model|blueprint)/" },
      to: {
        path: "^packages/console/src/(label|image|formats|model|blueprint)/",
        pathNot: "^packages/console/src/$1/",
      },
    },
    {
      name: "console-features-no-shell-imports",
      severity: "error",
      comment: "Feature folders must not depend upward on top-level shell files.",
      from: { path: "^packages/console/src/(label|image|formats|model|blueprint)/" },
      to: { path: "^packages/console/src/[^/]+\\.(ts|tsx)$" },
    },
    {
      name: "console-no-deep-cross-folder-imports",
      severity: "error",
      comment: "Cross-folder imports inside packages/console/src must enter through each folder's index.ts facade.",
      from: { path: "^packages/console/src/(?:(shared|state|scene|ui|connections|formats|label|image|model|blueprint)/|[^/]+\\.tsx?$)" },
      to: {
        path: "^packages/console/src/(shared|state|scene|ui|connections|formats|label|image|model|blueprint)/(?!index\\.ts$).+\\.tsx?$",
        pathNot: "^packages/console/src/$1/",
      },
    },
    {
      name: "console-no-self-barrel",
      severity: "error",
      comment: "Sibling files inside a console folder must import each other directly, not via their own index.ts.",
      from: { path: "^packages/console/src/(shared|state|scene|ui|connections|formats|label|image|model|blueprint)/(?!index\\.ts$).+\\.tsx?$" },
      to: { path: "^packages/console/src/$1/index\\.ts$" },
    },
    {
      name: "workspaces-use-public-exports",
      severity: "error",
      comment: "packages/app and site must import inkless and @inkless/console via their public package entrypoints, never internal files.",
      from: { path: "^(packages/app|site)/src/" },
      to: {
        path: "^packages/(inkless|console)/src/",
        pathNot: "^packages/(inkless/src/(core/index|core/blueprint/index|node/index)\\.js|console/src/(index\\.ts|styles/console\\.css))$",
      },
    },
    {
      name: "no-console-orphans",
      severity: "error",
      comment: "No unreachable dead modules inside packages/console or packages/inkless.",
      from: {
        orphan: true,
        path: "^packages/(console|inkless)/src/",
        pathNot: [
          "\\.d\\.ts$",
          "^packages/console/src/(main|index)\\.tsx?$",
          "^packages/inkless/src/(core|node)/index\\.js$",
          "^packages/inkless/src/core/blueprint/index\\.js$",
        ],
      },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    ...(hasTypeScript
      ? {
          tsPreCompilationDeps: true,
          tsConfig: { fileName: "packages/console/tsconfig.json" },
        }
      : {}),
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
