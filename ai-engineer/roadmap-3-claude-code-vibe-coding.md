# Roadmap 3: Claude Code & Vibe Coding

Sources, copied on 2026-11-26:
- Part A: [roadmap.sh/claude-code](https://roadmap.sh/claude-code) (roadmap last updated 2026-11-23)
- Part B: [roadmap.sh/vibe-coding](https://roadmap.sh/vibe-coding) (roadmap last updated 2026-11-21)

Topics are listed in the order each roadmap shows them. Names are as they appear there, with spelling typos fixed.

---

# Part A: Claude Code

## 1. Introduction
- [ ] What is a Coding Agent?
- [ ] What is the Agentic Loop?
- [ ] Claude vs Codex vs Cursor
- [ ] Setting up Claude
  - [ ] Subscription
  - [ ] API usage

## 2. Ways to Use Claude
- [ ] Surfaces
  - [ ] CLI
  - [ ] Desktop
  - [ ] Web
  - [ ] Mobile
  - [ ] Editor Extensions
- [ ] Work from Anywhere
  - [ ] Remote Control
  - [ ] Teleport & Handoff
  - [ ] Dispatch
  - [ ] Channels
- [ ] Integrations
  - [ ] Slack
  - [ ] Chrome
- [ ] Common Use Cases
- [ ] Understand the Differences
  - [ ] CLAUDE.md
  - [ ] Skills
  - [ ] Context
  - [ ] Modes
  - [ ] Models
  - [ ] Tools
  - [ ] MCP
  - [ ] Plugins
  - [ ] Hooks
  - [ ] Subagents
- [ ] When to use what model?
  - [ ] Opus
  - [ ] Sonnet
  - [ ] Haiku
  - [ ] Fable

## 3. Understand the Basics: Using Claude Code
- [ ] Command Cheatsheet
  - [ ] Shortcuts & Prefixes: `Ctrl+C`, `Ctrl+R`, `Ctrl+O`, `Ctrl+B`, `Ctrl+G`, `Esc`, `Esc Esc`, `Shift+Tab`, `/` (slash commands), `!`, `\`, `@`
  - [ ] `claude` Commands & Flags: `claude`, `claude -r`, `claude "query"`, `claude -p`, `claude -c`, `--add-dir`, `--cloud`, `--teleport`, `--bare`, `--permission-mode`
  - [ ] Session Commands: `/help`, `/usage`, `/clear`, `/goal`, `/exit`, `/export`, `/status`, `/rewind`, `/plan`, `/doctor`, `/schedule`, `/desktop`, `/code-review`, `/ultrareview`, `/remote-control`
  - [ ] Context & Memory: `/context`, `/compact`, `/init`, `/memory`
  - [ ] Configuration: `/config`, `/permissions`, `/model`, `/agents`, `/hooks`, `/mcp`
- [ ] Permission Modes
  - [ ] Plan
  - [ ] Auto

## 4. Claude Workflow
- [ ] Manage Sessions
  - [ ] Resume
  - [ ] Rewind
- [ ] Usage Best Practices

## 5. CLAUDE.md
- [ ] How to Structure
- [ ] Locations

## 6. Skills
- [ ] Creating Skills
- [ ] Skill Best Practices

## 7. Hooks
- [ ] Hook Events & Matchers
- [ ] Hook Types
- [ ] Hook Inputs & Outputs

## 8. Manage Context
- [ ] Understand Claude Pricing
- [ ] Use `/compact` and `/clear`
- [ ] Be mindful of extensions
- [ ] Use subagents and hooks

## 9. Advanced: Model Configuration
- [ ] Thinking modes & Effort
- [ ] Prompt Caching

## 10. Advanced: Customization
- [ ] Customize Status Line
- [ ] Output Styles
- [ ] Artifacts

## 11. Advanced: Connecting Tools with MCP
- [ ] Skills for MCP
- [ ] Channels
- [ ] Tunnels

## 12. Advanced: Plugins
- [ ] Code Intelligence
- [ ] Mods

## 13. Advanced: Scheduling Jobs
- [ ] Loops
- [ ] Desktop Scheduled Tasks
- [ ] Cloud Scheduled Tasks

## 14. Advanced: Scaling Claude
- [ ] Git Worktrees
- [ ] Subagents
- [ ] Agent View
- [ ] Agent Team
- [ ] Dynamic Workflows

## 15. Advanced: CI/CD
- [ ] Headless mode
- [ ] Agent SDK
- [ ] GitHub Actions
- [ ] GitLab

## 16. Advanced: Code Review
- [ ] Ultrareview
- [ ] Code Review on PRs

## 17. Advanced: Security Best Practices
- [ ] Claude Code Security
- [ ] Sandboxing

---

# Part B: Vibe Coding

## 1. AI-Assisted Coding Tools
- [ ] General: Claude Code, Gemini, Codex, Cursor, Devin, Copilot
- [ ] Frontend-focused: v0, Lovable

## 2. Topics
- [ ] What is vibe coding?
- [ ] The vibe coder mindset
- [ ] Plan before you Code
- [ ] Tech Stack and Coding
- [ ] Security Best Practices
- [ ] Prompting Best Practices
- [ ] Context
- [ ] Debugging
- [ ] Master Version Control
- [ ] Testing

## 3. Rules the Roadmap Highlights
- [ ] **AI tools can help with planning.** Describe what you're building, let the tool refine the idea and split it into phases, then have it write all of that into a document you refer back to while building.
- [ ] **Establish standards early.** Review the first outputs (patterns, style, architecture) carefully. The AI repeats bad habits it isn't stopped on, and they compound.
- [ ] **Never hardcode your secrets.** Stop the AI from putting keys, passwords or tokens in code. Use environment variables.
- [ ] **Force refactoring sessions regularly.** AI takes the path of least resistance (appending code, growing files). Periodically ask it to split modules, remove dead code, and improve performance.
- [ ] **Keep the context document up to date.** Put repeated instructions in it (e.g. CLAUDE.md), and after a session ask the AI to add what it learned.
- [ ] **Clear context regularly.** Start a new or unrelated task with fresh context, for better results and lower token cost.
- [ ] **Let AI debug, but understand what went wrong.** Don't accept a fix you don't understand. Ask for an explanation.
- [ ] **Commit often, with clear messages.** Commit after every working feature or fix, so you always have a checkpoint to roll back to.
- [ ] **Force AI to test by default.** Have it write basic tests with every feature.
