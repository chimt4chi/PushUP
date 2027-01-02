// The website: landing page at /, feedback form at /feedback/, admin page at /admin/. Separate from the app, which builds from the project root.
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))
export default defineConfig({
  root: here('.'),
  envDir: here('..'),
  base: './',
  server: { port: 5174, strictPort: true, fs: { allow: [here('..')] } },
  build: { outDir: here('../dist-site'), emptyOutDir: true, target: 'es2022', rollupOptions: { input: [here('index.html'), here('admin/index.html'), here('privacy/index.html'), here('feedback/index.html'), here('delete-account/index.html')] } },
})
