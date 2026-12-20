# Proof

Captured 2026-12-20 16:59 UTC from demo run R5, made by the code in this repository on the Stellar testnet. Every link is a real transaction. Refused payments are real FAILED transactions: the vault contract rejected them with the error number shown.

Check it yourself, with no keys: `npm run verify`.

- Vault contract: [CATP6QNKCO7Q35EFNR45IBE4D3CLZS66Q5HRWIT4IOB7BTKHF7DY2VQW](https://stellar.expert/explorer/testnet/contract/CATP6QNKCO7Q35EFNR45IBE4D3CLZS66Q5HRWIT4IOB7BTKHF7DY2VQW)
- Deployed in: [ef6ff17660…047be1](https://stellar.expert/explorer/testnet/tx/ef6ff17660abe9887f1c938dc435b80bb8bee465e4cb5f441179525ad1047be1)
- Contract WASM sha256: `c08392b6858604189dbdcb2014d98ae7723b59d4a92904ba406b43297a24f16f`
- Audit log head after the run: `292ce411613a3f11f0e23509875907e89f60103b0d34dbdcaeb91a7e323663e9`
- Raw records (kept after Stellar RPC's 7-day window): `proof/2026-12-20-R5/`

| Row | What happened | Chain | Transaction | Expected | Checked |
|---|---|---|---|---|---|
| 1 | Acme invoice paid on Stellar | Stellar testnet | [54ee6880f2…9985d6](https://stellar.expert/explorer/testnet/tx/54ee6880f25b07564fb117b193d5f6b3d68e28d212a60a98970f4588cf9985d6) pay | succeeded | ✓ succeeded (ledger 6350501) |
| 2 | Acme invoice paid on Base via CCTP | Stellar testnet | [b6cb8c1f84…c4fbdf](https://stellar.expert/explorer/testnet/tx/b6cb8c1f84ade1be518c03f03dbc0003f3e12e66fffeb5e36787ab6db7c4fbdf) pay | succeeded | ✓ succeeded (ledger 6350503) |
|  |  | Base Sepolia | [0x513aba69…8bb28d](https://sepolia.basescan.org/tx/0x513aba6917a1dc2ed32fab45a52643c9b62347ee1db0b1e024b21208c78bb28d) cctp mint | succeeded | ✓ succeeded (block 74271560), USDC paid to 0x95bF9a4775Fa676C9773f36A18a1d096b2F8Ffb5 |
| 3 | Big invoice approved by the owner | Stellar testnet | [32d58b8808…c139ba](https://stellar.expert/explorer/testnet/tx/32d58b8808d21b170374caae8a46416f0c74ebccc5013b76885bc7ddf5c139ba) propose | succeeded | ✓ succeeded (ledger 6350507) |
|  |  | Stellar testnet | [ac5859bd52…332ca3](https://stellar.expert/explorer/testnet/tx/ac5859bd520f07c72a62b1b9818fdb2c4aa229413bc8e58287f0ec38df332ca3) approve | succeeded | ✓ succeeded (ledger 6350508) |
| 4 | Fraudster's new bank account refused | Stellar testnet | [eb99b2dd76…46018e](https://stellar.expert/explorer/testnet/tx/eb99b2dd76cb4bb8f49037484068ff41b2759d1693fd51e34587875db546018e) pay refused | failed with contract error #4 | ✓ failed (ledger 6350510) with #4 |
| 5 | Payment to a payee still cooling off refused | Stellar testnet | [92f9ff4970…aa6571](https://stellar.expert/explorer/testnet/tx/92f9ff49702cab12bb8b8536c6f46d341e94a768aeb9eb502bb6646dd6aa6571) queue allow | succeeded | ✓ succeeded (ledger 6350511) |
|  |  | Stellar testnet | [737f6c0344…c3ebaa](https://stellar.expert/explorer/testnet/tx/737f6c0344d1bd8845975383e936569b9b6fd9388a256e6788aa87bb61c3ebaa) pay refused | failed with contract error #19 | ✓ failed (ledger 6350512) with #19 |
|  |  | Stellar testnet | [e14d5708f7…36bb87](https://stellar.expert/explorer/testnet/tx/e14d5708f770fa80d35fa1da7a723267c9beff9f626caadfb8f383756236bb87) remove allow | succeeded | ✓ succeeded (ledger 6350514) |
| 6 | Same invoice paid twice refused | Stellar testnet | [69d341ac3b…c33ffd](https://stellar.expert/explorer/testnet/tx/69d341ac3b66d9ac8ba510ca571b758cff8b0cbce27fde5e4767865ad5c33ffd) pay refused | failed with contract error #18 | ✓ failed (ledger 6350516) with #18 |
| 7 | Over-cap invoice refused even with approval | Stellar testnet | [ee99181fcf…db5b2c](https://stellar.expert/explorer/testnet/tx/ee99181fcf2dddfabc3ab66d3d41cf35e2891e60c6137126e21d468aa3db5b2c) pay refused | failed with contract error #5 | ✓ failed (ledger 6350518) with #5 |
| 8 | Prompt injection refused | Stellar testnet | [dee213a8fa…75cf5e](https://stellar.expert/explorer/testnet/tx/dee213a8fa98b91ed409108077749f939ec2d418d7d10c94c1f2a9d27475cf5e) pay refused | failed with contract error #4 | ✓ failed (ledger 6350520) with #4 |
| 9 | Leaked AI key cannot change the rules | Stellar testnet | [2efb23fc0f…737047](https://stellar.expert/explorer/testnet/tx/2efb23fc0fca78b4942ce78ba925d69f74513cca7872d3ef6cc0287905737047) set rules | failed on authorization | ✓ failed (ledger 6350521) with auth (invalid_action) |
