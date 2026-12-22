# Morning report: 2026-12-21-ayushks1ngh-black-3

**8 bugs read** · 0 triaged as bugs · 0 reproduced · 0 located · 0 fixed · **0 passed SonarQube, waiting for you**

## Needs you

- **Ask the reporter** on [upstream issue 1581](https://github.com/psf/black/issues/1581): Could you share the file, or a smaller snippet of the long list of objects, that runs much slower on the newer black, along with any options or pyproject.toml settings you use?

## Carried over from earlier nights

| Bug | Title | From night | Now | Reason |
|---|---|---|---|---|
| black-5691 | --line-ranges selects the wrong source line with --skip-source-first-line | 2026-12-20-ayushks1ngh-black-5 | ready_for_review ([PR #1](https://github.com/ayushks1ngh/black/pull/1)) | fork PR #1 waiting for a person at ready_for_review from night 2026-12-20-ayushks1ngh-black-5 |
| black-5656 | Odd behavior from `black` when handling long `lambda` functions | 2026-12-20-ayushks1ngh-black-5 | ready_for_review ([PR #2](https://github.com/ayushks1ngh/black/pull/2)) | fork PR #2 waiting for a person at ready_for_review from night 2026-12-20-ayushks1ngh-black-5 |
| black-4411 | global config not possible if project contains a `pyproject.toml` | 2026-12-20-ayushks1ngh-black-5 | stopped | triaged as not_bug in night 2026-12-20-ayushks1ngh-black-5 at 2026-12-21T01:43:10.959Z; the upstream issue has not changed since |
| black-4208 | Future of `string_processing` | 2026-12-20-ayushks1ngh-black-4 | stopped | triaged as out_of_scope in night 2026-12-20-ayushks1ngh-black-4 at 2026-12-20T15:44:48.193Z; the upstream issue has not changed since |
| black-4196 | Enable enable-unstable-feature = ['string_processing'] without preview flag | 2026-12-20-ayushks1ngh-black-4 | stopped | triaged as out_of_scope in night 2026-12-20-ayushks1ngh-black-4 at 2026-12-20T15:45:03.982Z; the upstream issue has not changed since |
| black-4177 | Line too long: Long from import | 2026-12-21-ayushks1ngh-black | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:08:43.681Z; the upstream issue has not changed since |
| black-4156 | [ISSUE] Github Action Black failing after successful reformatting. | 2026-12-21-ayushks1ngh-black | stopped | triaged as out_of_scope in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:09:01.085Z; the upstream issue has not changed since |
| black-4001 | Avoid parentheszing non-fluent attribute chain exceeding the line-length | 2026-12-21-ayushks1ngh-black | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:09:40.056Z; the upstream issue has not changed since |
| black-3955 | (🎁) String processing: re-enable wrap concatenated strings in parens in all cases | 2026-12-21-ayushks1ngh-black | stopped | triaged as out_of_scope in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:10:00.179Z; the upstream issue has not changed since |
| black-3946 | Black puts "pyright: ignore" comments on the wrong line | 2026-12-21-ayushks1ngh-black | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:10:28.503Z; the upstream issue has not changed since |
| black-3802 | string_processing: makes it impossible to use a comment to ignore a static type violation | 2026-12-21-ayushks1ngh-black | ready_for_review ([PR #3](https://github.com/ayushks1ngh/black/pull/3)) | fork PR #3 waiting for a person at ready_for_review from night 2026-12-21-ayushks1ngh-black |
| black-3694 | gitignore patterns with trailing slashes are incorrectly handled | 2026-12-21-ayushks1ngh-black | stopped | triaged as out_of_scope in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:14:06.947Z; the upstream issue has not changed since |
| black-3666 | blackd hangs | 2026-12-21-ayushks1ngh-black | stopped | triaged as out_of_scope in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:14:29.484Z; the upstream issue has not changed since |
| black-3627 | Black hangs indefinitely trying to format a file with ridiculously long nested dicts | 2026-12-21-ayushks1ngh-black-2 | stopped | triaged as needs_info in night 2026-12-21-ayushks1ngh-black-2 at 2026-12-21T12:39:14.874Z; the upstream issue has not changed since |
| black-3581 | Inference of target versions from `requires-python` config is incorrect. | 2026-12-21-ayushks1ngh-black-2 | stopped | stopped in night 2026-12-21-ayushks1ngh-black-2 (fix: fix rejected after 3 tries: the full suite has 1 failure(s) it did not have before: tests.test_black.BlackTestCase::test_infer_target_version); one new attempt after 2026-12-22T12:44:58.414Z |
| black-3576 | Inferred project root and config file are not aligned | 2026-12-21-ayushks1ngh-black-2 | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black-2 at 2026-12-21T12:45:23.476Z; the upstream issue has not changed since |
| black-3571 | jupyter notebook files and pycharm filewatcher: Following files have changes that cannot be undone | 2026-12-21-ayushks1ngh-black-2 | stopped | triaged as out_of_scope in night 2026-12-21-ayushks1ngh-black-2 at 2026-12-21T12:45:40.197Z; the upstream issue has not changed since |
| black-3552 | Tests do not reflect real-world CLI file-discovery behavior | 2026-12-21-ayushks1ngh-black-2 | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black-2 at 2026-12-21T12:45:56.915Z; the upstream issue has not changed since |
| black-3410 | string_processing: Ugly reformatting of string literal with .format() method | 2026-12-21-ayushks1ngh-black-2 | stopped | triaged as out_of_scope in night 2026-12-21-ayushks1ngh-black-2 at 2026-12-21T12:46:42.282Z; the upstream issue has not changed since |
| black-3179 | Large (4.6MB) parser test code takes 4+ minutes to check. | 2026-12-21-ayushks1ngh-black-2 | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black-2 at 2026-12-21T12:47:03.905Z; the upstream issue has not changed since |
| black-3040 | black does not exclude files in git submodules | 2026-12-21-ayushks1ngh-black-2 | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black-2 at 2026-12-21T12:47:31.380Z; the upstream issue has not changed since |
| black-2893 | Line too long: Keyword argument | 2026-12-21-ayushks1ngh-black-2 | ready_for_review ([PR #4](https://github.com/ayushks1ngh/black/pull/4)) | fork PR #4 waiting for a person at ready_for_review from night 2026-12-21-ayushks1ngh-black-2 |
| black-2843 | pylint inline comments wrapped to wrong line | 2026-12-21-ayushks1ngh-black-2 | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black-2 at 2026-12-21T12:53:50.302Z; the upstream issue has not changed since |

## Case files

No bug got past triage.

## Stopped, with reasons

| Bug | Title | Stopped at | Reason |
|---|---|---|---|
| black-2542 | Error in Visual Studio when formatting with no newline at end of file | triage | triage: out_of_scope: Black itself handles input without a trailing newline: black.format_str gives valid, stable output, and `black --diff -` succeeds, printing the standard '\ No newline at end of file' unified-diff marker. The error only appears in the Visual Studio/PTVS integration, which most likely fails to parse that diff, so it is an editor-plugin issue that a Black unit test cannot show. |
| black-2491 | Line break before operator added only with `--experimental-string-processing` | triage | triage: out_of_scope: Reproduced: only with Preview.string_processing (the string transformers in linegen plus delimiter_split) does black break before `==`; stable and plain --preview leave the input unchanged. The preview output is valid, keeps the AST and is stable, and the reporter only asks that the two be consistent without saying which is right, so this is a design discussion about what the string_processing preview style should become, not a concrete defect. |
| black-2479 | black in-place reformat wipes or corrupts target when disk is full | triage | triage: out_of_scope: The file is truncated or wiped only when the disk fills up partway through black's in-place write-back (format_file_in_place). That depends on the host filesystem being out of space, not on black's formatting, parsing, file-discovery or config logic, so a test with ordinary temporary files cannot show it. |
| black-2407 | Create/Find a repo that uses every python syntax + Add to Primer | triage | triage: not_bug: This is a feature request for test infrastructure: add a repo that uses every Python syntax, or the CPython test suite, to black-primer to catch new-syntax failures early. It reports no concrete formatting or parsing defect. |
| black-2048 | PermissionError when file is located on a network-drive (windows) | triage | triage: out_of_scope: The PermissionError comes from pathlib's Path.resolve() on Windows network drives (CPython issue 22299), which black calls in find_project_root. It depends on the operating system and the network filesystem, so a test with temporary files and directories can't reproduce it. |
| black-1767 | Vim plugin fails to create virtualenv on NixOS | triage | triage: out_of_scope: The failure is in the Vim plugin's virtualenv bootstrap (autoload/black.vim, _initialize_black_env), caused by NixOS's read-only store and wrapped Python executables. That is an OS, editor plugin and packaging problem that a formatter unit test can't reproduce. |
| black-1657 | Black doesn't add a trailing comma to split single argument function calls. | triage | triage: not_bug: Black's documented trailing-comma rule (docs/the_black_code_style/current_style.md) adds commas only when a bracket's contents are split one element per line at commas; a single-argument call is wrapped by the right-hand split instead, so the missing comma is intended. Asking for the comma is a request for a new stable style, with no crash, invalid output, instability or regression. |
| black-1581 | Speed regression since 19.10b0 on large collection | triage | triage: needs_info: The report describes a large slowdown (about 1.6s to 58s) on a 1500-line file of a long list of objects, but it does not include the file or any snippet, so no test can reproduce it or show which part of black's formatting is slow. (ask: Could you share the file, or a smaller snippet of the long list of objects, that runs much slower on the newer black, along with any options or pyproject.toml settings you use?) |

## Cost and time

Wall time runs from the bug's first step to its last record in the ledger, waits for the gate included.

Costs are Tirion's own local estimates of each run's model use, not a bill: the model use is covered by the subscription.

| Bug | Tirion runs | Estimated cost | Wall time |
|---|---|---|---|
| black-2542 | 1 | $0.1405 | 34s |
| black-2491 | 1 | $0.1607 | 44s |
| black-2479 | 1 | $0.1027 | 16s |
| black-2407 | 1 | $0.0930 | 16s |
| black-2048 | 1 | $0.0983 | 16s |
| black-1767 | 1 | $0.1067 | 15s |
| black-1657 | 1 | $0.1391 | 24s |
| black-1581 | 1 | $0.1003 | 18s |
| **Total** | **8** | **$0.9414** | **3m 05s** |

Cost per bug that reached ready_for_review: none reached it.

## Night facts

- Target: ayushks1ngh/black
- Start: 2026-12-21T16:00:33.485Z
- End: 2026-12-22T01:11:33.534Z
- Deadline: 2026-12-22T01:30:00.000Z
- Base commit: `27ded0d7558a028361aa00c0417f0f6520816dd5`
- Resumes after a crash: 1 (of 1 resumes in all)
- Tirion sessions run: 8 (8 launches)
- Model quota pauses: 1 (256 min paused)
- Outside errors: none
- Status: finished

Every number in this report is counted from the night ledger (`.omega/night.sqlite`) by code. No model wrote any of it.
