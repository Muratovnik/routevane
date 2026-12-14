import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { desktopPaths } from '../src/paths.mjs'

const binary = process.platform === 'win32' ? 'routevane.exe' : 'routevane'

test('electron . uses the build, icons and catalog in its own checkout', () => {
  const checkout = resolve(import.meta.dirname, '../../tmp/another checkout')
  const appPath = join(checkout, 'desktop')
  const paths = desktopPaths({
    isPackaged: false,
    appPath,
    resourcesPath: join(appPath, 'node_modules/electron/dist/resources'),
  })
  assert.equal(paths.binary, join(checkout, '.cache/build', binary))
  assert.equal(paths.assets, join(checkout, '.cache/desktop/assets'))
  assert.equal(paths.catalog, join(checkout, 'catalog'))
})

test('the package keeps the core and catalog outside the application archive', () => {
  const resourcesPath = resolve(
    import.meta.dirname,
    '../../tmp/Routevane/resources',
  )
  const appPath = join(resourcesPath, 'app.asar')
  const paths = desktopPaths({ isPackaged: true, appPath, resourcesPath })
  assert.equal(paths.resources, resourcesPath)
  assert.equal(paths.binary, join(resourcesPath, binary))
  assert.equal(paths.assets, join(appPath, 'assets'))
  assert.equal(paths.catalog, join(resourcesPath, 'catalog'))
})
