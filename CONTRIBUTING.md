# Contributing

## Tests

Run `npm test` to build and run the VS Code extension-host suite.
Set `VSCODE_EXECUTABLE_PATH` to use an installed VS Code instead of downloading one.
Windows uses the tools from `npm run download`. For macOS/Linux builds and test prerequisites, see [Platform support](docs/platforms.md).
Conversion tests run when their required tools are installed.

## Commit Messages

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```text
type(scope): short description
```

Common types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`.
Scope is optional. Use an area such as `xml`, `builder` or `templates`.
Describe the change in imperative form, without a trailing period.

For squash merges, use this convention for the PR title and resulting commit.
