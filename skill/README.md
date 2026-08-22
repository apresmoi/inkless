# Agent skills

`pm290/` is a [Claude Code](https://claude.com/claude-code) skill that lets a
coding agent print to the printer.

Install it by copying or symlinking the folder into your skills directory:

```sh
ln -s "$PWD/skill/pm290" ~/.claude/skills/pm290
```

Then ask the agent to print something. It will rasterise, dry-run, and send the
job through the CLI in this repo.
