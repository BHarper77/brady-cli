## [1.22.1](https://github.com/BHarper77/brady-cli/compare/v1.22.0...v1.22.1) (2026-12-25)


### Bug Fixes

* **ralph:** stop when GitHub never starts a CI job ([eb1e983](https://github.com/BHarper77/brady-cli/commit/eb1e9838146cf39ebdecb72277aedc8690fb766b))
* ship only the bundle to npm ([6ffe44e](https://github.com/BHarper77/brady-cli/commit/6ffe44e95dff5663d352336f67a1d9574e7156f7))

# [1.22.0](https://github.com/BHarper77/brady-cli/compare/v1.21.0...v1.22.0) (2026-12-25)


### Features

* **ralph:** build a stack of draft PRs, one layer per iteration (--stacked) ([b817347](https://github.com/BHarper77/brady-cli/commit/b817347d3a4e138c1b73316d2c6d7191dc4e1df4))
* **ralph:** scope review triage to the layer being walked ([b91e322](https://github.com/BHarper77/brady-cli/commit/b91e32276deffa3410ea3822142074fa1d58825c))
* **ralph:** walk the stack bottom-up for CI and review ([29aca90](https://github.com/BHarper77/brady-cli/commit/29aca90dea7be46440d5672d0b33809886bc68f5))

# [1.21.0](https://github.com/BHarper77/brady-cli/compare/v1.20.0...v1.21.0) (2026-12-25)


### Features

* **ralph:** review until no comment is open, re-review CI fixes ([8862c24](https://github.com/BHarper77/brady-cli/commit/8862c24a7a9a85f713a5c80a47e1e18fd98910ec)), closes [#23](https://github.com/BHarper77/brady-cli/issues/23)

# [1.20.0](https://github.com/BHarper77/brady-cli/compare/v1.19.0...v1.20.0) (2026-12-25)


### Features

* **ralph:** add --worktree to run loops in parallel ([b879aca](https://github.com/BHarper77/brady-cli/commit/b879acaa8e91530630dfaca5984f632b95126e05))

# [1.19.0](https://github.com/BHarper77/brady-cli/compare/v1.18.0...v1.19.0) (2026-12-17)


### Features

* **ralph:** port from prototype reference when slice names one ([9722864](https://github.com/BHarper77/brady-cli/commit/97228645e7d6b97d267c20a8dc92cbe26f749bf3))

# [1.18.0](https://github.com/BHarper77/brady-cli/compare/v1.17.0...v1.18.0) (2026-12-15)


### Bug Fixes

* **ralph:** tell agents not to spawn subagents ([66f7018](https://github.com/BHarper77/brady-cli/commit/66f70180814cab3e900f3313fbb65cc63b976b99))
* **ralph:** verify completion signal against open sub-issues ([be7e05c](https://github.com/BHarper77/brady-cli/commit/be7e05c2204544291fdb6e46d3bc25e62e639072))


### Features

* **ralph:** run review before CI in post-ralph ([3d40e1b](https://github.com/BHarper77/brady-cli/commit/3d40e1bce48be2f42967e50e1022a86a26ec1c4b))

# [1.17.0](https://github.com/BHarper77/brady-cli/compare/v1.16.0...v1.17.0) (2026-11-10)


### Bug Fixes

* **ralph:** leave review workflow out of CI watch ([649ccfd](https://github.com/BHarper77/brady-cli/commit/649ccfd4e590c34fba29bf46d880afc367615b9b))
* **ralph:** stop session on usage limit, wait out every reset ([dfcb041](https://github.com/BHarper77/brady-cli/commit/dfcb0414a9c026c94fbb1fc2fbe9a2839d8a79c8))


### Features

* **ralph:** loop pushes and opens PR, footer on any exit ([d13aaad](https://github.com/BHarper77/brady-cli/commit/d13aaad5b2b6bbf2edf840bd67f4e35d96d5c245))
* **ralph:** resume the cut-off session after a usage limit ([d1a0ebe](https://github.com/BHarper77/brady-cli/commit/d1a0ebe3a466f2710f22bc4771fa99b8301e555a))

# [1.16.0](https://github.com/BHarper77/brady-cli/compare/v1.15.1...v1.16.0) (2026-11-10)


### Features

* **review:** add 3-axis review skill posting PR line comments ([7baab01](https://github.com/BHarper77/brady-cli/commit/7baab01c82d058a3f6930a7a9239061ef4badc99))

## [1.15.1](https://github.com/BHarper77/brady-cli/compare/v1.15.0...v1.15.1) (2026-11-09)


### Bug Fixes

* **ralph:** embed review skill bodies, abort on bad triage, gate thread resolves ([3819cba](https://github.com/BHarper77/brady-cli/commit/3819cbac1a09e27308e16cdc86daba0552bcd3b4))
* **ralph:** wait out usage limits and flag interrupted work ([6b940fc](https://github.com/BHarper77/brady-cli/commit/6b940fc91187bbeb67419653f54aaae3ce778f91))

# [1.15.0](https://github.com/BHarper77/brady-cli/compare/v1.14.0...v1.15.0) (2026-11-08)


### Features

* **ralph:** log CI and review phase narration to the run log ([8b2866e](https://github.com/BHarper77/brady-cli/commit/8b2866e44a739de3646e6f377ed336dd78cedf4a))
* **ralph:** write outcome footer on every exit path ([ac1f6a0](https://github.com/BHarper77/brady-cli/commit/ac1f6a09e079bd3cc5ab7550c3ed8cf0a6fac6a5))
* **ralph:** write run log for completed runs ([53b9099](https://github.com/BHarper77/brady-cli/commit/53b9099378a62e5bf686e7cf8cb25225602a5a10))

# [1.14.0](https://github.com/BHarper77/brady-cli/compare/v1.13.0...v1.14.0) (2026-10-10)


### Features

* **ralph:** group duplicate review comments into one fix session ([ce785e8](https://github.com/BHarper77/brady-cli/commit/ce785e8ed775e009d36efdc4866a10752fd4499e)), closes [#24](https://github.com/BHarper77/brady-cli/issues/24)

# [1.13.0](https://github.com/BHarper77/brady-cli/compare/v1.12.0...v1.13.0) (2026-09-11)


### Features

* **ralph:** invoke the review skills instead of hardcoded prompts ([9b47bc0](https://github.com/BHarper77/brady-cli/commit/9b47bc00d58027d64f50a90eacb251e44e6dfee8))

# [1.12.0](https://github.com/BHarper77/brady-cli/compare/v1.11.0...v1.12.0) (2026-08-08)


### Features

* **ralph:** resolve PR review threads once handled ([260a37a](https://github.com/BHarper77/brady-cli/commit/260a37a024d0f00ccf0448b92df73766a9b5ab2c))

# [1.11.0](https://github.com/BHarper77/brady-cli/compare/v1.10.0...v1.11.0) (2026-08-08)


### Features

* **ralph:** add `ralph-review` for triaging an already-open PR ([92432b2](https://github.com/BHarper77/brady-cli/commit/92432b2d87f83417604e499c2083e7555f2dacaa))
* **ralph:** triage and fix automated PR review comments ([acf9bae](https://github.com/BHarper77/brady-cli/commit/acf9baeb15bb7000361136382bacbf2dcf622e7a))

# [1.10.0](https://github.com/BHarper77/brady-cli/compare/v1.9.0...v1.10.0) (2026-07-01)


### Features

* updated default model to `claude-sonnet-5` ([fdd79b1](https://github.com/BHarper77/brady-cli/commit/fdd79b192f26d10b4d23fbefc69ed088f57dfb12))

# [1.9.0](https://github.com/BHarper77/brady-cli/compare/v1.8.0...v1.9.0) (2026-06-25)


### Features

* **ralph:** wait out 5h rate-limit reset instead of aborting ([ccd6fdd](https://github.com/BHarper77/brady-cli/commit/ccd6fdd181857f73fa781952d82a0e648bb5c4f4))

# [1.8.0](https://github.com/BHarper77/brady-cli/compare/v1.7.1...v1.8.0) (2026-06-24)


### Features

* **ralph:** end-of-run summary, peak-context metric, 5h rate-limit guard ([cf47010](https://github.com/BHarper77/brady-cli/commit/cf47010378493de9f2cc411e978834cef1a8806d))

## [1.7.1](https://github.com/BHarper77/brady-cli/compare/v1.7.0...v1.7.1) (2026-06-24)


### Bug Fixes

* improved formatting of ralph output ([379c3ab](https://github.com/BHarper77/brady-cli/commit/379c3ab010f398e1ee0ac8fb6b82da346509f216))

# [1.7.0](https://github.com/BHarper77/brady-cli/compare/v1.6.0...v1.7.0) (2026-06-24)


### Features

* **ralph:** per-iteration token count and timer, drop tool-call spam ([74c79bc](https://github.com/BHarper77/brady-cli/commit/74c79bcf9344f6b457e0fd1851f377e53737a620))

# [1.6.0](https://github.com/BHarper77/brady-cli/compare/v1.5.0...v1.6.0) (2026-06-23)


### Features

* **ralph:** post-ralph CI watch/fix loop ([4a50cfc](https://github.com/BHarper77/brady-cli/commit/4a50cfc6523e6bfcdf58b1d9a66b56ab075c25ad))

# [1.5.0](https://github.com/BHarper77/brady-cli/compare/v1.4.0...v1.5.0) (2026-06-21)


### Bug Fixes

* improved ralph prompt ([5b7f5b1](https://github.com/BHarper77/brady-cli/commit/5b7f5b1e95a0761a0b900c6314acae87a3565eee))


### Features

* add ralph command to autonomously work issue sub-issues ([a925ccf](https://github.com/BHarper77/brady-cli/commit/a925ccfed32c42c267f8805c539e8fc97683a29b)), closes [#5](https://github.com/BHarper77/brady-cli/issues/5)

# [1.4.0](https://github.com/BHarper77/brady-cli/compare/v1.3.1...v1.4.0) (2026-06-16)


### Features

* prompt for destination directory when downloading skills ([bc2cbb2](https://github.com/BHarper77/brady-cli/commit/bc2cbb2719a7c263cbc37839bab3a0023ce09675)), closes [#3](https://github.com/BHarper77/brady-cli/issues/3)

## [1.3.1](https://github.com/BHarper77/brady-cli/compare/v1.3.0...v1.3.1) (2026-05-29)


### Bug Fixes

* types + improve CI ([af40dac](https://github.com/BHarper77/brady-cli/commit/af40dacdb37e429bad72445460205df239deccc8))

# [1.3.0](https://github.com/BHarper77/brady-cli/compare/v1.2.6...v1.3.0) (2026-05-29)


### Features

* add brady skills push command ([23fd65b](https://github.com/BHarper77/brady-cli/commit/23fd65bff0ec3dcc99aeb825a65ceca1544a53fc))

## [1.2.6](https://github.com/BHarper77/brady-cli/compare/v1.2.5...v1.2.6) (2026-05-09)


### Bug Fixes

* removed eslint from project init ([98a3c61](https://github.com/BHarper77/brady-cli/commit/98a3c61ff5c3cfec5d3449119ec7991b8bb2ea7a))

## [1.2.5](https://github.com/BHarper77/brady-cli/compare/v1.2.4...v1.2.5) (2026-05-09)


### Bug Fixes

* fixed NPM publishing ([3f6dc6e](https://github.com/BHarper77/brady-cli/commit/3f6dc6e8c8d6ac4804a7a5ecf4535567cbff3f98))
