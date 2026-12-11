import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { runInstaller } from '../update/support/installer'

it('records a nonzero exit and keeps the available NSIS log', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'routevane-installer-'))
  try {
    await writeFile(join(dir, 'install.log'), 'fixture NSIS log')
    await expect(
      runInstaller({
        executable: process.execPath,
        args: ['-e', 'process.exit(7)'],
        env: process.env,
        timeoutMs: 10_000,
        installDir: dir,
        outputDirectory: dir,
        name: 'rejected',
      }),
    ).rejects.toThrow('Silent installer failed')
    const report = JSON.parse(
      await readFile(join(dir, 'installer-rejected.json'), 'utf8'),
    )
    expect(report).toMatchObject({
      timedOut: false,
      exitCode: 7,
      nsisLog: 'installer-rejected.log',
    })
    expect(await readFile(join(dir, report.nsisLog), 'utf8')).toBe(
      'fixture NSIS log',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('records the termination of an installer that exceeds its deadline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'routevane-installer-'))
  try {
    await expect(
      runInstaller({
        executable: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        env: process.env,
        timeoutMs: 100,
        installDir: dir,
        outputDirectory: dir,
        name: 'timeout',
      }),
    ).rejects.toThrow('Silent installer failed')
    const report = JSON.parse(
      await readFile(join(dir, 'installer-timeout.json'), 'utf8'),
    )
    expect(report).toMatchObject({
      timedOut: true,
      killRequested: true,
      nsisLog: null,
    })
    expect(report.signal !== null || report.exitCode !== null).toBe(true)
    expect(report.elapsedMs).toBeGreaterThanOrEqual(95)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
