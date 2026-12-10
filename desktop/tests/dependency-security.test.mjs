import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const desktopRequire = createRequire(import.meta.url)
const builderRequire = createRequire(desktopRequire.resolve('app-builder-lib'))

test('Electron Builder extracts a toolset and strips its top directory', async () => {
  const scratch = resolve(import.meta.dirname, '../../tmp/dependency-tests')
  await mkdir(scratch, { recursive: true })
  const directory = await mkdtemp(join(scratch, 'builder-toolset-'))
  try {
    const file = join(directory, 'release', 'bin', 'example')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'fixture tool')
    const archive = join(directory, 'release.tar.gz')
    await builderRequire('tar').create(
      { file: archive, cwd: directory, gzip: true },
      ['release'],
    )
    const { extractArchive } = desktopRequire(
      'app-builder-lib/out/util/electronGet',
    )
    const output = join(directory, 'tools')
    await extractArchive(archive, output)
    assert.equal(
      await readFile(join(output, 'bin', 'example'), 'utf8'),
      'fixture tool',
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
