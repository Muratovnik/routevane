/**
 * Shared product-lifecycle harness for the browser e2e suites.
 *
 * Product instances report the port they bound on stdout. Their readiness
 * response identifies the launch as well as the embedded UI. Teardown owns
 * only the child it started and waits a bounded time for exit.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { isolatedProductEnvironment } from './environment'

/** How long stopOwnedProduct waits for a signal to take effect before escalating or giving up. */
const STOP_TIMEOUT_MILLISECONDS = 5000
const READY_TIMEOUT_MILLISECONDS = 10000

export interface SpawnedProduct {
  /** The underlying child process, exposed for stopOwnedProduct and tests that need it directly. */
  readonly process: ChildProcess
  /** Prefix of stdout containing the announced listening address. */
  stdout(): string
  /** Combined stdout+stderr captured so far, for diagnostics when the product never became ready. */
  output(): string
  /** True while the process has not exited and did not fail to spawn. */
  isAlive(): boolean
  /** Throws, naming the captured spawn error or output, unless the process is still alive. */
  assertAlive(): void
}

/**
 * spawnProduct starts the binary and wires stdout/stderr/error capture so a
 * caller can diagnose an early exit or a spawn failure without inventing its
 * own listeners at every call site.
 */
export const spawnProduct = (
  command: string,
  args: string[],
  options: SpawnOptions,
): SpawnedProduct => {
  const child = spawn(command, args, {
    ...options,
    env: isolatedProductEnvironment(options.env),
  })
  let output = ''
  let stdout = ''
  let processError: Error | undefined
  child.on('error', (error) => {
    // A failed signal also emits `error`; only a missing PID proves that
    // spawning failed. Diagnostics must not authorize deleting live data.
    processError = error
  })
  child.stdout?.on('data', (chunk: Buffer) => {
    const message = chunk.toString()
    if (!stdout.includes('\n') && stdout.length < 512)
      stdout += message.slice(0, 512 - stdout.length)
    output += message
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    output += chunk.toString()
  })
  const isAlive = (): boolean =>
    child.pid !== undefined &&
    child.exitCode === null &&
    child.signalCode === null
  const assertAlive = (): void => {
    if (!isAlive()) {
      throw new Error(
        `Routevane browser server exited early: ${processError?.message ?? output}`,
      )
    }
  }
  return {
    process: child,
    stdout: () => stdout,
    output: () => output,
    isAlive,
    assertAlive,
  }
}

export const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds))

export const resolvesWithin = async (
  value: Promise<unknown>,
  milliseconds: number,
): Promise<boolean> =>
  new Promise((resolveWithin, reject) => {
    const timeout = setTimeout(() => resolveWithin(false), milliseconds)
    void value.then(
      () => {
        clearTimeout(timeout)
        resolveWithin(true)
      },
      (error: unknown) => {
        clearTimeout(timeout)
        reject(error)
      },
    )
  })

export interface TestServer extends SpawnedProduct {
  readonly fixtureID: string
}

export const spawnTestServer = (
  binary: string,
  cwd: string,
  catalog: string,
  dataRoot: string,
  port = 0,
): TestServer => {
  const fixtureID = randomUUID()
  const spawned = spawnProduct(
    binary,
    [
      'serve',
      '--port',
      String(port),
      '--catalog-dir',
      catalog,
      '--data-dir',
      dataRoot,
    ],
    {
      cwd,
      env: { ...process.env, ROUTEVANE_FIXTURE_ID: fixtureID },
      stdio: 'pipe',
      windowsHide: true,
    },
  )
  return { ...spawned, fixtureID }
}

export const waitForBoundOrigin = async (
  server: TestServer,
): Promise<string> => {
  const deadline = Date.now() + READY_TIMEOUT_MILLISECONDS
  while (Date.now() < deadline) {
    server.assertAlive()
    const stdout = server.stdout()
    if (stdout.length === 512 && !stdout.includes('\n'))
      throw new Error('test server announcement exceeds 512 bytes')
    if (stdout.includes('\n')) {
      const firstLine = stdout.split('\n', 1)[0]?.trim()
      if (!firstLine || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(firstLine))
        throw new Error('test server announced an invalid IPv4 loopback origin')
      return new URL(firstLine).origin
    }
    await delay(25)
  }
  throw new Error(`test server did not announce its port: ${server.output()}`)
}

/** One deadline covers both response headers and the generated UI body. */
export const waitForAuthenticatedRoot = async (
  product: {
    origin: string
    fixtureID: string
    expectedUIDigest: string
    assertAlive(): void
  },
  timeoutMilliseconds = READY_TIMEOUT_MILLISECONDS,
): Promise<void> => {
  const deadline = Date.now() + timeoutMilliseconds
  let lastFailure = 'listener did not accept a request'
  while (Date.now() < deadline) {
    product.assertAlive()
    try {
      const response = await fetch(`${product.origin}/`, {
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      })
      try {
        if (response.status === 200) {
          if (
            response.headers.get('x-routevane-fixture-id') !== product.fixtureID
          )
            throw new Error(
              'listener identity mismatch: different fixture instance',
            )
          const digest = response.headers.get('x-routevane-ui-digest')
          if (digest !== product.expectedUIDigest) {
            throw new Error(
              `listener identity mismatch: got ${digest ?? 'missing'}, want ${product.expectedUIDigest}`,
            )
          }
          // Nuxt owns the optional root attributes; the element id identifies
          // the generated application for this startup handshake.
          if (!/<div\s+id="__nuxt"(?:\s|>)/.test(await response.text())) {
            throw new Error(
              'listener did not return the generated Routevane UI',
            )
          }
          return
        }
        lastFailure = `root returned ${response.status}`
      } finally {
        await response.body?.cancel().catch(() => {})
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith('listener identity')
      ) {
        throw error
      }
      lastFailure = error instanceof Error ? error.message : String(error)
    }
    const remaining = deadline - Date.now()
    if (remaining > 0) await delay(Math.min(25, remaining))
  }
  product.assertAlive()
  throw new Error(
    `Routevane browser server did not become ready: ${lastFailure}`,
  )
}

/**
 * stopOwnedProduct asks a child process this suite owns to exit, waits up to
 * `timeoutMilliseconds` for the exit event, and escalates to SIGKILL exactly
 * once before giving up. It never resolves while the process might still be
 * running, so a caller that awaits it can safely reuse the port the process
 * held — unlike a bare `kill()` plus an unbounded `once(child, 'exit')`,
 * which hangs forever if the first signal is ignored.
 */
export const stopOwnedProduct = async (
  child: ChildProcess,
  timeoutMilliseconds = STOP_TIMEOUT_MILLISECONDS,
): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null)
    throw new Error('owned Routevane child exited before teardown')
  const waiting = new AbortController()
  const exited = once(child, 'exit', { signal: waiting.signal })
  // kill() can emit `error` and return false before the waiter is awaited.
  // Its rejection stays handled even when that branch throws immediately.
  void exited.catch(() => {})
  try {
    if (!child.kill())
      throw new Error('owned Routevane child could not be terminated')
    if (await resolvesWithin(exited, timeoutMilliseconds)) return
    if (!child.kill('SIGKILL'))
      throw new Error('owned Routevane child resisted termination')
    if (!(await resolvesWithin(exited, timeoutMilliseconds)))
      throw new Error('owned Routevane child did not confirm exit')
  } finally {
    // A timeout or failed kill leaves no exit/error listeners on a live child.
    waiting.abort()
  }
}

/** A retry gets a fresh directory without touching an earlier owner's data. */
export const createOwnedProductData = async (
  parent: string,
  prefix: string,
): Promise<string> => {
  await mkdir(parent, { recursive: true })
  return mkdtemp(join(parent, `${prefix}-`))
}

/** Stop only this child and remove its data only after it is known to be gone. */
export const stopOwnedProductData = async (
  spawned: SpawnedProduct,
  port: number,
  dataRoot: string,
  timeoutMilliseconds = STOP_TIMEOUT_MILLISECONDS,
): Promise<unknown> => {
  let cleanupError: unknown
  try {
    if (spawned.isAlive())
      await stopOwnedProduct(spawned.process, timeoutMilliseconds)
    if (port !== 0) await assertPortBindable(port)
  } catch (error) {
    cleanupError = error
  }
  if (spawned.isAlive()) {
    return new Error(
      `owned Routevane child is still running; data preserved at ${dataRoot}`,
      { cause: cleanupError },
    )
  }
  try {
    await rm(dataRoot, { force: true, recursive: true })
    if (existsSync(dataRoot))
      throw new Error('browser data cleanup did not complete')
  } catch (error) {
    cleanupError ??= error
  }
  return cleanupError
}

/**
 * reserveLoopbackPort hands back a port that is provably an IPv4 loopback
 * port and provably bindable again immediately after release, so the caller
 * never hands the product a port number that only looked free.
 */
export const reserveLoopbackPort = async (): Promise<number> => {
  const listener = createServer()
  await listenOnLoopback(listener, 0)
  const address = listener.address()
  if (
    address === null ||
    typeof address === 'string' ||
    address.address !== '127.0.0.1'
  ) {
    await closeServer(listener)
    throw new Error('failed to reserve an IPv4 loopback port')
  }
  const reservedPort = address.port
  await closeServer(listener)
  await assertPortBindable(reservedPort)
  return reservedPort
}

/** assertPortBindable proves a port is actually free by binding and releasing it. */
export const assertPortBindable = async (
  candidatePort: number,
): Promise<void> => {
  const listener = createServer()
  await listenOnLoopback(listener, candidatePort)
  await closeServer(listener)
}

const listenOnLoopback = async (
  listener: Server,
  candidatePort: number,
): Promise<void> => {
  await new Promise<void>((resolveListen, rejectListen) => {
    const rejectOnce = (error: Error) => {
      listener.off('listening', resolveListen)
      rejectListen(error)
    }
    listener.once('error', rejectOnce)
    listener.once('listening', () => {
      listener.off('error', rejectOnce)
      resolveListen()
    })
    listener.listen({ exclusive: true, host: '127.0.0.1', port: candidatePort })
  })
}

const closeServer = async (listener: Server): Promise<void> => {
  await new Promise<void>((resolveClose, rejectClose) => {
    listener.close((error) =>
      error === undefined ? resolveClose() : rejectClose(error),
    )
  })
}
