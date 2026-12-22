// Tells the release build whether `npm test` already passed on this exact code:
// the merged commit has the release PR head's tree, and every suite passed there.
// usage: release-tested.mjs <owner/repo> <PR head sha>; prints tested=true|false.
// Any doubt or error prints false, which runs the tests.
import { execFileSync } from 'node:child_process'

export const SUITES = ['test (desktop 1/2)', 'test (desktop 2/2)', 'test (pipeline)']

export function alreadyTested({ mergedTree, testedTree, checkRuns }) {
  if (!mergedTree || mergedTree !== testedTree) return false
  return SUITES.every((name) => {
    const runs = checkRuns.filter((run) => run.name === name && run.app?.slug === 'github-actions')
    return runs.length > 0 && runs.every((run) => run.conclusion === 'success')
  })
}

if (import.meta.main) {
  const [repo, head] = process.argv.slice(2)
  const out = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim()
  let tested = false
  try {
    tested = alreadyTested({
      mergedTree: out('git', ['rev-parse', 'HEAD^{tree}']),
      testedTree: out('git', ['rev-parse', `${head}^{tree}`]),
      checkRuns: JSON.parse(out('gh', ['api', `repos/${repo}/commits/${head}/check-runs?per_page=100`])).check_runs,
    })
  } catch (error) {
    console.error(`could not tell whether ${head} was tested: ${error.message}`)
  }
  console.log(`tested=${tested}`)
}
