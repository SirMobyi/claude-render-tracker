import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Job, Row, Scope, View } from '../types'
import { framesOf, isEmpty, isOurs, pointsOf, readLog, rowOf, summaryOf } from './progress'
import type { Point, Seen } from './progress'

const EVERY_MS = 5000
const SHOWN = 6
// Finished and quiet renders hardly change: once a minute is enough for them.
const SELDOM_MS = 60 * 1000
const FORGET_DONE_MS = 60 * 60 * 1000
const FORGET_QUIET_MS = 24 * 60 * 60 * 1000
// What needs a look comes first, what is finished last.
const ORDER = { stalled: 0, running: 1, starting: 2, done: 3, resting: 4 } as const
const LOG_TAIL = 64 * 1024

const rows = atom({ plugin: 'render-tracker', key: 'rows' } as const, [], { shape: 'rows-2' })
const view = atom({ plugin: 'render-tracker', key: 'view' } as const, 'first', { shape: 'view-1' })
const scope = atom({ plugin: 'render-tracker', key: 'scope' } as const, 'project', { shape: 'scope-1' })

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
  const [project, folder, pattern, log] = [text(from.project), text(from.folder), text(from.pattern), text(from.log)]
  const [firstFrame, first, last, since] = [whole(from.firstFrame), whole(from.from), whole(from.to), whole(from.since)]
  const total = whole(from.total) ?? (first !== undefined && last !== undefined ? Math.max(0, last - first + 1) : undefined)
  if (project !== undefined) job.project = project
  if (folder !== undefined) job.folder = folder
  if (pattern !== undefined) job.pattern = pattern
  if (log !== undefined) job.log = log
  if (total !== undefined) job.total = total
  if (firstFrame !== undefined) job.firstFrame = firstFrame
  if (first !== undefined) job.from = first
  if (last !== undefined) job.to = last
  if (since !== undefined) job.since = since
  return folder === undefined && log === undefined ? null : job
}

const slug = (label: string) =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'render'

/** `"/a folder/x" 440 My render` as words, quotes and `\ ` keeping spaces. */
const wordsOf = (args: string) =>
  [...args.matchAll(/"([^"]*)"|'([^']*)'|((?:\\.|[^\s"'])+)/g)].map(
    match => match[1] ?? match[2] ?? (match[3] ?? '').replace(/\\(.)/g, '$1'),
  )

const nameOf = (path: string) => path.replace(/\/+$/, '').split('/').at(-1) ?? path

// Counts read from each log, by job: a log says how far, not when each frame landed.
const counted = new Map<string, Point[]>()
type Look = { row: Omit<Row, 'elsewhere'>; project?: string; at: number; writtenAt: number; forgetAt: number }
const looks = new Map<string, Look>()
let busy: Promise<unknown> | undefined

/** One at a time, so that a look under way never puts back what was just hidden. */
const alone = async <T,>(work: () => Promise<T>): Promise<T> => {
  while (busy !== undefined) await busy
  const mine = work()
  busy = mine.catch(() => undefined)
  try {
    return await mine
  } finally {
    busy = undefined
  }
}

const home = async ($: EngineInterface) => (await $.env.get('HOME')) ?? ''
const shelf = async ($: EngineInterface) => `${await home($)}/.claude/renders`
const full = async ($: EngineInterface, path: string) => path.replace(/^~(?=\/|$)/, await home($))
const jobIn = async ($: EngineInterface, path: string, id: string) =>
  jobOf(await $.fs.read(path).then(JSON.parse).catch(() => null), id)

/** What a render's folder or log shows now. */
const measure = async ($: EngineInterface, id: string, job: Job): Promise<{ points: Point[]; seen: Seen }> => {
  if (job.log === undefined) {
    return { points: pointsOf(framesOf(await $.fs.list(await full($, job.folder ?? '')), job.pattern, job)), seen: {} }
  }
  const path = await full($, job.log)
  const { size, mtimeMs } = await $.fs.stat(path)
  const found = readLog(await $.fs.read(path, { offset: Math.max(0, size - LOG_TAIL), length: LOG_TAIL }), job.firstFrame)
  const points = counted.get(id) ?? []
  // A lower count is a render started over: its old pace says nothing.
  const kept = found !== null && found.done < (points.at(-1)?.count ?? 0) ? [] : points
  if (found !== null && found.done > (kept.at(-1)?.count ?? 0)) kept.push({ at: mtimeMs, count: found.done })
  counted.set(id, kept.slice(-200))
  return { points: kept, seen: { total: found?.total, ended: found?.ended, aliveAt: mtimeMs } }
}

const troubleWith = (job: Job, error: unknown) =>
  /ENOENT/.test(error instanceof Error ? error.message : String(error))
    ? `waiting for the ${job.log === undefined ? 'folder' : 'log'} to appear`
    : `can't read ${job.log ?? job.folder}`

const lookAt = async ($: EngineInterface, id: string, job: Job, writtenAt: number, now: number, was?: Look): Promise<Look> => {
  const { points, seen } = await measure($, id, job).catch(error => ({ points: [], seen: { trouble: troubleWith(job, error) } as Seen }))
  // Finished stays finished when its files are tidied away afterwards.
  if (seen.trouble !== undefined && was?.row.state === 'done' && was.writtenAt === writtenAt) return { ...was, at: now }
  const row = rowOf(id, job, points, now, { ...seen, startedAt: writtenAt })
  const lastSign = Math.max(writtenAt, points.at(-1)?.at ?? 0, seen.aliveAt ?? 0)
  const forgetAt = row.state === 'done' ? lastSign + FORGET_DONE_MS : row.state === 'resting' ? lastSign + FORGET_QUIET_MS : Infinity
  return { row, project: job.project, at: now, writtenAt, forgetAt }
}

const look = async ($: EngineInterface) => {
  const folder = await shelf($)
  const root = await $.session.root()
  const now = await $.clock.now()
  const files = (await $.fs.list(folder).catch(() => [])).filter(file => file.name.endsWith('.json'))
  const next: Row[] = []
  for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
    const id = file.name.slice(0, -5)
    const path = `${folder}/${file.name}`
    let one = looks.get(id)
    const isSettled = one !== undefined && (one.row.state === 'done' || one.row.state === 'resting')
    if (one === undefined || one.writtenAt !== file.mtimeMs || !isSettled || now - one.at >= SELDOM_MS) {
      const job = await jobIn($, path, id)
      // Half written, or not ours: leave it out this time round.
      if (job === null) continue
      if (isEmpty(job)) {
        await $.fs.remove(path).catch(() => undefined)
        continue
      }
      one = await lookAt($, id, job, file.mtimeMs, now, one)
      looks.set(id, one)
    }
    if (now > one.forgetAt) {
      await $.fs.remove(path).catch(() => undefined)
      continue
    }
    next.push({ ...one.row, elsewhere: isOurs(one.project, root) ? null : nameOf(one.project ?? '') })
  }
  for (const id of looks.keys()) {
    if (next.some(row => row.id === id)) continue
    looks.delete(id)
    counted.delete(id)
  }
  next.sort((a, b) => ORDER[a.state] - ORDER[b.state])
  const before = await read($, rows)
  if (JSON.stringify(before) === JSON.stringify(next)) return
  await update($, rows, () => next)
  const whose = await read($, scope)
  for (const row of next.filter(one => whose === 'every' || one.elsewhere === null)) {
    const was = before.find(one => one.id === row.id)?.state
    if (row.state === 'done' && (was === 'running' || was === 'stalled' || was === 'resting')) $.ui.toast(`${row.label}: ${row.detail}`)
    if (row.state === 'stalled' && was === 'running') $.ui.toast(`${row.label} may have stalled: ${row.detail}`)
  }
}

const tick = ($: EngineInterface) => alone(() => look($))

/** The file to keep a render in: its own from last time, or the first name no other render has. */
const idFor = async ($: EngineInterface, folder: string, job: Job) => {
  const names = new Set((await $.fs.list(folder).catch(() => [])).map(file => file.name))
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? slug(job.label) : `${slug(job.label)}-${n}`
    if (!names.has(`${id}.json`)) return id
    const there = await jobIn($, `${folder}/${id}.json`, id)
    if (there === null || (there.label === job.label && (there.project ?? job.project) === job.project)) return id
  }
}

const follow = async ($: EngineInterface, raw: Record<string, unknown>) => {
  const now = await $.clock.now()
  const given = { project: await $.session.root(), ...raw, ...(raw.fresh === true ? { since: now } : {}) }
  const job = jobOf(given, nameOf(text(raw.folder) ?? 'render'))
  if (job === null) return 'Not tracked: give the folder the frames land in, or a log file.'
  if (isEmpty(job)) return `Not tracked: "${job.label}" has no frames to render.`
  const id = await alone(async () => {
    const folder = await shelf($)
    const mine = await idFor($, folder, job)
    looks.delete(mine)
    counted.delete(mine)
    await $.fs.write(`${folder}/${mine}.json`, `${JSON.stringify(job, null, 2)}\n`)
    return mine
  })
  await tick($)
  const row = (await read($, rows)).find(one => one.id === id)
  return `Tracking "${job.label}": ${row?.detail ?? 'waiting for the first look'}.`
}

const forget = async ($: EngineInterface, ids: readonly string[]) => {
  const drop = () => update($, rows, list => list.filter(row => !ids.includes(row.id)))
  await drop()
  await alone(async () => {
    for (const id of ids) {
      await $.fs.remove(`${await shelf($)}/${id}.json`).catch(() => undefined)
      looks.delete(id)
      counted.delete(id)
    }
    await drop()
  })
}

const titleOf = (row: Row) => (row.elsewhere === null ? row.label : `${row.elsewhere} · ${row.label}`)

/** Drawn at once, and kept for the next session. */
const show = async ($: EngineInterface, how: View) => {
  await update($, view, () => how)
  await $.store.set('view', how).catch(() => undefined)
}

const showFrom = async ($: EngineInterface, whose: Scope) => {
  await update($, scope, () => whose)
  await $.store.set('scope', whose).catch(() => undefined)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const kept = await $.store.get('view').catch(() => undefined)
    if (kept === 'first' || kept === 'all' || kept === 'none') await update($, view, () => kept)
    const whose = await $.store.get('scope').catch(() => undefined)
    if (whose === 'project' || whose === 'every') await update($, scope, () => whose)
    await $.tool.register({
      name: 'track_render',
      title: 'Track a render',
      description:
        "Show a live progress bar above the person's message box for a long render or frame export. Call it whenever you start one (Blender, ffmpeg, Remotion, any script that writes numbered frames), once for each render running at the same time. Do not check on it afterwards: the bar updates by itself. It only watches files: it neither starts nor stops the render. The bar shows in sessions of this project; a render that goes quiet for long leaves it by itself, and tracking the same label again replaces the old entry. Prefer `folder` and `total`; use `log` for renders that write one video file and print progress (ffmpeg, Blender, or lines like 17/240).",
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
          from: { type: 'integer', description: 'First frame number of this render, when several renders share one sequence' },
          to: { type: 'integer', description: 'Last frame number of this render, with `from`; `total` can then be left out' },
          fresh: { type: 'boolean', description: 'True when the render writes over frames that are already there: only new ones count' },
        },
        required: ['label'],
        additionalProperties: false,
      },
    })
    await $.command.register({
      name: 'track-render',
      description: 'Follow a render in the bar above the message box',
      argumentHint: '<folder> <total frames> [name] | all | here',
      immediate: true,
    })
    void tick($).catch(() => undefined)
    $.clock.every(EVERY_MS, () => (busy === undefined ? tick($) : undefined))

    return next(e)
  })

  on('tool.run', { tool: 'mcp__render-tracker__track_render' }, async ($, e) => ({
    result: await follow($, e as unknown as Record<string, unknown>),
  }))

  on('command.run', { command: 'track-render' }, async ($, e) => {
    const [folder, total, ...name] = wordsOf(e.args)
    if (total === undefined && (folder === 'all' || folder === 'here')) {
      await showFrom($, folder === 'all' ? 'every' : 'project')
      return { text: folder === 'all' ? "The bar shows every project's renders." : "The bar shows this project's renders only." }
    }
    if (folder === undefined) {
      await tick($)
      const list = await read($, rows)
      return {
        text: list.length === 0
          ? 'No renders tracked. Add one with: /track-render <folder> <total frames> [name]'
          : list.map(row => `${titleOf(row)}: ${row.detail}`).join('\n'),
      }
    }
    const label = name.join(' ') || nameOf(folder)
    return { text: await follow($, { folder, total, label }) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const awake = (await read($, rows)).filter(row => row.state !== 'resting')
    const whose = await read($, scope)
    const list = whose === 'every' ? awake : awake.filter(row => row.elsewhere === null)
    if (e.props.hasSurvey || list.length === 0) return next(e)

    const { Box, Button, Progress, Text } = $.ui.resolve(e)
    const color = { starting: undefined, running: undefined, resting: undefined, stalled: 'warning', done: 'success' } as const
    const how = await read($, view)
    const shown = how === 'none' ? [] : how === 'all' ? list : list.slice(0, SHOWN)
    const needsLook = list.some(row => row.state === 'stalled')
    const over = list.filter(row => row.state === 'stalled' || row.state === 'done').map(row => row.id)
    const others = awake.filter(row => row.elsewhere !== null).length

    return (
      <Box flexDirection="column" gap="sm">
        <Box alignItems="center" gap="md">
          <Box flexGrow={1}>
            {needsLook ? <Text color="warning">{summaryOf(list)}</Text> : <Text dimColor>{summaryOf(list)}</Text>}
          </Box>
          {over.length > 1 && <Button key="clear" label="Clear stopped" dimColor onPress={() => forget($, over)} />}
          {whose === 'project' && others > 0 && <Button key="every-project" label={`All projects (+${others})`} dimColor onPress={() => showFrom($, 'every')} />}
          {whose === 'every' && others > 0 && <Button key="this-project" label="This project" dimColor onPress={() => showFrom($, 'project')} />}
          {shown.length < list.length && <Button key="show-all" label="Show all" dimColor onPress={() => show($, 'all')} />}
          {how !== 'none' && <Button key="collapse-all" label="Collapse all" dimColor onPress={() => show($, 'none')} />}
        </Box>
        {shown.map(row => (
          <Box key={row.id} alignItems="center" gap="md">
            <Box flexGrow={1} flexDirection="column">
              <Progress
                label={titleOf(row)}
                {...(row.total === null ? {} : { value: row.done, max: row.total })}
                valueText={row.detail}
                {...(color[row.state] === undefined ? {} : { color: color[row.state] })}
              />
            </Box>
            <Button key={`hide-${row.id}`} label="Hide" dimColor onPress={() => forget($, [row.id])} />
          </Box>
        ))}
      </Box>
    )
  })
}
