# RF Bench

## Agent skills

"Skills For Real Engineers" (the `mattpocock-skills` plugin) is the default for engineering work in this repo. Where another skill covers the same job, use the one below **instead**, even when the other skill's own description says it must run. Follow one skill per job; mixing two gives conflicting steps.

Call skills by their full `mattpocock-skills:` name. Bare names such as `code-review` also match other skills.

| Job | Use `mattpocock-skills:` | Instead of |
| --- | --- | --- |
| Bug, failure or slowdown | `diagnosing-bugs` | `engineering:debug`, `superpowers:systematic-debugging` |
| Writing tests, building test-first | `tdd` | `engineering:testing-strategy`, `superpowers:test-driven-development` |
| Reviewing a diff, branch or PR | `code-review` | built-in `code-review` and `simplify`, `engineering:code-review`, `superpowers:requesting-code-review` |
| Stress-testing a plan or idea | `grilling` | `product-management:brainstorm`, `product-management:product-brainstorming`, `superpowers:brainstorming` |
| Module and interface design | `codebase-design` | `engineering:system-design` |
| Domain terms and ADRs | `domain-modeling` (`CONTEXT.md`, `docs/adr/`) | `engineering:architecture` |
| Researching a question | `research` | `deep-research` |
| Editing this file or a skill | `writing-for-agents` | `claude-md-management:*`, `productivity:memory-management`, `superpowers:writing-skills` |
| Spec from a discussion | `to-spec` † | `product-management:write-spec` |
| Splitting work into tickets | `to-tickets` † | `superpowers:writing-plans` |
| Building from a spec or tickets | `implement` † | `superpowers:executing-plans`, `superpowers:subagent-driven-development` |
| Finding refactoring candidates | `improve-codebase-architecture` † | `engineering:tech-debt` |

† Only the user can start these. When one fits, name the slash command for them to run.

Two exceptions:

- A skill the user asks for by name wins over this table.
- Security scans stay with `security-review` and `claude-security:*`; this set has no equivalent.

Skills with no row here (design, data, documents, documentation) are used as normal.
