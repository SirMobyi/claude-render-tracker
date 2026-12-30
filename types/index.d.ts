/** A render to follow: one JSON file in ~/.claude/renders. */
export type Job = {
  label: string
  /** The project folder it belongs to: sessions elsewhere leave it out. Absent, every session shows it. */
  project?: string
  /** Folder the frames land in. */
  folder?: string
  /** Frame names, `*` standing for anything; absent, the newest numbered images. */
  pattern?: string
  /** Text log to read instead, for renders that write one video file. */
  log?: string
  /** First frame number, for a Blender log. */
  firstFrame?: number
  /** Count only the frames numbered from..to: one part of a sequence split between renders. */
  from?: number
  to?: number
  /** Count only the frames written since then (ms): a render that goes over old frames. */
  since?: number
  total?: number
}

/** `resting`: quiet for so long that it leaves the bar, and comes back if a new frame lands. */
export type RowState = 'starting' | 'running' | 'stalled' | 'resting' | 'done'

/** What the band draws for one render. */
export type Row = {
  id: string
  label: string
  /** The name of the other project it belongs to; null when it belongs to this session. */
  elsewhere: string | null
  state: RowState
  done: number
  total: number | null
  detail: string
}

/** How much of the list the band draws: the first few, every one, or a single line. */
export type View = 'first' | 'all' | 'none'

/** Whose renders the band draws: this project's, or those of every project. */
export type Scope = 'project' | 'every'

declare module 'claude-code' {
  interface PluginState {
    'render-tracker': { rows: Shaped<Row[]>; view: Shaped<View>; scope: Shaped<Scope> }
  }
}
