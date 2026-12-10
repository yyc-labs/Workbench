import { spawn } from 'node:child_process'

export function runCommand(command, args, { cwd, silent = false } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      stdio: silent ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })

    let output = ''
    if (silent) {
      child.stdout.on('data', (chunk) => {
        output += chunk
      })
      child.stderr.on('data', (chunk) => {
        output += chunk
      })
    }

    child.on('error', rejectPromise)
    child.on('exit', (code) => {
      if (code === 0) {
        resolvePromise(output)
        return
      }

      rejectPromise(new Error(`${command} ${args.join(' ')} exited with code ${code ?? 'unknown'}`))
    })
  })
}

function resolveNpmCommand() {
  const npmExecPath = process.env.npm_execpath
  if (typeof npmExecPath === 'string' && npmExecPath.trim()) {
    const trimmedPath = npmExecPath.trim()
    if (trimmedPath.endsWith('.js')) {
      return {
        command: process.execPath,
        argsPrefix: [trimmedPath],
      }
    }

    return {
      command: trimmedPath,
      argsPrefix: [],
    }
  }

  return {
    command: process.platform === 'win32' ? 'npm.cmd' : 'npm',
    argsPrefix: [],
  }
}

export async function runNpm(args, { cwd } = {}) {
  const { command, argsPrefix } = resolveNpmCommand()

  try {
    await runCommand(command, [...argsPrefix, ...args], { cwd })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      throw new Error('unable to locate npm runtime for the nested build step')
    }

    throw error
  }
}
