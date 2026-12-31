import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    server: "src/server.ts",
    identity: "src/identity/index.ts",
    cli: "src/bin.ts",
  },
  noExternal: ["oauth4webapi"],
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  shims: true,
});
