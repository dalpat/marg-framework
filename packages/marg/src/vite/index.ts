/**
 * marg/vite: the Vite plugin for the app's frontend, like Laravel's `laravel-vite-plugin`.
 *
 * ```ts
 * // vite.config.ts
 * import { marg } from 'marg/vite'
 *
 * export default defineConfig({ plugins: [marg(), react(), tailwindcss()] })
 * ```
 */
import type { Plugin } from 'vite'

/** The page of the frontend: the HTML file Vite starts from. */
export const frontendPage = 'resources/views/app.html'

/** Where `marg build` writes the frontend (served at `/build/`), and its page in there. */
export const frontendBuildFolder = 'public/build'
export const builtFrontendPage = 'public/build/index.html'

/**
 * Sets up Vite for a Marg app:
 * - the page is `resources/views/app.html` (code in `resources/js`, styles in `resources/css`);
 * - `marg build` writes to `public/build/` (hashed files, `manifest.json`, and the page as
 *   `index.html`), which the app serves at `/build/`;
 * - `marg dev` serves Vite at `/build/` on the app's own URL.
 *
 * Everything can still be changed in `vite.config.ts`: your settings win.
 */
export function marg(): Plugin {
  return {
    name: 'marg',
    // After Vite's own plugins, so the page has been written when it is renamed.
    enforce: 'post',
    config: () => ({
      base: '/build/',
      // `public/` is served by the app itself (in development too), not by Vite.
      publicDir: false,
      build: {
        outDir: frontendBuildFolder,
        emptyOutDir: true,
        manifest: 'manifest.json',
        rolldownOptions: { input: frontendPage },
      },
      server: {
        // Backend files change often (the compiler's output, the database); the frontend
        // never imports them.
        watch: { ignored: ['**/dist/**', `**/${frontendBuildFolder}/**`, '**/database/**'] },
      },
    }),
    generateBundle(_options, bundle) {
      // Vite keeps the page's folders (public/build/resources/views/app.html): it becomes
      // public/build/index.html.
      const page = bundle[frontendPage]
      if (page?.type !== 'asset') return
      delete bundle[frontendPage]
      this.emitFile({ type: 'asset', fileName: 'index.html', source: page.source })
    },
  }
}
