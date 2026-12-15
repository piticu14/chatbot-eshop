import { defineConfig } from 'tsdown';

// Workspace packages export TypeScript source, so they are bundled; npm packages stay external.
export default defineConfig({
  entry: 'src/main.ts',
  format: 'esm',
  platform: 'node',
  dts: false,
  sourcemap: true,
  deps: { alwaysBundle: [/^@eshop-chat\//] },
});
