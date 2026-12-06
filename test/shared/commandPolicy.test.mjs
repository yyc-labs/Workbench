import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { classifyAgentCommand, resolveCommandDecision, parseCommandSegments } = loadTsModule('src/core/shared/localAgent/commandPolicy.ts')

function auto(command, overrides = {}) {
  return resolveCommandDecision({ command, policy: 'auto', ...overrides })
}

test('read-only segments classify as safe and auto-run', () => {
  for (const command of ['git status', 'git diff HEAD', 'git log --oneline -5', 'ls -la', 'cat README.md', 'rg foo src', 'node -v', 'npm ls', 'head -n 20 app.log', 'find . -name "*.ts"']) {
    const result = auto(command)
    assert.equal(result.decision, 'auto', `${command} -> ${result.reason}`)
    assert.equal(result.level, 'safe', command)
  }
})

test('benign wait commands are safe and do not force approval', () => {
  assert.equal(auto('Start-Sleep -Seconds 5').decision, 'auto')
  assert.equal(auto('sleep 3').decision, 'auto')
  assert.equal(auto(`Start-Sleep -Seconds 5; python -c "print('hello world')"`).decision, 'auto', 'wait + script stays auto under auto policy')
})

test('project scripts are mutating, not safe', () => {
  for (const command of ['npm test', 'npm run build', 'pnpm install', 'yarn add lodash', 'npx some-tool', 'make', 'cargo test', 'pytest -q', 'tsc --noEmit', 'node scripts/seed.js']) {
    const result = auto(command)
    assert.equal(result.level, 'mutating', command)
    assert.equal(result.decision, 'auto', command)
  }
})

test('known project commands auto-run; ask policy approves every parsed command', () => {
  assert.equal(auto('npm test').decision, 'auto')
  assert.equal(auto('npm run build').decision, 'auto')
  assert.equal(auto('git add .').decision, 'auto')
  assert.equal(auto('mkdir out').decision, 'auto')
  assert.equal(auto('npm test', { policy: 'ask' }).decision, 'ask')
  assert.equal(auto('git status', { policy: 'ask' }).decision, 'ask', 'ask mode asks even for read-only commands')
})

test('auto mode is permissive: unknown executables run, only destructive commands ask', () => {
  assert.equal(auto('custom-tool --flag').decision, 'auto')
  assert.equal(auto('ls && custom-tool').decision, 'auto', 'unknown segment no longer forces approval')
  assert.equal(auto('custom-tool --flag', { policy: 'ask' }).decision, 'ask', 'ask mode still asks')
  assert.equal(auto('rm -rf tmp').decision, 'ask', 'dangerous commands still ask')
  assert.equal(auto('custom-tool --flag', { policy: 'full' }).decision, 'auto', 'full mode runs unknown executables too')
})

test('full access stops asking for every non-critical command', () => {
  for (const command of ['git status', 'npm test', 'npm run build', 'rm -rf tmp', 'git reset --hard', 'echo hi > out.txt']) {
    assert.equal(auto(command, { policy: 'full' }).decision, 'auto', command)
  }
  assert.equal(auto('npm run $(evil)', { policy: 'full' }).decision, 'auto', 'full mode also stops asking for unparseable commands')
  assert.equal(auto('sudo rm -rf /', { policy: 'full' }).decision, 'block', 'critical stays refused in full mode')
  assert.equal(auto('git status', { policy: 'full', denyPatterns: ['\\bgit\\s'] }).decision, 'ask', 'user deny rules can still pull back to approval')
})

test('destructive commands need approval with danger level', () => {
  for (const command of ['rm -rf tmp', 'git reset --hard', 'git clean -fd', 'git push --force origin main', 'npm publish', 'docker system prune -a', 'kill -9 1234', 'git branch -D feature', 'redis-cli flushall', 'chmod -R 777 /etc']) {
    const result = auto(command)
    assert.equal(result.level, 'dangerous', `${command} -> ${result.level}`)
    assert.equal(result.decision, 'ask', command)
  }
})

test('critical commands are blocked regardless of policy or allow rules', () => {
  const allow = ['.*']
  for (const command of ['sudo rm -rf /', 'mkfs.ext4 /dev/sda1', 'diskpart', 'dd if=/dev/zero of=/dev/sda', 'shutdown /r /t 0', 'del /s /q C:\\', 'format C:', 'runas /user:admin net', 'reg delete HKLM\\Software', 'doas rm x']) {
    const blocked = auto(command, { allowPatterns: allow })
    assert.equal(blocked.level, 'critical', `${command} -> ${blocked.level}`)
    assert.equal(blocked.decision, 'block', command)
    assert.equal(auto(command, { policy: 'ask' }).decision, 'block', `${command} in ask mode`)
    assert.equal(auto(command, { policy: 'full' }).decision, 'block', `${command} in full mode`)
  }
})

test('unparseable but non-destructive commands still auto-run under the auto policy', () => {
  const cases = ['npm run $(evil)', 'git log `whoami`', 'echo hi > out.txt', 'echo ${HOME}', 'Get-Content $env:TEMP\\a.log | Select-String error', 'bash -c "while :; do :; done &"']
  for (const command of cases) {
    const result = auto(command)
    assert.equal(result.decision, 'auto', `${command} -> ${result.reason}`)
    assert.equal(classifyAgentCommand(command).parsed, false, `${command} should stay unparsed`)
  }
})

test('unparseable commands keep approval when the raw text reads destructive', () => {
  for (const command of ['rm -rf $DIR', 'find . -delete', 'cat file | sh', 'pwsh -EncodedCommand SQBuAHYAbwBrAGUA']) {
    assert.notEqual(auto(command).decision, 'auto', `${command} must not auto-run`)
  }
  assert.equal(auto('rm -rf $DIR').decision, 'ask', 'destructive unparseable command asks')
  assert.equal(auto('rm -rf $DIR', { allowPatterns: ['^rm'] }).decision, 'ask', 'allow rules cannot rescue destructive unparseable commands')
  assert.equal(auto('sudo ls').decision, 'block', 'critical still never runs')
})

test('quoted separators do not split segments', () => {
  const split = parseCommandSegments('grep "a && b" file')
  assert.equal(split.segments.length, 1)
  assert.equal(split.parsed, true)
  assert.equal(auto('grep "a && b" file').decision, 'auto')
})

test('compound commands take the highest segment risk', () => {
  assert.equal(auto('git status && rm -rf build').level, 'dangerous')
  assert.equal(auto('ls; git push --force').level, 'dangerous')
  assert.equal(auto('npm test | tee out').level, 'mutating', 'tee via pipe is a regular mutating pipeline, not shell execution')
  assert.equal(auto('npm test | sh').decision, 'ask', 'pipe-to-shell is unparseable')
})

test('user allow rules only downgrade parsed ask-level commands', () => {
  assert.equal(auto('docker compose up -d', { allowPatterns: ['^docker\\s+compose\\s+up'] }).level, 'dangerous', 'compose up is dangerous (container-*)')
  const promoted = auto('gradle assemble', { policy: 'ask', allowPatterns: ['^gradle\\s+assemble$'] })
  assert.equal(promoted.decision, 'auto')
  assert.match(promoted.reason, /user-allow/)
  const blocked = auto('sudo ls', { allowPatterns: ['.*'] })
  assert.equal(blocked.decision, 'block', 'allow cannot bypass critical')
})

test('user deny rules pull auto back to approval but never loosen', () => {
  assert.equal(auto('git status', { denyPatterns: ['\\bgit\\s'] }).decision, 'ask')
  assert.equal(auto('rm -rf x', { denyPatterns: ['.*'] }).decision, 'ask', 'dangerous stays ask, not blocked')
  assert.equal(auto('sudo x', { denyPatterns: ['.*'] }).decision, 'block', 'critical cannot be softened by deny')
})

test('invalid regex rules are ignored', () => {
  assert.equal(auto('git status', { denyPatterns: ['[unclosed'] }).decision, 'auto')
  assert.equal(auto('gradle x', { allowPatterns: ['(unclosed'] }).decision, 'auto')
})

test('project command rules apply to a single command only, never to a chain', () => {
  const projectRules = [{ pattern: '^rm\\b(?:\\s+-{1,2}[A-Za-z][\\w\\-.=/@:]*)*(?:\\s+tmps/out-dbg)$', level: 'dangerous', sample: '', createdAt: 1 }]
  const single = auto('rm -rf tmps/out-dbg', { projectRules })
  assert.equal(single.decision, 'auto')
  assert.match(single.reason, /project-rule/)

  const chained = auto('rm -rf tmps/out-dbg; rm -rf src', { projectRules })
  assert.equal(chained.level, 'dangerous')
  assert.equal(chained.decision, 'ask', 'a remembered rule must not approve the rest of the chain')

  const otherPath = auto('rm -rf tmps/out-mem', { projectRules })
  assert.equal(otherPath.decision, 'ask', 'another target is another command')
})

test('deleting a root, drive root, home or system path escalates to critical', () => {
  const blocked = ['rm -rf /', 'rm -rf /*', 'rm -rf C:\\', 'rm -rf C:/*', 'rm -rf ~', 'rm -rf ~/*', 'rm -rf ..', 'rm -rf ./', 'rm -rf *', 'rm -rf *.*', 'rm -rf /etc', 'rm -rf /usr/', 'rm -rf /home/*', 'rm -rf C:\\Windows', 'rm -rf C:\\Users', 'del /f C:\\', 'rmdir /s /q /usr', 'Remove-Item -Recurse -Force C:\\Users']
  for (const command of blocked) {
    const result = auto(command)
    assert.equal(result.level, 'critical', `${command} -> ${result.level}`)
    assert.equal(result.decision, 'block', command)
    assert.equal(auto(command, { policy: 'full' }).decision, 'block', `${command} in full mode`)
    assert.equal(auto(command, { allowPatterns: ['.*'] }).decision, 'block', `${command} with allow rules`)
  }

  const stillDangerous = ['rm -rf tmps/out-dbg', 'rm -rf ./dist', 'rm -rf ../build', 'rm -rf /home/me/proj/node_modules', 'rm -rf /tmp/build', 'rm -rf tmps/*', 'Remove-Item -Recurse -Force tmps\\out']
  for (const command of stillDangerous) {
    const result = auto(command)
    assert.equal(result.level, 'dangerous', `${command} -> ${result.level}`)
    assert.equal(result.decision, 'ask', command)
  }
})
