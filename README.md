# ui-web

ui.web.browser host ported from pkg/ui.web into pure Blood; keeps MIT attribution and wire ABI v2 compatibility with official pkg/ui. Part of the pure-Blood Skaldsaga ecosystem.

Status: pre-alpha scaffold, part of the pure-Blood Skaldsaga ecosystem. See the Skaldsaga handoff for the refactor plan.

## Layout

- `workspace.blood` — workspace pinned to Blood toolchain `0.0.25`
- `packages/ui.web.browser/` — the port (`abi.blood`: ABI v2 wire contract, `abi_tests.blood`: conformance tests)
- `docs/abi-v2.md` — the wire contract in prose: 32-word header, 12 planes, record strides and code tables

The only non-Blood artifact this repo may ship is the minimal generated browser bootstrap.

## Check

```sh
blood check
blood test
blood lint
```

License: MIT (see LICENSE). Ported from `pkg/ui/web` — see NOTICE.
