// Works out how far a render is from the frames it has written. No `$` here, so it can be tested alone.
import type { Job, Row, RowState } from '../types'

export type Frame = { name: string; size: number; mtimeMs: number }
/** `at`: when `count` frames were done. */
export type Point = { at: number; count: number }

const IMAGE = /^(.*?)(\d+)\.(png|jpe?g|exr|tiff?|webp|tga|bmp|dpx)$/i
const WINDOW = 40

const glob = (pattern: string) =>
  new RegExp(`^${pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)

/** The frames of one render, oldest first: by its pattern, or the numbered sequence written to last. */
export const framesOf = (files: readonly Frame[], pattern?: string): Frame[] => {
  const written = files.filter(file => file.size > 0)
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

/** Frames done according to a log's last lines: ffmpeg, then Blender, then any "17/240". */
export const readLog = (text: string, firstFrame = 1): { done: number; total?: number } | null => {
  const last = (pattern: RegExp) => [...text.matchAll(pattern)].at(-1)
  const ffmpeg = last(/frame=\s*(\d+)/g)
  if (ffmpeg !== undefined) return { done: Number(ffmpeg[1]) }
  const blender = last(/Fra:\s*(\d+)/g)
  // Blender names the frame it is on, so the ones before it are done.
  if (blender !== undefined) return { done: Math.max(0, Number(blender[1]) - firstFrame) }
  const plain = last(/(\d+)\s*(?:\/|of)\s*(\d+)/g)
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

export const rowOf = (id: string, job: Job, points: readonly Point[], now: number, total = job.total): Row => {
  const last = points.at(-1)
  const done = last?.count ?? 0
  const row = (state: RowState, detail: string): Row => ({ id, label: job.label, state, done, total: total ?? null, detail })
  if (last === undefined || done === 0) return row('starting', 'waiting for the first frame')
  const count = total === undefined ? `${done} frames` : `${done} of ${total}`
  if (total !== undefined && done >= total) return row('done', `all ${total} frames finished`)
  const speed = secondsPerFrame(points)
  const quiet = (now - last.at) / 1000
  if (quiet > Math.max(60, 5 * (speed ?? 24))) return row('stalled', `${count} · no new frame for ${duration(quiet)}`)
  if (speed === null) return row('running', count)
  const left = total === undefined ? '' : ` · ${timeLeft((total - done) * speed)}`
  return row('running', `${count} · ${pace(speed)}${left}`)
}
