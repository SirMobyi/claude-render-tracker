import { expect, test } from 'claude-code/testing'

import { duration, framesOf, isEmpty, isOurs, pointsOf, readLog, rowOf, secondsPerFrame, summaryOf } from '../hooks/progress'

const at = (name: string, seconds: number, size = 100) => ({ name, size, mtimeMs: seconds * 1000 })
const job = { label: 'Opening shot', total: 440 }

test('one long pause does not swamp the estimate', () => {
  let time = 0
  const points = Array.from({ length: 31 }, (_, i) => ({ at: (time += i === 15 ? 480 : 9.5) * 1000, count: i + 1 }))
  const speed = secondsPerFrame(points) as number
  expect(speed > 9.4 && speed < 10.6).toBe(true)
})

test('two renders finishing frames in pairs average right', () => {
  const points = Array.from({ length: 40 }, (_, i) => ({ at: Math.floor(i / 2) * 27_000 + (i % 2) * 300, count: i + 1 }))
  const speed = secondsPerFrame(points) as number
  expect(speed > 12.5 && speed < 14).toBe(true)
})

test('the newest numbered sequence is found, empty files and strays left out', () => {
  const files = [at('w0001.png', 1), at('w0002.png', 2), at('t0002.png', 12), at('t0001.png', 11), at('t0003.png', 13, 0), at('log.txt', 99)]
  expect(framesOf(files).map(one => one.name)).toEqual(['t0001.png', 't0002.png'])
  expect(framesOf(files, 'w*.png').map(one => one.name)).toEqual(['w0001.png', 'w0002.png'])
  expect(framesOf([at('a.b', 1), at('axb', 1)], 'a.b').length).toBe(1)
})

test('a part of a sequence, and frames written over old ones, are counted apart', () => {
  const files = Array.from({ length: 20 }, (_, i) => at(`o${String(i).padStart(4, '0')}.jpg`, i < 10 ? 500 + i : i))
  expect(framesOf(files, 'o*.jpg', { from: 10, to: 14 }).length).toBe(5)
  expect(framesOf(files, 'o*.jpg', { since: 500_000 }).length).toBe(10)
  expect(framesOf(files, undefined, { from: 5, since: 500_000 }).map(one => one.name)[0]).toBe('o0005.jpg')
  expect(framesOf([at('notes.txt', 1)], 'n*', { from: 1 }).length).toBe(0)
})

test('running, stalled and finished read as a person would say them', () => {
  const points = pointsOf(Array.from({ length: 155 }, (_, i) => at(`t${i}.png`, i * 10)))
  const last = 154 * 10_000
  expect(rowOf('x', job, points, last + 5000).detail).toBe('155 of 440 · 10 s a frame · about 48 min left')
  const stuck = rowOf('x', job, points, last + 480_000)
  expect([stuck.state, stuck.detail]).toEqual(['stalled', '155 of 440 · no new frame for 8 min'])
  expect(rowOf('x', { label: 'x', total: 155 }, points, last).state).toBe('done')
  expect(rowOf('x', job, [], 0).state).toBe('starting')
})

test('ffmpeg, Blender and plain logs are read', () => {
  expect(readLog('frame=  12 fps=3\rframe=  99 fps=3')).toEqual({ done: 99 })
  expect(readLog('Fra:7 Mem:1 | Sample 3/18\nFra:8 Mem:1 | Sample 1/18')).toEqual({ done: 7 })
  expect(readLog('Fra:0 Mem:1', 0)).toEqual({ done: 0 })
  expect(readLog('did 17/240')).toEqual({ done: 17, total: 240 })
  expect(readLog('nothing yet')).toBe(null)
})

test('durations', () => {
  expect([20, 90, 3600, 6000].map(duration)).toEqual(['under a minute', '2 min', '1 h', '1 h 40 min'])
})

test('marker files that are not images are counted by their number too', () => {
  const files = Array.from({ length: 12 }, (_, i) => at(`f${String(i).padStart(4, '0')}.tick`, i, 1))
  expect(framesOf(files, 'f*.tick', { from: 0, to: 9 }).length).toBe(10)
  expect(framesOf([at('cut_3.mp4', 1), at('cut_12.mp4', 2), at('notes.txt', 3)], '*', { from: 1, to: 5 }).map(one => one.name)).toEqual(['cut_3.mp4'])
})

test('the collapsed line counts each state and names the longest render', () => {
  const row = (state: 'running' | 'done' | 'stalled', label: string, done: number, total: number | null) => ({ label, state, done, total })
  expect(summaryOf([row('running', 'Shot', 5, 50), row('running', 'Film', 678, 1000), row('done', 'Walk', 9, 9)])).toBe('3 renders · 2 running · 1 finished · Film 67%')
  expect(summaryOf([row('stalled', 'Lost', 1, 5)])).toBe('1 render · 1 stalled · Lost 20%')
})

const MIN = 60_000
const stateAfter = (quiet: number, points: { at: number; count: number }[], seen = {}) => rowOf('x', job, points, (points.at(-1)?.at ?? 0) + quiet, { startedAt: 0, ...seen }).state

test('a stall is warned about, then leaves; a slow render gets longer', () => {
  const quick = pointsOf(Array.from({ length: 30 }, (_, i) => at(`t${i}.png`, 100 + i * 10)))
  expect([0.5, 2, 29, 31].map(min => stateAfter(min * MIN, quick))).toEqual(['running', 'stalled', 'stalled', 'resting'])
  const slow = pointsOf(Array.from({ length: 30 }, (_, i) => at(`t${i}.png`, 100 + i * 600)))
  expect([40, 60, 210].map(min => stateAfter(min * MIN, slow))).toEqual(['running', 'stalled', 'resting'])
})

test('one frame that took long is no stall until several times as long has gone by', () => {
  const first = [{ at: 40 * MIN, count: 1 }]
  expect([100, 210, 900].map(min => stateAfter(min * MIN, first))).toEqual(['running', 'stalled', 'resting'])
})

test('a render that never writes, or whose folder is gone, leaves by itself', () => {
  expect([60, 119, 121].map(min => rowOf('x', job, [], min * MIN, { startedAt: 0 }).state)).toEqual(['starting', 'starting', 'resting'])
  expect([1, 9, 11].map(min => rowOf('x', job, [], min * MIN, { startedAt: 0, trouble: 'waiting' }).state)).toEqual(['starting', 'starting', 'resting'])
})

test('a log still being written means a long frame, not a stall', () => {
  const points = pointsOf(Array.from({ length: 5 }, (_, i) => at(`t${i}.png`, 100 + i * 10)))
  const now = 140_000 + 20 * MIN
  expect(rowOf('x', job, points, now, { startedAt: 0 }).state).toBe('stalled')
  expect(rowOf('x', job, points, now, { startedAt: 0, aliveAt: now - 5000 }).state).toBe('running')
})

test('logs that say the program closed end the render', () => {
  expect(readLog('frame=  99 fps=3 size= 10KiB\rframe=  120 fps=3 Lsize= 12KiB time=1')).toEqual({ done: 120, ended: true })
  expect(readLog("Fra:8 Mem:1 | Sample 18/18\nSaved: '/a/0008.png'\n\nBlender quit")).toEqual({ done: 8, ended: true })
  const read = (count: number, total?: number) => rowOf('x', { label: 'x', total }, [{ at: 0, count }], 5000, { startedAt: 0, ended: true })
  expect([read(120, 121).state, read(120, 121).detail]).toEqual(['done', 'finished, 120 of 121 frames'])
  expect([read(120).state, read(120).detail]).toEqual(['done', 'finished, 120 frames'])
  expect([read(60, 120).state, read(60, 120).detail]).toEqual(['stalled', 'ended early at 60 of 120'])
})

test('parts with nothing in them, and whose render it is', () => {
  expect([{ total: 0 }, { from: 9, to: 8 }, { from: 9, to: 9 }, {}].map(part => isEmpty({ label: 'x', ...part }))).toEqual([true, true, false, false])
  const ours = [undefined, '/p/song', '/p/song/', '/p/song/part', '/p/song two', '/p']
  expect(ours.map(project => isOurs(project, '/p/song'))).toEqual([true, true, true, true, false, false])
})
