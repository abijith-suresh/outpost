This directory stores Changesets files for release notes and version bumps.

CI requires a changeset when a PR changes a file of the CLI, or of the manager
or design package it bundles, that `changedFilePatterns` in `config.json`
matches. See CONTRIBUTING.md.
