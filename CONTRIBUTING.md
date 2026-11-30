# Contributing

- Run `npm test` before submitting changes.
- Install the relevant native/conversion tools when changing behavior that depends on them.
- Use Conventional Commits: `type(scope): short description`. Scope is optional.
- Write commit descriptions in the imperative, without a trailing period.
- Use the same commit convention for squash-merge PR titles.

Platform setup and tool prerequisites: [Native tool development](tools/docs/native-tools.md).

## Documentation

- Use short, direct sentences. Lead with the action or result.
- Include prerequisites, commands and limitations that affect usage.
- Describe current behavior. Leave change history to the changelog; avoid repetition and reassurance.
- Keep user guidance in `docs/` and developer details in `tools/docs/`. Link existing explanations instead of repeating them.
- Match nearby pages. Use short sections and minimal examples.
- Check documentation changes with `mkdocs build --strict`.
