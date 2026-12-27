import { existsSync, readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { build } from 'esbuild'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

// The Word surface and its React DOM renderer must use the same React runtime,
// even when more than one running Electron dev app is optimizing dependencies.
function wordEditorAssets(): Plugin {
  const source = resolve('src/renderer/word-frame.tsx')
  const html = resolve('src/renderer/word-frame.html')
  const output = resolve('src/renderer/public/word-editor')
  async function compile() {
    const result = await build({
      entryPoints: [source], outfile: 'word-frame.js', write: false, bundle: true,
      platform: 'browser', format: 'esm', target: 'es2022', jsx: 'automatic',
      minify: true, define: { 'process.env.NODE_ENV': '"production"' }
    })
    await mkdir(output, { recursive: true })
    const files = [...result.outputFiles.map(file => [basename(file.path), file.contents] as const), ['index.html', await readFile(html)] as const,
      ['harfbuzz.wasm', await readFile(resolve('node_modules/@docx-editor.dev/core/dist/harfbuzz.wasm'))] as const]
    for (const [name, contents] of files) {
      const target = resolve(output, name)
      // Writing identical public assets would reload another open dev editor.
      const previous = await readFile(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return undefined
      })
      if (previous?.equals(contents)) continue
      const temp = target + '.' + randomUUID() + '.tmp'
      await writeFile(temp, contents)
      await rename(temp, target)
    }
  }
  return {
    name: 'word-editor-assets',
    buildStart: compile,
    configureServer(server) {
      server.watcher.add([source, html])
      server.watcher.on('change', async path => {
        if ([source, html].includes(resolve(path))) {
          try { await compile() } catch (error) { server.config.logger.error(String(error)) }
        }
      })
    }
  }
}
function googleDesktopClient() {
  const file = resolve('google-desktop.json')
  if (!existsSync(file)) return null
  const client = JSON.parse(readFileSync(file, 'utf8')).installed
  if (!client?.client_id?.endsWith('.apps.googleusercontent.com') || !client.client_secret) {
    throw new Error('google-desktop.json에 Google 데스크톱 앱용 JSON 파일을 넣어 주세요.')
  }
  return { clientId: client.client_id, clientSecret: client.client_secret }
}

export default defineConfig({
  main: {
    define: { __GOOGLE_DESKTOP__: JSON.stringify(googleDesktopClient()) },
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve('src/main/index.ts'), 'message-worker': resolve('src/main/message-worker.ts'), 'messenger-db-worker': resolve('src/main/messenger-db-worker.ts') }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts'), popup: resolve('src/preload/popup.ts') },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    optimizeDeps: { include: ['jszip', 'pdfjs-dist', '@rhwp/core', '@tiptap/react', '@tiptap/starter-kit', '@tiptap/extension-image', '@tiptap/extension-text-style', 'prosemirror-state'], esbuildOptions: { target: 'es2022' } },
    build: { rollupOptions: { input: { index: resolve('src/renderer/index.html'), compose: resolve('src/renderer/compose.html'), notification: resolve('src/renderer/notification.html') } } },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react(), wordEditorAssets()]
  }
})
