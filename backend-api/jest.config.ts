import vm from "node:vm";
import type { Config } from "jest";

// sanitize-html depends on htmlparser2 v12, which is pure ESM. Jest can only
// require() an ES module when Node exposes vm.SourceTextModule, which needs
// --experimental-vm-modules. `npm test` passes the flag; a bare `npx jest` does
// not, and then the suites that reach sanitize-html fail with "Must use import
// to load ES Module".
if (typeof (vm as { SourceTextModule?: unknown }).SourceTextModule !== "function") {
  console.warn(
    "backend-api tests need --experimental-vm-modules. Run `npm test -- <path>` instead of `npx jest <path>`.",
  );
}

const config: Config = {
  testEnvironment: "node",
  testMatch: ["**/__tests__/**/*.test.ts"],
  moduleFileExtensions: ["ts", "js", "json", "node"],
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.json", diagnostics: false }],
  },
  testTimeout: 10000,
};

export default config;
