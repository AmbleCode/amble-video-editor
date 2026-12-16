# Contributing to the Amble Video Editor

Thank you for helping. The Amble Video Editor is maintained by the Amble team, and this repository is
its source.

## Before you start

- Open an issue describing the change before a large pull request, so we can agree on the
  approach.
- Read [docs/FEATURES.md](docs/FEATURES.md) and [NOTICE.md](NOTICE.md).

## Making a change

- Keep agent operations and panel actions on the same editor service, so both kinds of edit share
  one undo history.
- Add or change an agent operation in `shared/` with its input and output schema, and
  handle it in `server/`. Keep existing operation names and error codes.
- Use React Native primitives and the host theme in the client. Do not add a brand colour,
  font or logo from another project.
- Add a test beside the code you change, then run `npx tsc --noEmit -p tsconfig.json` and
  `npx vitest run` (see the README for the setup).

## Third-party material

Do not copy code, text, images or media engines from another project without checking its licence
first. Only MIT, Apache-2.0 or similarly permissive material is accepted, and the pull request
must update [NOTICE](NOTICE) and [NOTICE.md](NOTICE.md). Do not add FFmpeg or any GPL or LGPL
runtime. The only exceptions are the two the owner approved, listed under _Copyleft components_ in
[NOTICE.md](NOTICE.md); the editor build fails on any other.

## Licence of contributions

By contributing you agree that your contribution is licensed under the Apache License 2.0 of this
repository.

## Contact

Questions: support@lyrestudio.net
