# Contributing to NoteGlade

Issues and pull requests are welcome. NoteGlade is a read-only reader, so a change that creates, edits or deletes notes is out of scope.

## Report a bug

Open an issue with the bug report form. The form asks for this information:

- The platform, the OS version and the device.
- The release or commit you built.
- Numbered steps to reproduce the problem.
- What happened, and what you expected.

Use synthetic notes. Never include real notes, server addresses, session tokens or credentials.

For a security problem, do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Propose a change

Open an issue with the feature request form before you write the code for a larger change. Then we can agree on the approach first. A small fix does not need an issue.

## Open a pull request

1. Fork the repository and make a branch from `main`.
2. Set up the project as the [README](README.md#build-and-run-on-ios) describes.
3. Make the change. Add a test for changed behavior.
4. Run the checks in the [Development](README.md#development) section of the README.
5. Open the pull request against `main` and fill in the template.

A maintainer reviews the pull request and merges it as one commit. Keep one purpose in each pull request, because a small pull request is reviewed sooner.

Start the title with a prefix, then write an English sentence that starts with a verb, for example "fix: Keep long notes readable". The title becomes the commit message on `main`. Use the prefix that fits the change:

- `feat:` for new behavior.
- `fix:` for a corrected problem.
- `refactor:` for a code change that keeps the behavior.
- `docs:` for documentation and demo files.
- `test:` for a change to tests only.
- `chore:` for dependencies, build files and other maintenance.

## Rules for the code

- Keep sign-in, sync, storage and access rules in TypeScript for both platforms.
- A change to a file in `modules/dashboard-view/resources` makes every approved dashboard ask for permission again.
- After you change a dependency, run `npm run licenses`. The README explains what the script needs.
- The `ios` and `android` folders are generated. Make lasting changes in `app.json` or `modules`.

## License

NoteGlade is available under the [Apache License 2.0](LICENSE). Your contribution is under the same license.
