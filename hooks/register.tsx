import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Job, Row } from '../types'
import { framesOf, pointsOf, readLog, rowOf } from './progress'
import type { Point } from './progress'

const EVERY_MS = 5000
const SHOWN = 4
const FORGET_MS = 12 * 60 * 60 * 1000
const LOG_TAIL = 64 * 1024

const rows = atom({ plugin: 'render-tracker', key: 'rows' } as const, [], { shape: 'rows-1' })

const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)
const whole = (value: unknown) => {
  const number = typeof value === 'string' ? Number(value) : value
  return typeof number === 'number' && Number.isInteger(number) && number >= 0 ? number : undefined
}

/** A job as written by the tool, the command, a script or a hand: only what is usable of it. */
const jobOf = (raw: unknown, id: string): Job | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const from = raw as Record<string, unknown>
  const job: Job = { label: text(from.label) ?? id }
  const [folder, pattern, log] = [text(from.folder), text(from.pattern), text(from.log)]
  const [total, firstFrame] = [whole(from.total), whole(from.firstFrame)]
  if (folder !== undefined) job.folder = folder
  if (pattern !== undefined) job.pattern = pattern
  if (log !== undefined) job.log = log
  if (total !== undefined && total > 0) job.total = total
  if (firstFrame !== undefined) job.firstFrame = firstFrame
  return folder === undefined && log === undefined ? null : job
}

const slug = (label: string) =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'render'

/** `"/a folder/x" 440 My render` as words, quotes and `\ ` keeping spaces. */
const wordsOf = (args: string) =>
  [...args.matchAll(/"([^"]*)"|'([^']*)'|((?:\\.|[^\s"'])+)/g)].map(
    match => match[1] ?? match[2] ?? (match[3] ?? '').replace(/\\(.)/g, '$1'),
  )

// Counts read from each log, by job: a log says how far, not when each frame landed.
const seen = new Map<string, Point[]>()
let looking: Promise<void> | undefined

const home = async ($: EngineInterface) => (await $.env.get('HOME')) ?? ''
const shelf = async ($: EngineInterface) => `${await home($)}/.claude/renders`
const full = async ($: EngineInterface, path: string) => path.replace(/^~(?=\/|$)/, await home($))

const measure = async ($: EngineInterface, id: string, job: Job, now: number) => {
  if (job.log === undefined) {
    const points = pointsOf(framesOf(await $.fs.list(await full($, job.folder ?? '')), job.pattern))
    return { row: rowOf(id, job, points, now), lastAt: points.at(-1)?.at ?? now }
  }
  const path = await full($, job.log)
  const { size, mtimeMs } = await $.fs.stat(path)
  const found = readLog(await $.fs.read(path, { offset: Math.max(0, size - LOG_TAIL), length: LOG_TAIL }), job.firstFrame)
  const points = seen.get(id) ?? []
  // A lower count is a render started over: its old pace says nothing.
  const kept = found !== null && found.done < (points.at(-1)?.count ?? 0) ? [] : points
  if (found !== null && found.done > (kept.at(-1)?.count ?? 0)) kept.push({ at: mtimeMs, count: found.done })
  seen.set(id, kept.slice(-200))
  return { row: rowOf(id, job, kept, now, job.total ?? found?.total), lastAt: mtimeMs }
}

const look = async ($: EngineInterface) => {
  const folder = await shelf($)
  const now = await $.clock.now()
  const files = await $.fs.list(folder).catch(() => [])
  const next: Row[] = []
  for (const file of files.filter(one => one.name.endsWith('.json')).sort((a, b) => a.name.localeCompare(b.name))) {
    const id = file.name.slice(0, -5)
    const parsed = await $.fs.read(`${folder}/${file.name}`).then(JSON.parse).catch(() => null)
    const job = jobOf(parsed, id)
    // Half written, or not ours: leave it out this time round.
    if (job === null) continue
    try {
      const { row, lastAt } = await measure($, id, job, now)
      if (row.state === 'done' && now - lastAt > FORGET_MS) await $.fs.remove(`${folder}/${file.name}`)
      else next.push(row)
    } catch {
      const where = job.log ?? job.folder
      next.push({ id, label: job.label, state: 'unreadable', done: 0, total: job.total ?? null, detail: `can't read ${where}` })
    }
  }
  const before = await read($, rows)
  if (JSON.stringify(before) === JSON.stringify(next)) return
  await update($, rows, () => next)
  for (const row of next) {
    const was = before.find(one => one.id === row.id)?.state
    if (row.state === 'done' && (was === 'running' || was === 'stalled')) $.ui.toast(`${row.label}: ${row.detail}`)
    if (row.state === 'stalled' && was === 'running') $.ui.toast(`${row.label} may have stalled: ${row.detail}`)
  }
}

/** One look at a time; the caller's own starts after it asked, so it sees what it just wrote. */
const tick = async ($: EngineInterface) => {
  while (looking !== undefined) await looking.catch(() => undefined)
  looking = look($)
  try {
    await looking
  } finally {
    looking = undefined
  }
}

const follow = async ($: EngineInterface, raw: Record<string, unknown>) => {
  const job = jobOf(raw, slug(text(raw.label) ?? text(raw.folder)?.split('/').at(-1) ?? 'render'))
  if (job === null) return 'Not tracked: give the folder the frames land in, or a log file.'
  const id = slug(job.label)
  seen.delete(id)
  await $.fs.write(`${await shelf($)}/${id}.json`, `${JSON.stringify(job, null, 2)}\n`)
  await tick($)
  const row = (await read($, rows)).find(one => one.id === id)
  return `Tracking "${job.label}": ${row?.detail ?? 'waiting for the first look'}.`
}

const forget = async ($: EngineInterface, id: string) => {
  await $.fs.remove(`${await shelf($)}/${id}.json`).catch(() => undefined)
  seen.delete(id)
  await update($, rows, list => list.filter(row => row.id !== id))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'track_render',
      title: 'Track a render',
      description:
        "Show a live progress bar above the person's message box for a long render or frame export. Call it whenever you start one (Blender, ffmpeg, Remotion, any script that writes numbered frames). It only watches files: it neither starts nor stops the render. Prefer `folder` and `total`; use `log` for renders that write one video file and print progress (ffmpeg, Blender, or lines like 17/240).",
      searchHint: 'progress bar for a long render, frames done, time left',
      inputSchema: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Short name the person will recognise, such as "Opening shot"' },
          folder: { type: 'string', description: 'Absolute path of the folder the frames are written to' },
          pattern: { type: 'string', description: 'Frame names, * for anything, such as "t*.png". Needed only when the folder holds several sequences' },
          total: { type: 'integer', description: 'How many frames there will be, those already there included' },
          log: { type: 'string', description: 'Absolute path of a progress log, in place of folder' },
          firstFrame: { type: 'integer', description: 'First frame number, for a Blender log only. Default 1' },
        },
        required: ['label'],
        additionalProperties: false,
      },
    })
    await $.command.register({
      name: 'track-render',
      description: 'Follow a render in the bar above the message box',
      argumentHint: '<folder> <total frames> [name]',
      immediate: true,
    })
    void tick($).catch(() => undefined)
    $.clock.every(EVERY_MS, () => (looking === undefined ? tick($) : undefined))

    return next(e)
  })

  on('tool.run', { tool: 'mcp__render-tracker__track_render' }, async ($, e) => ({
    result: await follow($, e as unknown as Record<string, unknown>),
  }))

  on('command.run', { command: 'track-render' }, async ($, e) => {
    const [folder, total, ...name] = wordsOf(e.args)
    if (folder === undefined) {
      await tick($)
      const list = await read($, rows)
      return {
        text: list.length === 0
          ? 'No renders tracked. Add one with: /track-render <folder> <total frames> [name]'
          : list.map(row => `${row.label}: ${row.detail}`).join('\n'),
      }
    }
    const label = name.join(' ') || folder.replace(/\/+$/, '').split('/').at(-1)
    return { text: await follow($, { folder, total, label }) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const list = await read($, rows)
    if (e.props.hasSurvey || list.length === 0) return next(e)

    const { Box, Button, Progress, Text } = $.ui.resolve(e)
    const color = { starting: undefined, running: undefined, stalled: 'warning', done: 'success', unreadable: 'warning' } as const

    return (
      <Box flexDirection="column" gap="sm">
        {list.slice(0, SHOWN).map(row => (
          <Box alignItems="center" gap="md">
            <Box flexGrow={1} flexDirection="column">
              <Progress
                label={row.label}
                {...(row.total === null ? {} : { value: row.done, max: row.total })}
                valueText={row.detail}
                {...(color[row.state] === undefined ? {} : { color: color[row.state] })}
              />
            </Box>
            <Button key={`hide-${row.id}`} label="Hide" dimColor onPress={() => forget($, row.id)} />
          </Box>
        ))}
        {list.length > SHOWN && <Text dimColor>{list.length - SHOWN} more renders tracked</Text>}
      </Box>
    )
  })
}
