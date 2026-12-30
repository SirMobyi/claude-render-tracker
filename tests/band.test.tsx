import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { On } from 'claude-code'

const START = 1_000_000_000
const SHELF = '/home/me/.claude/renders'
const BAND = {
  plugin: 'render-tracker',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

/** A machine in memory: job files, one render's frames ten seconds apart, and a log. */
const machine = (on: On, jobs: Record<string, string>, kept: Record<string, unknown> = {}) => {
  const world = {
    clock: mock.clock(on, { now: START }),
    files: new Map(Object.entries(jobs)),
    /** When each job file was written. */
    written: new Map<string, number>(),
    /** How long before START the newest of the frames landed. */
    quietFor: 0,
    frames: 10,
    log: undefined as undefined | { text: string; at: number },
    looks: 0,
    root: '/p/song',
    toasts: [] as string[],
  }
  const entry = (name: string, mtimeMs: number) => ({ name, kind: 'file' as const, size: 9, mtimeMs, isLink: false })
  on('session.root', () => ({ value: world.root }))
  on('fs.stat', (_, e) => {
    if (e.path !== '/r/film.log' || world.log === undefined) return { deny: `fs.stat ${e.path} failed: ENOENT` }
    return { value: { kind: 'file' as const, size: world.log.text.length, mtimeMs: world.log.at, isLink: false, version: 1 } }
  })
  mock.env(on, { HOME: '/home/me' })
  mock.store(on, kept)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', () => ({ value: { tool: 'mcp__render-tracker__track_render' } }))
  on('command.register', () => ({ value: { command: 'track-render' } }))
  on('ui.toast', (_, e) => {
    world.toasts.push(String((e as { text?: string }).text))
    return { value: undefined }
  })
  on('fs.list', (_, e) => {
    if (e.path === '/r/my op') {
      world.looks += 1
      return { value: Array.from({ length: world.frames }, (_x, i) => entry(`t${String(i).padStart(4, '0')}.png`, START - world.quietFor - (9 - i) * 10_000)) }
    }
    if (e.path !== SHELF) return { deny: `fs.list ${e.path} failed: ENOENT` }
    return { value: [...world.files.keys()].map(path => entry(path.slice(SHELF.length + 1), world.written.get(path) ?? START)) }
  })
  on('fs.read', (_, e) => ({ value: e.path === '/r/film.log' ? (world.log?.text ?? '') : (world.files.get(e.path) ?? '') }))
  on('fs.write', (_, e) => {
    world.files.set(e.path, String((e as { data?: unknown }).data ?? (e as { text?: unknown }).text))
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    world.files.delete(e.path)
    return { value: undefined }
  })
  return world
}

test('a render is followed from its frames to the end, then hidden', async ($, on) => {
  const world = machine(on, {
    [`${SHELF}/opening.json`]: JSON.stringify({ label: 'Opening shot', folder: '/r/my op', total: 12 }),
    [`${SHELF}/half-written.json`]: '{ "label": ',
    [`${SHELF}/gone.json`]: JSON.stringify({ label: 'Old one', folder: '/r/gone', total: 5 }),
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await world.clock.settle()

  for (const surface of ['desktop', 'terminal', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ text: /Opening shot.*10 of 12 · 10 s a frame · under a minute left/ })).toBeDefined()
    expect(await ui.find({ text: /Old one.*waiting for the folder to appear/ })).toBeDefined()
    await ui.unmount()
  }

  world.frames = 12
  await world.clock.advance(5000)
  expect(world.toasts).toEqual(['Opening shot: all 12 frames finished'])

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'hide-opening' })
  expect(world.files.has(`${SHELF}/opening.json`)).toBe(false)
  expect(await ui.find({ text: /Opening shot/ })).toBe(undefined)
  await ui.unmount()
})

test('a render is added by command, a stall is told once, a survey takes the band', async ($, on) => {
  const world = machine(on, {})
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await world.clock.settle()

  const { text } = await $.command.run({ command: 'track-render', args: '"/r/my op" 440 Opening shot' } as never)
  expect(text).toBe('Tracking "Opening shot": 10 of 440 · 10 s a frame · about 1 h 12 min left.')
  expect(JSON.parse(world.files.get(`${SHELF}/opening-shot.json`) ?? '')).toEqual({ label: 'Opening shot', project: '/p/song', folder: '/r/my op', total: 440 })

  await world.clock.advance(120_000)
  expect(world.toasts).toEqual(['Opening shot may have stalled: 10 of 440 · no new frame for 1 min'])

  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'desktop' })
  expect(await ui.find({ text: /Opening shot/ })).toBe(undefined)
  await ui.unmount()
})

test('several renders show together: a stalled one first, a finished one last', async ($, on) => {
  const since = START - 45_000
  const world = machine(on, {
    [`${SHELF}/a-done.json`]: JSON.stringify({ label: 'Walk', folder: '/r/my op', total: 10 }),
    [`${SHELF}/b-part.json`]: JSON.stringify({ label: 'Second half', folder: '/r/my op', from: 5, to: 24 }),
    [`${SHELF}/c-again.json`]: JSON.stringify({ label: 'Again', folder: '/r/my op', total: 10, since }),
    [`${SHELF}/d-stuck.json`]: JSON.stringify({ label: 'Stuck', log: '/r/film.log' }),
    [`${SHELF}/e-soon.json`]: JSON.stringify({ label: 'Soon', folder: '/r/not made yet', total: 5 }),
  })
  world.log = { text: 'did 3/5', at: START - 15 * 60_000 }
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await world.clock.settle()

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ text: /Stuck.*3 of 5 · no new frame for 15 min.*Second half.*5 of 20.*Again.*5 of 10.*Soon.*waiting for the folder to appear.*Walk.*all 10 frames finished/s })).toBeDefined()
  await ui.unmount()
})

test('the tool counts a fresh render from now, not the frames already there', async ($, on) => {
  const world = machine(on, {})
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await world.clock.settle()
  const { result } = (await $.tool.run({ tool: 'mcp__render-tracker__track_render', label: 'Again', folder: '/r/my op', total: 10, fresh: true } as never)) as { result: string }
  expect(result).toBe('Tracking "Again": 1 of 10.')
  expect(JSON.parse(world.files.get(`${SHELF}/again.json`) ?? '').since).toBe(START)
})

const many = (count: number) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`${SHELF}/s${i}.json`, JSON.stringify({ label: `Shot ${i}`, folder: '/r/my op', total: 20 + i })]),
  )

test('all renders collapse to one line and open again, on every surface', async ($, on) => {
  const world = machine(on, many(8))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await world.clock.settle()

  for (const surface of ['desktop', 'terminal', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'collapse-all' })
    expect(await ui.find({ text: /8 renders · 8 running · Shot 7 37%/ })).toBeDefined()
    expect(await ui.find({ key: 'hide-s0' })).toBe(undefined)
    expect(await ui.find({ key: 'collapse-all' })).toBe(undefined)

    await ui.press({ key: 'show-all' })
    expect(await ui.find({ key: 'hide-s0' })).toBeDefined()
    expect(await ui.find({ key: 'hide-s7' })).toBeDefined()
    expect(await ui.find({ key: 'show-all' })).toBe(undefined)
    await ui.unmount()
  }
})

test('until a choice is made the first six show, and Show all is offered', async ($, on) => {
  const world = machine(on, many(8))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await world.clock.settle()
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ key: 'hide-s5' })).toBeDefined()
  expect(await ui.find({ key: 'hide-s6' })).toBe(undefined)
  expect(await ui.find({ key: 'show-all' })).toBeDefined()
  await ui.unmount()
})

test('a session starts the way the last one was left', async ($, on) => {
  const world = machine(on, many(2), { view: 'none' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await world.clock.settle()
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ text: /2 renders · 2 running/ })).toBeDefined()
  expect(await ui.find({ key: 'hide-s0' })).toBe(undefined)
  await ui.unmount()
})

const MIN = 60_000
const start = async ($: Parameters<TestBody>[0], world: ReturnType<typeof machine>) => {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await world.clock.settle()
  return $.ui.mount({ ...BAND, surface: 'desktop' })
}
const track = async ($: Parameters<TestBody>[0], given: Record<string, unknown>) =>
  ((await $.tool.run({ tool: 'mcp__render-tracker__track_render', ...given } as never)) as { result: string }).result

test('a render that stopped long ago is not shown, and comes back when a frame lands', async ($, on) => {
  const world = machine(on, { [`${SHELF}/old.json`]: JSON.stringify({ label: 'Old', folder: '/r/my op', total: 20 }) })
  world.quietFor = 90 * MIN
  world.written.set(`${SHELF}/old.json`, START - 95 * MIN)
  const ui = await start($, world)
  expect(await ui.find({ text: /Old/ })).toBe(undefined)
  expect(world.files.size).toBe(1)

  const before = world.looks
  await world.clock.advance(50_000)
  expect(world.looks).toBe(before)

  world.quietFor = 0
  await world.clock.advance(15_000)
  expect(await ui.find({ text: /Old.*10 of 20/ })).toBeDefined()
  await ui.unmount()
})

test('renders quiet for a day, and parts with nothing in them, are tidied away', async ($, on) => {
  const world = machine(on, {
    [`${SHELF}/old.json`]: JSON.stringify({ label: 'Old', folder: '/r/my op', total: 20 }),
    [`${SHELF}/gone.json`]: JSON.stringify({ label: 'Gone', folder: '/r/gone', total: 20 }),
    [`${SHELF}/none.json`]: JSON.stringify({ label: 'None', folder: '/r/my op', total: 0 }),
    [`${SHELF}/back.json`]: JSON.stringify({ label: 'Back', folder: '/r/my op', from: 8, to: 7 }),
    [`${SHELF}/new.json`]: JSON.stringify({ label: 'New', folder: '/r/my op', total: 20 }),
  })
  world.quietFor = 25 * 60 * MIN
  for (const id of ['old', 'gone']) world.written.set(`${SHELF}/${id}.json`, START - 25 * 60 * MIN)
  const ui = await start($, world)
  expect([...world.files.keys()]).toEqual([`${SHELF}/new.json`])
  expect(await track($, { label: 'Empty', folder: '/r/my op', from: 5, to: 4 })).toBe('Not tracked: "Empty" has no frames to render.')
  await ui.unmount()
})

test('a session shows and tells of its own project, and the others when asked', async ($, on) => {
  const job = (label: string, project: string | undefined, total: number) => JSON.stringify({ label, project, folder: '/r/my op', total })
  const world = machine(on, {
    [`${SHELF}/a.json`]: job('Ours', '/p/song', 20),
    [`${SHELF}/b.json`]: job('Theirs', '/p/game', 12),
    [`${SHELF}/c.json`]: job('Anyone', undefined, 30),
  })
  const ui = await start($, world)
  expect(await ui.find({ text: /2 renders/ })).toBeDefined()
  expect(await ui.find({ text: /Ours/ })).toBeDefined()
  expect(await ui.find({ text: /Anyone/ })).toBeDefined()
  expect(await ui.find({ text: /Theirs/ })).toBe(undefined)

  world.frames = 12
  await world.clock.advance(5000)
  expect(world.toasts).toEqual([])

  await ui.press({ key: 'every-project' })
  expect(await ui.find({ text: /3 renders/ })).toBeDefined()
  expect(await ui.find({ text: /game · Theirs/ })).toBeDefined()
  await ui.press({ key: 'this-project' })
  expect(await ui.find({ text: /Theirs/ })).toBe(undefined)

  world.root = '/p/game'
  await world.clock.advance(5000)
  expect(await ui.find({ text: /Theirs/ })).toBeDefined()
  expect(await ui.find({ text: /Ours/ })).toBe(undefined)
  await ui.unmount()
})

test('the same name in two projects is two renders; in one, the newer replaces', async ($, on) => {
  const world = machine(on, { [`${SHELF}/shot-1.json`]: JSON.stringify({ label: 'Shot 1', project: '/p/game', folder: '/r/x', total: 5 }) })
  const ui = await start($, world)
  await track($, { label: 'Shot 1', folder: '/r/my op', total: 20 })
  await track($, { label: 'Shot 1', folder: '/r/my op', total: 40 })
  expect([...world.files.keys()]).toEqual([`${SHELF}/shot-1.json`, `${SHELF}/shot-1-2.json`])
  expect(JSON.parse(world.files.get(`${SHELF}/shot-1-2.json`) ?? '')).toEqual({ label: 'Shot 1', project: '/p/song', folder: '/r/my op', total: 40 })
  await ui.unmount()
})

test('a log render finishes when its program closes, and stays so once the log is gone', async ($, on) => {
  const world = machine(on, { [`${SHELF}/film.json`]: JSON.stringify({ label: 'Film', log: '/r/film.log', total: 101 }) })
  world.log = { text: 'frame=  50 fps=9 size= 1KiB', at: START }
  const ui = await start($, world)
  expect(await ui.find({ text: /Film.*50 of 101/ })).toBeDefined()
  world.log = { text: 'frame=  50 fps=9 size= 1KiB\rframe=  100 fps=9 Lsize= 2KiB', at: START + 4000 }
  await world.clock.advance(5000)
  expect(world.toasts).toEqual(['Film: finished, 100 of 101 frames'])
  world.log = undefined
  await world.clock.advance(2 * MIN)
  expect(await ui.find({ text: /Film.*finished, 100 of 101 frames/ })).toBeDefined()
  await ui.unmount()
})

test('stopped renders go with one press, the running one stays', async ($, on) => {
  const world = machine(on, {
    [`${SHELF}/a.json`]: JSON.stringify({ label: 'Walk', folder: '/r/my op', total: 10 }),
    [`${SHELF}/b.json`]: JSON.stringify({ label: 'Run', folder: '/r/my op', total: 10 }),
    [`${SHELF}/c.json`]: JSON.stringify({ label: 'Fly', folder: '/r/my op', total: 90 }),
  })
  const ui = await start($, world)
  await ui.press({ key: 'clear' })
  expect([...world.files.keys()]).toEqual([`${SHELF}/c.json`])
  expect(await ui.find({ text: /1 render · 1 running/ })).toBeDefined()
  expect(await ui.find({ key: 'clear' })).toBe(undefined)
  await ui.unmount()
})

test('the command lists every render and switches whose the bar shows', async ($, on) => {
  const world = machine(on, { [`${SHELF}/b.json`]: JSON.stringify({ label: 'Theirs', project: '/p/game', folder: '/r/my op', total: 20 }) })
  const ui = await start($, world)
  const say = async (args: string) => (await $.command.run({ command: 'track-render', args } as never)).text
  expect(await ui.find({ text: /Theirs/ })).toBe(undefined)
  expect(await say('')).toMatch(/^game · Theirs: 10 of 20/)
  await say('all')
  expect(await ui.find({ text: /Theirs/ })).toBeDefined()
  await say('here')
  expect(await ui.find({ text: /Theirs/ })).toBe(undefined)
  await ui.unmount()
})
