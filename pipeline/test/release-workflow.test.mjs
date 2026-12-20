import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const repo = resolve(import.meta.dirname, '../..')
const require = createRequire(join(repo, 'runtime/package.json'))
const YAML = require('yaml')
const workflow = YAML.parse(readFileSync(join(repo, '.github/workflows/release.yml'), 'utf8'))
const jobs = workflow.jobs
const steps = (job) => jobs[job].steps.map((step) => step.run ?? '').join('\n')
const uses = (job) => jobs[job].steps.map((step) => step.uses).filter(Boolean)

test('release triggers are limited to dispatch, merged release PRs, and matching tags', () => {
  assert.equal(workflow.on.workflow_dispatch.inputs.version.required, false)
  assert.ok(workflow.on.pull_request.types.includes('closed'))
  assert.ok(workflow.on.push.tags.includes('v*'))
  assert.match(jobs.prepare.if, /workflow_dispatch/)
  assert.match(jobs.build.if, /github\.event\.pull_request\.merged == true/)
  assert.match(jobs.build.if, /Prepare v/)
  assert.match(jobs.build.if, /head\.repo\.full_name == github\.repository/)
  assert.match(jobs.build.if, /refs\/tags\/v/)
})

test('prepare creates a tested release PR with scoped credentials', () => {
  assert.equal(jobs.prepare.permissions.contents, 'write')
  assert.equal(jobs.prepare.permissions['pull-requests'], 'write')
  assert.equal(jobs.prepare.permissions.statuses, 'write')
  assert.equal(jobs.prepare.permissions.actions, 'write', 'prepare dispatches the release PR checks')
  const run = steps('prepare')
  const install = run.indexOf('npm --prefix runtime install')
  assert.ok(install >= 0, 'runtime install must be present')
  assert.ok(install < run.indexOf('npm run setup'), 'runtime dependencies must be installed before preset generation')
  assert.match(run, /npm test/)
  assert.match(run, /release-version\.mjs available/)
  assert.match(run, /ls-remote --exit-code --heads/)
  assert.match(run, /git diff --cached --quiet/)
  assert.match(run, /git merge --no-edit origin\/main/, 'an existing release branch is brought up to current main')
  assert.match(run, /git commit --allow-empty -m "Prepare v\$VERSION"/, 'a retry with no version diff still has a commit for its fresh PR')
  assert.match(run, /gh pr edit/)
  assert.match(run, /gh pr edit "\$PR_URL"/, 'the exact open PR returned by the lookup is edited')
  assert.match(run, /gh pr list/, 'only an open release PR is edited')
  assert.match(run, /--state open/)
  assert.match(run, /--base main/, 'the release PR targets main')
  assert.match(run, /--head "release\/v\$VERSION"/, 'the release branch filter is the supported unqualified name')
  assert.match(run, /isCrossRepository \| not/, 'cross-repository PRs are excluded')
  assert.match(run, /release-version\.mjs set/)
  assert.match(run, /gh pr create/)
  assert.match(run, /statuses\//)
  assert.match(run, /gh workflow run test\.yml --repo "\$REPO" --ref "release\/v\$VERSION"/, 'the release PR gets its required test checks')
  assert.match(run, /gh workflow run review-severity-dispatch\.yml --repo "\$REPO" --ref "release\/v\$VERSION" -f pr_number="\$PR_NUMBER"/, 'the release PR gets its severity gate')
  assert.ok(run.indexOf('gh pr create') < run.indexOf('gh workflow run test.yml'), 'checks are dispatched after the PR exists')
  const dispatched = (name) => YAML.parse(readFileSync(join(repo, `.github/workflows/${name}`), 'utf8')).on
  assert.ok(Object.hasOwn(dispatched('test.yml'), 'workflow_dispatch'), 'test.yml accepts the dispatch')
  assert.ok(dispatched('review-severity-dispatch.yml').workflow_dispatch.inputs.pr_number.required)
  assert.ok(run.indexOf('git config user.email') < run.indexOf('git merge --no-edit origin/main'), 'Git identity precedes a merge that may create a commit')
  assert.ok(run.indexOf('git merge --no-edit origin/main') < run.indexOf('release-version.mjs set'), 'the release branch is updated before version files are set')
})

test('build verifies source and packages before producing artifacts', () => {
  assert.equal(jobs.build.permissions.contents, 'read')
  const run = steps('build')
  const install = run.indexOf('npm --prefix runtime install')
  assert.ok(install >= 0, 'build runtime install must be present')
  assert.ok(install < run.indexOf('npm run setup'), 'build runtime dependencies must precede preset generation')
  assert.match(run, /release-version\.mjs check/)
  assert.match(run, /release-version\.mjs target/)
  assert.ok(run.includes('RELEASE_SHA="$(git rev-parse HEAD)"'), 'release target must be the checked-out commit, not an annotated tag object')
  assert.doesNotMatch(run, /RELEASE_SHA="\$GITHUB_SHA"/)
  assert.match(run, /npm test/)
  assert.match(run, /npm run build/)
  assert.match(run, /npm run test:ubuntu/)
  assert.match(run, /SHA256SUMS/)
  const packageStep = jobs.build.steps.find((step) => step.name === 'Build and verify the Debian package')
  assert.ok(packageStep['timeout-minutes'] >= 45, 'both Ubuntu package suites and live installs need time beyond the old 30-minute cap')
  assert.equal(packageStep.env.DSH_LINUX_REAL_PLUGIN_INSTALL, 1, 'release package verification exercises real curated installs')
  assert.ok(uses('build').includes('actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02'))
})

test('publish uses the release environment and downloaded artifacts only', () => {
  assert.equal(jobs.publish.needs, 'build')
  assert.equal(jobs.publish.environment, 'release')
  assert.equal(jobs.publish.permissions.contents, 'write')
  assert.ok(uses('publish').includes('actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093'))
  assert.equal(jobs.publish.steps.at(-1).env.GH_REPO, '${{ github.repository }}')
  const run = steps('publish')
  assert.match(run, /sha256sum -c SHA256SUMS/)
  assert.match(run, /gh release create/)
  assert.match(run, /gh release upload .*--clobber/)
  assert.match(run, /gh release edit/)
  assert.match(run, /--prerelease/)
  assert.doesNotMatch(run, /npm run build/)
})

test('release workflow checks Debian RC versions and marks RC releases as prereleases', () => {
  const assignment = steps('build').split('\n').find((line) => line.includes('DEB_PREFIX='))
  const prerelease = steps('publish').split('\n').find((line) => line.includes('RELEASE_FLAGS+=(--prerelease)'))
  for (const [version, prefix, flags] of [
    ['0.3.0-beta.14', '0.3.0~beta.14', '--prerelease'],
    ['0.3.0-rc.1', '0.3.0~rc.1', '--prerelease'],
    ['0.3.0', '0.3.0', ''],
  ]) {
    assert.equal(execFileSync('bash', ['-c', `VERSION='${version}'; ${assignment}; printf '%s' "$DEB_PREFIX"`], { encoding: 'utf8' }), prefix)
    assert.equal(execFileSync('bash', ['-c', `VERSION='${version}'; RELEASE_FLAGS=(); ${prerelease}; printf '%s' "\${RELEASE_FLAGS[@]}"`], { encoding: 'utf8' }), flags)
  }
})

test('Ubuntu package tests install the native window driver used by restart tests', () => {
  const container = readFileSync(join(repo, 'test/container/run-in-ubuntu.sh'), 'utf8')
  assert.match(container, /apt-get install[^\n]*\bxdotool\b/)
  assert.match(container, /--env DSH_LINUX_REAL_PLUGIN_INSTALL/)
  assert.match(container, /test\/e2e\/plugin-install\.test\.mjs/)
})

test('desktop dependency setup installs libsecret-tools', () => {
  for (const job of ['prepare', 'build']) {
    const run = steps(job)
    assert.match(run, /libsecret-tools/)
    assert.match(run, /bubblewrap/)
    assert.match(run, /apparmor_restrict_unprivileged_userns=0/)
    assert.doesNotMatch(run, /gnome-keyring secret-tool/)
  }
})

test('every third-party action is pinned to a full commit SHA', () => {
  for (const job of Object.keys(jobs)) {
    for (const action of uses(job)) assert.match(action, /@[0-9a-f]{40}$/, `${job}: ${action}`)
  }
})
