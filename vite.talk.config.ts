import { defineConfig } from 'vite';

/** The page that lives inside Claude: readable output, relative paths, no key. */
export default defineConfig({
  root: 'talk',
  base: './',
  publicDir: '../public',
  build: { outDir: '../dist-talk', emptyOutDir: true, minify: false, modulePreload: false, target: 'es2022',
    rollupOptions: { output: { entryFileNames: 'app.js', assetFileNames: '[name][extname]' } } },
});
