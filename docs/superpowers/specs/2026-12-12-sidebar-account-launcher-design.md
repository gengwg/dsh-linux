# Sidebar account launcher design

## Intent

Make the sidebar footer identify the account instead of announcing the
authentication state. The launcher should be as quiet as the project rows and
keep all existing settings, sign-in, and sign-out behavior.

## Goals

- Prefer the profile name, then the profile contact, as today.
- When neither is available, show localized `DeepSeek account` copy rather than
  `Signed in to DeepSeek` and its translations.
- Use a 36px expanded row with the standard sidebar padding, no signed-in-only
  inset, a truncating flexible label, and a small trailing chevron.
- Show the provider as a non-interactive heading inside the signed-in menu.
- Leave the loading state empty and leave the collapsed and signed-out launchers
  unchanged except for the shared geometry cleanup.

## Non-goals

- No authentication, profile-fetching, settings, or sign-out changes.
- No replacement settings launcher and no duplicate account operations in the
  Linux plugins.
- No new dependencies.

## Approaches

1. **Patch the existing account component (chosen).** Keep the account stream
   and operations intact; change only its copy, markup, and styles. An
   idempotent runtime patch updates the published source and client bundle
   together because this repository ships npm artifacts rather than the
   upstream monorepo.
2. **Replace `settings.launcher` in a local plugin.** Rejected: it would copy
   authentication and menu operations and shadow the shipped UI for a small
   presentation change.
3. **Change only the installed bundle.** Rejected: the next install would lose
   the change and the source would disagree with the running code.

## Implementation constraints

- The patch is idempotent and fails loudly if an upstream upgrade changes an
  anchor, so an upgrade cannot silently ship a partial patch.
- Update the TypeScript declarations with the locale copy.
- Use existing theme tokens and icons; do not add packages.
- Do not commit or push.

## Verification

- Node tests apply the patch to a temporary copy of the real package, check the
  name/contact fallback chain and all visual anchors, and run it twice.
- A control test proves changed upstream anchors stop the patch.
- Run the focused test, the root `npm test`, and inspect the installed GUI's
  served bundle and account menu where the connected environment permits.
