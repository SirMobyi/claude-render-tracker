import { expect, test } from 'claude-code/testing'

import { duration, framesOf, pointsOf, readLog, rowOf, secondsPerFrame } from '../hooks/progress'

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
