# claude-render-tracker

Claude Render Tracker is a mod for Claude Code that shows render progress above the message box. It displays completed frames and estimated time remaining, and warns when a render appears stalled.

```text
Opening shot   228 of 440 · 12 s a frame · about 43 min left   [Hide]
```

It tracks renders that write numbered frames to a folder, including Blender renders and custom scripts. For renders that write a single video file, such as ffmpeg, it can read a progress log.

## Install

Paste this repository's link into Claude Code and ask Claude to install it, or run:

```bash
git clone https://github.com/SirMobyi/claude-render-tracker.git ~/.claude/skills/render-tracker
```

Then start a new Claude Code session. Claude Code loads the mod from that folder in each session.

You can also use Claude Code's plugin installer. Choose one installation method; using both leaves two copies.

```bash
claude plugin install render-tracker --marketplace SirMobyi/claude-render-tracker
```

### Requirements

- A recent version of Claude Code. The mod was tested on 2.1.358. Version 2.1.87 is too old to display the bar.
- macOS or Linux. The mod has only been tested on macOS; Windows is not supported.

## Track a render

Ask Claude to track a render, or provide the frame folder, total frame count, and a name:

```text
/track-render "/path/to/frames" 440 Opening shot
```

Run `/track-render` without arguments to list all tracked renders. Claude can also start tracking automatically when it launches a long render for you.

Bars update every five seconds. You receive a notification when a render finishes or appears stalled. The bar shows the first six renders; use **Show all** or **Collapse all** to change how many are displayed. **Hide** stops tracking a render but leaves it running. **Clear stopped** stops tracking all stalled and finished renders at once.

### Which renders a session shows

A session shows renders from its own project folder. To include renders from other projects, press **All projects** or type `/track-render all`. Type `/track-render here` to show only this project's renders again.

### When a render stops

A render counts as stalled when no new frame has appeared for at least one minute and at least five times its usual frame interval. If fewer than three frames are available to estimate the interval, the mod waits at least ten minutes.

Stalled and finished renders are removed from the bar automatically:

| What happened | When it leaves the bar |
|---|---|
| It finished | After an hour |
| It stalled | After 30 minutes, or 20 times its usual frame interval if that is longer |
| It never wrote a frame | After two hours |
| Its folder or log can't be found | After ten minutes |

A render returns to the bar if a new frame appears, unless it has finished. After a day without a new frame, the mod stops tracking it.

## Track a render from a script

Each tracked render is represented by a small JSON file in `~/.claude/renders`. A render script can create one directly:

```json
{
  "label": "Opening shot",
  "project": "/path/to/project",
  "folder": "/path/to/frames",
  "pattern": "t*.png",
  "total": 440
}
```

| Field | Meaning |
|---|---|
| `label` | The name shown on the bar |
| `project` | The project folder the render belongs to. Without it, every session shows the render |
| `folder` | Where the frames are written |
| `pattern` | Which files to count. Only needed when the folder contains more than one sequence |
| `total` | The total number of frames, including any already there |
| `log` | A progress log to read instead of a folder. It understands ffmpeg and Blender output, and lines like `17/240` |
| `from`, `to` | Count only frames with these numbers, when several renders share one sequence. `total` can then be left out |
| `since` | Count only frames written after this time, in milliseconds since 1970, for a render that overwrites old frames |
| `firstFrame` | The first frame number, for a Blender log that doesn't start at 1 |

## What it reads

The mod reads its render list in `~/.claude/renders`, file details (name, size and time) in the folders you track, and the end of any log you track. It adds and removes entries in that list. It makes no network requests and never starts, stops, or changes a render.

## Update or remove

If you installed with `git clone`, update with:

```bash
git -C ~/.claude/skills/render-tracker pull
```

To remove the mod, delete `~/.claude/skills/render-tracker`.

If you installed with the plugin installer, update or remove it with:

```bash
claude plugin update render-tracker@render-tracker
claude plugin uninstall render-tracker@render-tracker
```

## License

[MIT](LICENSE)
