# Record V3 reader fixtures

- `capture.jsonl`: every log NablaRecordV3 emitted while `ReaderCapture.t.sol.txt` drove it through the fork suite's
  scenarios on forge's local EVM (no RPC, no chain transaction). Captured S248 at nablaz-protocol `b459c309`.
  **S250: re-captured at `b537f8b` (#385) and byte-identical** (26 lines, `diff` empty): #381 and #385 changed no
  event the capture emits.
- `NablaRecordV3.b537f8b.json`: nablaz-protocol `src/record/NablaRecordV3.sol` at
  `b537f8b007438bf53c7bf35cd3a01773f5075fa3`, built locally S250 with the repo's `foundry.toml` (solc 0.8.24,
  optimizer 200, cancun, `bytecode_hash = "none"`; forge 1.5.1; OZ v5.6.1 at `5fd1781b`). `initCode` is the creation
  code ‖ `abi.encode(uint64(48 hours))`. Its keccak256 `0xc51e980f…e1f0e28d` and CREATE2 address
  `0xCB8ffDC44140fDc22557729f9905f5D0E8e97fF8` equal record-v3.md §R3-2's table at that commit (read by proto CI),
  so this build is the one the runbook deploys. `abi` is the compiled ABI. Used by `test/unit/record-v3.test.ts`
  (each event the reader decodes, against the compiled one) and `test/fork/record-v3.fork.test.ts` (deployed on an
  Arbitrum One fork through the CREATE2 deployer, at the placeholder address). No Solidity source is in this repo.
