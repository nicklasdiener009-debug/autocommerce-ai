# Project skills

Third-party skills are unmodified copies (MIT, licence in each folder), read before they were added. To update one, read the upstream diff first, then replace the folder and the commit below.

| Skill | Source | Commit | Left out |
|---|---|---|---|
| `grill-me`, `grilling` | `mattpocock/skills` | `de544d8` | Codex metadata (`agents/openai.yaml`) |
| `planning-with-files` | `OthmanAdi/planning-with-files` | `e400c9c` | Windows scripts, evals |
| `subagent-driven-development`, `finishing-a-development-branch` | `obra/superpowers` | `22f0b46` | The rest of the plugin, including its session-start hook |
| `project-memory` | Written for this repository | n/a | Stands in for `thedotmack/claude-mem`, which is not installed |

`grill-me` only calls `grilling`, so both are needed. `planning-with-files` runs local hook scripts once the skill is in use; they make no network calls.
