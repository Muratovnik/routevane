import { join } from 'node:path'

export function desktopPaths({ isPackaged, appPath, resourcesPath }) {
  const root = join(appPath, '..')
  const resources = isPackaged ? resourcesPath : join(root, '.cache/build')
  return {
    resources,
    binary: join(
      resources,
      process.platform === 'win32' ? 'routevane.exe' : 'routevane',
    ),
    assets: isPackaged
      ? join(appPath, 'assets')
      : join(root, '.cache/desktop/assets'),
    catalog: isPackaged ? join(resources, 'catalog') : join(root, 'catalog'),
  }
}
