import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const START = 1_000_000_000
const SHELF = '/home/me/.claude/renders'
const BAND = {
  plugin: 'render-tracker',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

/** A machine in memory: job files, and one render's frames ten seconds apart. */
const machine = (on: On, jobs: Record<string, string>) => {
  const world = { clock: mock.clock(on, { now: START }), files: new Map(Object.entries(jobs)), frames: 10, toasts: [] as string[] }
  const entry = (name: string, mtimeMs: number) => ({ name, kind: 'file' as const, size: 9, mtimeMs, isLink: false })
  mock.env(on, { HOME: '/home/me' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', () => ({ value: { tool: 'mcp__render-tracker__track_render' } }))
  on('command.register', () => ({ value: { command: 'track-render' } }))
  on('ui.toast', (_, e) => {
    world.toasts.push(String((e as { text?: string }).text))
    return { value: undefined }
  })
  on('fs.list', (_, e) => {
    if (e.path === '/r/my op') return { value: Array.from({ length: world.frames }, (_x, i) => entry(`t${String(i).padStart(4, '0')}.png`, START - (9 - i) * 10_000)) }
    if (e.path !== SHELF) throw new Error('ENOENT')
    return { value: [...world.files.keys()].map(path => entry(path.slice(SHELF.length + 1), 1)) }
  })
  on('fs.read', (_, e) => ({ value: world.files.get(e.path) ?? '' }))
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
    expect(await ui.find({ text: /Old one.*can't read \/r\/gone/ })).toBeDefined()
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
  expect(JSON.parse(world.files.get(`${SHELF}/opening-shot.json`) ?? '')).toEqual({ label: 'Opening shot', folder: '/r/my op', total: 440 })

  await world.clock.advance(120_000)
  expect(world.toasts).toEqual(['Opening shot may have stalled: 10 of 440 · no new frame for 1 min'])

  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'desktop' })
  expect(await ui.find({ text: /Opening shot/ })).toBe(undefined)
  await ui.unmount()
})
