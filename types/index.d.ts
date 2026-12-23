/** A render to follow: one JSON file in ~/.claude/renders. */
export type Job = {
  label: string
  /** Folder the frames land in. */
  folder?: string
  /** Frame names, `*` standing for anything; absent, the newest numbered images. */
  pattern?: string
  /** Text log to read instead, for renders that write one video file. */
  log?: string
  /** First frame number, for a Blender log. */
  firstFrame?: number
  total?: number
}

export type RowState = 'starting' | 'running' | 'stalled' | 'done' | 'unreadable'

/** What the band draws for one render. */
export type Row = {
  id: string
  label: string
  state: RowState
  done: number
  total: number | null
  detail: string
}

declare module 'claude-code' {
  interface PluginState {
    'render-tracker': { rows: Shaped<Row[]> }
  }
}
