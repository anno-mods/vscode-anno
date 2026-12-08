# Contributing

- Run `npm test` before submitting changes.
- Install the relevant native/conversion tools when changing behavior that depends on them.
- Use Conventional Commits: `type(scope): short description`. Scope is optional.
- Write commit descriptions in the imperative, without a trailing period.
- Use the same commit convention for squash-merge PR titles.

## Releases

- Name GitHub releases and tags `v<version>`, for example `v2.5.0`. Keep the release title to the version only.
- Match the tag version to `package.json` and `package-lock.json`. Use a new version for code changes; documentation-only changes do not require a release.
- Highlight major user-facing changes in bullet points in the release description. Include relevant runtime requirements, the pinned native tool release, and links to the changelog and installation options.
- Name extension downloads `anno-modding-tools-<version>-<target>.vsix` and the command-line package `anno-modding-tools-<version>.tgz`.
- Create the matching tag to build and test stable VSIX packages for all three platforms and prepare a draft GitHub release. Publish the draft as a full release to publish those packages to Marketplace after environment approval. Manual builds can explicitly select the prerelease channel.
- Use a distinct numeric version for Marketplace prereleases and stable releases. Do not reuse a version already published to the other channel.

## Documentation

- Use short, direct sentences. Lead with the action or result.
- Include prerequisites, commands and limitations that affect usage.
- Describe current behavior. Leave change history to the changelog; avoid repetition and reassurance.
- Don't document developer details. Documentation is for users only.
- Document general user-facing rules. Omit hardcoded exceptions for specific mods, identifiers, or legacy compatibility unless users need them to take action.
- Link existing explanations instead of repeating them.
- Match nearby pages. Use short sections and minimal examples.
- Check documentation changes with `mkdocs build --strict`.
