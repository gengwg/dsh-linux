# Temporary raw-Markdown copy action

## Intent

Add a local DSH document-preview action that copies the original Markdown source while the rendered Markdown viewer remains active. Manual selection currently copies rendered text and loses markup. This is a temporary convenience until upstream ships equivalent behavior; the upstream request is [Discussion #15550](https://github.com/deepseek-ai/deepseek-harness/discussions/15550).

## Goals

- Show a copy action in the rendered Markdown document preview.
- Copy exact source text as `text/plain`, preserving Markdown syntax, whitespace, and newlines.
- Never silently copy a partial file. Disable the action until the text content is complete.
- Reuse DSH's existing slot, icons, clipboard helper, and feedback conventions.
- Include focused tests and make removal straightforward after an upstream release adopts the feature.

## Non-goals

- Do not patch installed `node_modules` or fork upstream preview packages.
- Do not reconstruct Markdown from rendered DOM.
- Do not add copying for binary documents or convert other formats to Markdown.
- Do not change the selected renderer or add a new preview page.

## Approaches

1. **Upstream core change:** best long-term ownership because the existing Code renderer already has copy controls. Requested in Discussion #15550; adopt it when released.
2. **Temporary local plugin through `sidebar.right.tab.document.action`:** selected now. The core `TextPreview` already supplies structured document content to this supported slot, so the plugin can copy source without DOM scraping or upstream patches.
3. **Patch the installed upstream bundle:** rejected because upgrades would overwrite it and it creates an unreviewable fork of generated assets.

## Design

Create a small client plugin in this repository and register it with the existing Linux bundle. Contribute one toolbar action through `sidebar.right.tab.document.action`. For text content, enable Copy only when `eof` is true; read the complete original file through `workspaceFiles.readBytes`, UTF-8 decode it, and call the shared clipboard writer, then show copied or failure feedback. The byte read is required because the preview's line-joined text drops final newlines and normalizes CRLF. For non-text or incomplete content, render no action or a clearly disabled action as appropriate.

Keep the implementation independent of the Markdown renderer's DOM. Register only against the Markdown renderer key, `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/markdown`, so Plain text and other renderers retain their own controls. Use existing repository and DSH dependencies only.

## Verification

- Unit-test exact source preservation, copied/failure feedback, incomplete-content handling, and unsupported-content behavior.
- Run the plugin suite, then the repository's relevant broader tests.
- Exercise the existing Web GUI after rebuilding the required client artifacts: copy a rendered Markdown file and confirm the clipboard retains headings, lists, emphasis, inline code, and newlines.

## Upstream migration

Track upstream Discussion #15550. Keep the local plugin across routine upgrades. Only after verifying that an official DSH release includes equivalent raw-source copying in rendered Markdown, remove this plugin's registration and implementation, delete its tests, and retain the upstream implementation. Until that specific verification, the local plugin remains temporary compatibility code.
