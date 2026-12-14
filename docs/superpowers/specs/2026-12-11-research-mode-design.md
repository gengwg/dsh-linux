# Research mode

## Why

Users new to agents do not know that a research skill exists or how to call
it. The mode menu is visible, so a Research mode puts a sound research method
one click away. Power users keep using their own research skill in any mode.

## Goals

- A Research mode in the mode menu, on by default, after Debug.
- Its persona carries the method itself, so no skill is needed: primary
  sources first, read pages instead of answering from memory, a URL for every
  claim, versions and dates for anything that changes, each finding marked
  checked, derived or unverified, disagreements named, answer first.
- When `web_search` is not among its tools (no DeepSeek API key or account),
  it says so once and continues with `web_fetch`.

## Non-goals

- Hiding the mode when web search is unavailable.
- A tool policy. The mode can write files, so it can save a findings file
  when asked.
- New tools. `web_search` and `web_fetch` come from upstream `dsh-tool-web`
  in every mode already.

## Approaches

1. **On by default, after Debug (chosen).** The users it is for would never
   find a setting.
2. Off by default like On-call. Rejected: On-call is off because it needs host
   and Grafana setup; Research needs none, and a hidden mode misses the
   people it is for.
3. On only when web search works. Rejected: preset visibility is evaluated
   once at load, and the credential lives in the keyring; more code to break
   on every upstream upgrade.

## Design

One more `adapt()` call in `bundle/scripts/gen-presets.mjs` (id `research`,
order 4; On-call moves to order 5), inserted as `preset-research` between
Debug and On-call. Regenerate `bundle/generated/presets.patch.yml`. An e2e
test selects Research and checks the first model request carries the method
and the missing-search fallback. README's Modes line names it.
