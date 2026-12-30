// Works out how far a render is from the frames it has written. No `$` here, so it can be tested alone.
import type { Job, Row, RowState } from '../types'

export type Frame = { name: string; size: number; mtimeMs: number }
/** `at`: when `count` frames were done. */
export type Point = { at: number; count: number }

const IMAGE = /^(.*?)(\d+)\.(png|jpe?g|exr|tiff?|webp|tga|bmp|dpx)$/i
// The last number in any file name, so markers and other files can be counted by frame too.
const NUMBER = /(\d+)(?:\.[a-z]\w*)?$/i
const WINDOW = 40

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** With under three frames the pace is a guess, so a slow first frame is not called a stall. */
const STALL_EARLY_MS = 10 * MINUTE
/** A stalled render leaves the bar after this long, or after twenty of its usual frames if that is longer. */
const REST_MS = 30 * MINUTE
/** Nothing written yet: a heavy scene may take this long to its first frame. */
const FIRST_FRAME_MS = 2 * HOUR
/** The folder or log itself can't be read: a render about to start makes it within minutes. */
const MISSING_MS = 10 * MINUTE

const glob = (pattern: string) =>
  new RegExp(`^${pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)

type Part = Pick<Job, 'from' | 'to' | 'since'>

/** The frames of one render, oldest first: by its pattern, or the numbered sequence written to last. */
export const framesOf = (files: readonly Frame[], pattern?: string, { from, to, since }: Part = {}): Frame[] => {
  const ours = (file: Frame) => {
    if (file.size === 0 || (since !== undefined && file.mtimeMs < since)) return false
    if (from === undefined && to === undefined) return true
    const number = Number(NUMBER.exec(file.name)?.[1] ?? NaN)
    return number >= (from ?? 0) && number <= (to ?? Infinity)
  }
  const written = files.filter(ours)
  const byTime = (list: Frame[]) => [...list].sort((a, b) => a.mtimeMs - b.mtimeMs)
  if (pattern !== undefined) {
    const wanted = glob(pattern)
    return byTime(written.filter(file => wanted.test(file.name)))
  }
  const series = (file: Frame) => {
    const match = IMAGE.exec(file.name)
    return match === null ? null : `${match[1]}|${match[3]?.toLowerCase()}`
  }
  const newest = byTime(written.filter(file => series(file) !== null)).at(-1)
  return newest === undefined ? [] : byTime(written.filter(file => series(file) === series(newest)))
}

export const pointsOf = (frames: readonly Frame[]): Point[] =>
  frames.map((frame, i) => ({ at: frame.mtimeMs, count: i + 1 }))

export type LogRead = { done: number; total?: number; ended?: true }

/** Frames done according to a log's last lines: ffmpeg, then Blender, then any "17/240". */
export const readLog = (text: string, firstFrame = 1): LogRead | null => {
  const last = (pattern: RegExp) => [...text.matchAll(pattern)].at(-1)
  const ffmpeg = last(/frame=\s*(\d+)/g)
  // ffmpeg gives the size as `Lsize` once, on the line it closes the file with.
  if (ffmpeg !== undefined) return { done: Number(ffmpeg[1]), ...(/\bLsize=/.test(text.slice(ffmpeg.index)) ? { ended: true as const } : {}) }
  const blender = last(/Fra:\s*(\d+)/g)
  if (blender !== undefined) {
    // Blender names the frame it is on: the ones before it are done, and it is too once it is saved.
    const after = text.slice(blender.index)
    const saved = /\bSaved:|\bAppend frame\b/.test(after) ? 1 : 0
    return { done: Math.max(0, Number(blender[1]) - firstFrame + saved), ...(/\bBlender quit\b/.test(after) ? { ended: true as const } : {}) }
  }
  const plain = [...text.matchAll(/(\d+)\s*(?:\/|of)\s*(\d+)/g)].filter(one => Number(one[1]) <= Number(one[2])).at(-1)
  return plain === undefined ? null : { done: Number(plain[1]), total: Number(plain[2]) }
}

/**
 * Seconds a frame over the last frames. The usual pace is the median over runs of four, so parallel
 * renders that finish frames in pairs read right; then no single gap counts for more than four usual
 * frames, so one long pause does not swamp the average.
 */
export const secondsPerFrame = (points: readonly Point[]): number | null => {
  const recent = points.slice(-WINDOW)
  if (recent.length < 3) return null
  const span = Math.min(4, recent.length - 1)
  const over = (from: Point, to: Point) => ({ ms: to.at - from.at, frames: to.count - from.count })
  const paces = recent
    .slice(span)
    .map((point, i) => over(recent[i] as Point, point))
    .map(run => run.ms / run.frames)
    .sort((x, y) => x - y)
  const usual = paces[Math.floor(paces.length / 2)] as number
  const gaps = recent.slice(1).map((point, i) => over(recent[i] as Point, point))
  const ms = gaps.reduce((sum, gap) => sum + Math.min(gap.ms, 4 * usual * gap.frames), 0)
  const seconds = ms / gaps.reduce((sum, gap) => sum + gap.frames, 0) / 1000
  return seconds > 0 ? seconds : null
}

export const duration = (seconds: number): string => {
  const minutes = Math.round(seconds / 60)
  if (minutes < 1) return 'under a minute'
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`
}

const timeLeft = (seconds: number) => (seconds < 30 ? 'under a minute left' : `about ${duration(seconds)} left`)

const pace = (seconds: number) =>
  seconds < 1 ? `${(1 / seconds).toFixed(0)} frames a second` : `${seconds.toFixed(seconds < 10 ? 1 : 0)} s a frame`

export type Seen = {
  /** The total a log names, where the job has none. */
  total?: number
  /** When tracking began. */
  startedAt?: number
  /** When the log was last written: a long frame still shows signs of life there. */
  aliveAt?: number
  /** The log says the program has closed. */
  ended?: boolean
  /** Why the folder or log can't be read. */
  trouble?: string
}

/** Whether the job leaves nothing to render: no frames, or a last frame before its first. */
export const isEmpty = ({ from, to, total }: Job): boolean => total === 0 || (from !== undefined && to !== undefined && to < from)

export const rowOf = (id: string, job: Job, points: readonly Point[], now: number, seen: Seen = {}): Omit<Row, 'elsewhere'> => {
  const total = job.total ?? seen.total
  const last = points.at(-1)
  const done = last?.count ?? 0
  const row = (state: RowState, detail: string) => ({ id, label: job.label, state, done, total: total ?? null, detail })
  const startedAt = seen.startedAt ?? now
  if (seen.trouble !== undefined) return row(now - startedAt > MISSING_MS ? 'resting' : 'starting', seen.trouble)
  if (last === undefined || done === 0) {
    const quiet = now - Math.max(startedAt, seen.aliveAt ?? 0)
    return row(quiet > FIRST_FRAME_MS ? 'resting' : 'starting', 'waiting for the first frame')
  }
  const count = total === undefined ? `${done} frames` : `${done} of ${total}`
  if (total !== undefined && done >= total) return row('done', `all ${total} frames finished`)
  const quiet = now - Math.max(last.at, seen.aliveAt ?? 0)
  if (seen.ended === true) {
    // A total worked out from a length is often a frame or two off.
    if (total === undefined || total - done <= Math.max(2, total / 100)) return row('done', `finished, ${count}${total === undefined ? '' : ' frames'}`)
    return row(quiet > REST_MS ? 'resting' : 'stalled', `ended early at ${count}`)
  }
  const speed = secondsPerFrame(points)
  // Too few frames for a pace: go by the time since tracking began, or by the last gap.
  const before = points.at(-2)
  const gap = before === undefined ? 0 : (last.at - before.at) / (last.count - before.count)
  const usual = speed === null ? Math.max(gap, (last.at - startedAt) / done) : speed * SECOND
  const patience = Math.max(speed === null ? STALL_EARLY_MS : MINUTE, 5 * usual)
  if (quiet > Math.max(REST_MS, 20 * usual)) return row('resting', `${count} · no new frame for ${duration((now - last.at) / SECOND)}`)
  if (quiet > patience) return row('stalled', `${count} · no new frame for ${duration((now - last.at) / SECOND)}`)
  if (speed === null) return row('running', count)
  const left = total === undefined ? '' : ` · ${timeLeft((total - done) * speed)}`
  return row('running', `${count} · ${pace(speed)}${left}`)
}

/** Whether a render belongs in a session: its project is the session's folder or lies inside it. */
export const isOurs = (project: string | undefined, root: string): boolean => {
  if (project === undefined) return true
  const [theirs, ours] = [project, root].map(path => path.replace(/\/+$/, ''))
  return theirs === ours || (theirs as string).startsWith(`${ours}/`)
}

const WORDS = { stalled: 'stalled', running: 'running', starting: 'starting', done: 'finished', resting: 'quiet' } as const

/** Every render in one line, for the collapsed band: how many in each state, then how far the longest one is. */
export const summaryOf = (rows: readonly Pick<Row, 'label' | 'state' | 'done' | 'total'>[]): string => {
  const states = (Object.keys(WORDS) as RowState[])
    .map(state => ({ state, count: rows.filter(row => row.state === state).length }))
    .filter(one => one.count > 0)
    .map(one => `${one.count} ${WORDS[one.state]}`)
  const longest = rows
    .filter(row => (row.state === 'running' || row.state === 'stalled') && row.total !== null)
    .sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0]
  const far = longest === undefined ? [] : [`${longest.label} ${Math.floor((100 * longest.done) / (longest.total ?? 1))}%`]
  return [`${rows.length} ${rows.length === 1 ? 'render' : 'renders'}`, ...states, ...far].join(' · ')
}
