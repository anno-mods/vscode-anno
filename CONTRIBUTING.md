# Contributing

- Run `npm test` before submitting changes.
- Install the relevant native/conversion tools when changing behavior that depends on them.
- Use Conventional Commits: `type(scope): short description`. Scope is optional.
- Write commit descriptions in the imperative, without a trailing period.
- Use the same commit convention for squash-merge PR titles.

Platform setup and tool prerequisites: [Native tool development](tools/docs/native-tools.md).

## Releases

- Name GitHub releases and tags `v<version>`, for example `v2.5.0`. Keep the release title to the version only.
- Match the tag version to `package.json` and `package-lock.json`. Use a new version for code changes; documentation-only changes do not require a release.
- Highlight major user-facing changes in bullet points in the release description. Include relevant runtime requirements, the pinned native tool release, and links to the changelog and installation options.
- Name extension downloads `anno-modding-tools-<version>-<target>.vsix` and the command-line package `anno-modding-tools-<version>.tgz`.
- Create the matching tag to build and test all three platforms and prepare a draft GitHub prerelease. Publish it as a full release to build stable packages and publish to Marketplace after environment approval.
- Use a distinct numeric version for Marketplace prereleases and stable releases. Do not reuse a version already published to the other channel.

See [Platform releases](tools/docs/native-tools.md#platform-releases) for supported targets and publishing requirements.

## Documentation

- Use short, direct sentences. Lead with the action or result.
- Include prerequisites, commands and limitations that affect usage.
- Describe current behavior. Leave change history to the changelog; avoid repetition and reassurance.
- Keep user guidance in `docs/` and developer details in `tools/docs/`. Link existing explanations instead of repeating them.
- Match nearby pages. Use short sections and minimal examples.
- Check documentation changes with `mkdocs build --strict`.
