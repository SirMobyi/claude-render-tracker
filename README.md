# claude-render-tracker

A mod for Claude Code that shows a progress bar above the message box while a render is running. It tells you how many frames are done and how long is left, and warns you when a render seems to have stalled.

```text
Opening shot   228 of 440 · 12 s a frame · about 43 min left   [Hide]
```

It tracks renders that write numbered frames to a folder, including Blender renders and custom scripts. It can also read a progress log for a render that writes a single video file, such as ffmpeg.

## Install

Paste this repository's link into Claude Code and ask Claude to install it, or run:

```bash
git clone https://github.com/SirMobyi/claude-render-tracker.git ~/.claude/skills/render-tracker
```

Then start a new Claude Code session. Claude Code loads the mod from that folder in each session.

To use Claude Code's plugin installer instead, run the command below. Pick one of the two, because installing both ways leaves you with two copies.

```bash
claude plugin install render-tracker --marketplace SirMobyi/claude-render-tracker
```

### Requirements

- A recent version of Claude Code. The mod was tested on 2.1.355. Version 2.1.87 is too old to display the bar.
- macOS or Linux. The mod has only been tested on macOS; Windows is not supported.

## Track a render

Ask Claude to track a render, or type the frame folder, the total frame count and a name:

```text
/track-render "/path/to/frames" 440 Opening shot
```

Run `/track-render` without arguments to list the renders being tracked. Claude can also start tracking automatically when it launches a long render for you.

All open sessions show the same tracked renders, with up to four bars displayed at a time. Bars update every five seconds. You receive a notification when a render finishes or appears stalled. A render is considered stalled if no new frame appears for at least one minute and at least five times its usual frame interval. **Hide** stops tracking the render but leaves the render running.

## Track a render from a script

Each tracked render is represented by a small JSON file in `~/.claude/renders`. A render script can create one directly:

```json
{
  "label": "Opening shot",
  "folder": "/path/to/frames",
  "pattern": "t*.png",
  "total": 440
}
```

| Field | Meaning |
|---|---|
| `label` | The name shown on the bar |
| `folder` | Where the frames are written |
| `pattern` | Which files to count. Only needed when the folder contains more than one sequence |
| `total` | The total number of frames, including any already there |
| `log` | A progress log to read instead of a folder. It understands ffmpeg and Blender output, and lines like `17/240` |
| `firstFrame` | The first frame number, for a Blender log that doesn't start at 1 |

## What it reads

The mod reads its render list in `~/.claude/renders`, file details (name, size and time) in the folders you track, and the end of any log you track. It makes no network requests and never starts, stops, or changes a render.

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
