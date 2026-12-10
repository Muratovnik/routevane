import { execFile } from 'node:child_process'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

// execFile rejects on abort before the OS can report how the process ended.
// A broken installer can also keep an inherited pipe open after termination.
const waitForExitAfterTimeout = async (
  closed: Promise<void>,
): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      closed,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 2_000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Record the last installer state before Playwright starts cleanup. */
export const runInstaller = async (options: {
  executable: string
  args: string[]
  env: NodeJS.ProcessEnv
  timeoutMs: number
  installDir: string
  outputDirectory: string
  name: string
}): Promise<void> => {
  const {
    executable,
    args,
    env,
    timeoutMs,
    installDir,
    outputDirectory,
    name,
  } = options
  const report = join(outputDirectory, `installer-${name}.json`)
  await mkdir(dirname(report), { recursive: true })
  const started = performance.now()
  const deadline = AbortSignal.timeout(timeoutMs)
  const operation = exec(executable, args, {
    env,
    windowsHide: true,
    signal: deadline,
    killSignal: 'SIGKILL',
  })
  const closed = new Promise<void>((resolve) =>
    operation.child.once('close', () => resolve()),
  )
  let failure: unknown
  try {
    await operation
  } catch (error) {
    failure = error
  }
  const timedOut = deadline.aborted
  if (timedOut) await waitForExitAfterTimeout(closed)
  const elapsedMs = Math.round(performance.now() - started)
  const log = `installer-${name}.log`
  let copiedLog: string | null = null
  let logError: string | null = null
  try {
    await copyFile(join(installDir, 'install.log'), join(outputDirectory, log))
    copiedLog = log
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      logError = String(error)
  }
  const details = {
    installer: name,
    elapsedMs,
    timeoutMs,
    timedOut,
    killRequested: operation.child.killed,
    exitCode: operation.child.exitCode,
    signal: operation.child.signalCode,
    nsisLog: copiedLog,
    logError,
    error: failure instanceof Error ? failure.message : null,
  }
  await writeFile(report, JSON.stringify(details, null, 2))
  if (failure)
    throw new Error(`Silent installer failed: ${JSON.stringify(details)}`, {
      cause: failure,
    })
}
