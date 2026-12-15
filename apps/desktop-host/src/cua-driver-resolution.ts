/** Resolve the packaged Cua Driver native package from its unpacked copy beside app.asar. */

import { realpathSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Files inside one platform package of @trycua/cua-driver. */
const CUA_PLATFORM_PACKAGE_FILE = /\/node_modules\/@trycua\/cua-driver-(?:darwin|win32|linux)-[^/]+\//u

/**
 * @trycua/cua-driver resolves its platform package with require.resolve, joins the native
 * library filename and hands it to dlopen. Only Electron's own fs understands app.asar; dlopen
 * needs a physical path. electron-builder already unpacks the native files beside the archive.
 * Redirect only platform-package resolutions to that unpacked copy; JS and everything else
 * keep resolving inside the archive.
 * @param runtimeDir - Runtime directory (inside app.asar when packaged, an ordinary directory in development).
 * @returns the installed resolver, or undefined for a non-archived runtime.
 */
export function installCuaDriverResolution(runtimeDir: string): ReturnType<typeof registerHooks> | undefined {
  const normalized = runtimeDir.split(sep).join('/')
  const marker = normalized.lastIndexOf('/app.asar/')
  if (marker === -1) return undefined
  const archiveRoot = normalized.slice(0, marker + '/app.asar'.length)
  const sourcePrefix = pathToFileURL(`${archiveRoot}/`).href
  const unpackedPrefix = pathToFileURL(`${archiveRoot}.unpacked/`).href
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context)
      if (!resolved.url.startsWith('file:') || !CUA_PLATFORM_PACKAGE_FILE.test(new URL(resolved.url).pathname)) return resolved
      let canonical: string
      try { canonical = realpathSync(fileURLToPath(resolved.url)) }
      catch { canonical = fileURLToPath(resolved.url) }
      const canonicalUrl = pathToFileURL(canonical).href
      if (!canonicalUrl.startsWith(sourcePrefix)) return resolved
      return { ...resolved, url: unpackedPrefix + canonicalUrl.slice(sourcePrefix.length) }
    },
  })
}
