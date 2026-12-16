# Workspace recency ordering references

Checked 2026-12-15 against current primary product documentation. Scope is presentation ordering for grouped projects/conversations, not cloud infrastructure scheduling.

## Relevant products

- **Slack separates recency from priority at the section level.** Its custom sidebar sections can independently sort conversations alphabetically, by **Recency**, or by **Priority**. This supports keeping an automatic activity view while allowing an explicit, user-owned ordering preference instead of making one behavior universal. ([Slack Help Center](https://slack.com/help/articles/360043207674-Organize-your-sidebar-with-custom-sections#sort-a-custom-section))
- **OpenCode presents recent Sessions and projects together.** Its TUI documentation assigns Ctrl+O to a combined recent Sessions/projects view and Right to expanding a project's worktrees. This is direct precedent for recency-based project discovery while preserving a project/worktree hierarchy. ([OpenCode TUI](https://opencode.ai/docs/cli/tui/#projects-and-directories))
- **VS Code offers modified-time sorting without flattening the Explorer.** The `explorer.sortOrder=modified` option sorts files by last-modified time descending while displaying folders before files. The useful invariant is not the exact folder rule, but that recency is a view option within a tree rather than a rewrite of the user's project structure. ([VS Code settings documentation](https://github.com/microsoft/vscode-docs/blob/338d7f3d21e22497672e2856d0de2f09285452fa/docs/getstarted/settings.md), [sort-option release note](https://code.visualstudio.com/updates/v1_15#_workbench))

## Neocloud check

Targeted searches of CoreWeave, Lambda, and RunPod public documentation did not find a directly relevant automatic folder/project-ordering behavior or engineering-blog rationale. CoreWeave's Weights & Biases project documentation exposes a **Last active** timestamp, but the cited page does not establish that projects are automatically reordered by it, so it is not evidence for this feature. ([CoreWeave project documentation](https://docs.coreweave.com/products/wandb/track/project-page#overview-tab))

## Design implication

Use a browser-local **Last updated** presentation and retain a separate durable **Manual** order. Preserve hierarchy and apply recency within each sibling set. An explicit Workspace drag selects Manual; subsequent activity does not overwrite that choice. This matches the upstream DSH design boundary and the closest public-product precedents without inventing a neocloud analogy.
