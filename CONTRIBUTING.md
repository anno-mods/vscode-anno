# Contributing

- Run `npm test` before submitting changes.
- Install the relevant native/conversion tools when changing behavior that depends on them.
- Use Conventional Commits: `type(scope): short description`. Scope is optional.
- Write commit descriptions in the imperative, without a trailing period.
- Use the same commit convention for squash-merge PR titles.

## Documentation

- Use short, direct sentences. Lead with the action or result.
- Include prerequisites, commands and limitations that affect usage.
- Describe current behavior. Leave change history to the changelog; avoid repetition and reassurance.
- Don't document developer details. Documentation is for users only.
- Document general user-facing rules. Omit hardcoded exceptions for specific mods, identifiers, or legacy compatibility unless users need them to take action.
- Link existing explanations instead of repeating them.
- Match nearby pages. Use short sections and minimal examples.
- Check documentation changes with `mkdocs build --strict`.
