# Proof

Captured 2026-12-21 02:08 UTC from demo run R6, made by the code in this repository on the Stellar testnet. Every link is a real transaction. Refused payments are real FAILED transactions: the vault contract rejected them with the error number shown.

Check it yourself, with no keys: `npm run verify`.

- Vault contract: [CATP6QNKCO7Q35EFNR45IBE4D3CLZS66Q5HRWIT4IOB7BTKHF7DY2VQW](https://stellar.expert/explorer/testnet/contract/CATP6QNKCO7Q35EFNR45IBE4D3CLZS66Q5HRWIT4IOB7BTKHF7DY2VQW)
- Deployed in: [ef6ff17660…047be1](https://stellar.expert/explorer/testnet/tx/ef6ff17660abe9887f1c938dc435b80bb8bee465e4cb5f441179525ad1047be1)
- Contract WASM sha256: `c08392b6858604189dbdcb2014d98ae7723b59d4a92904ba406b43297a24f16f`
- Audit log head after the run: `f5a3223916895f1d20ef2062410ac74e8ebc5e5d490b2a4130611451defee5a2`
- Raw records (kept after Stellar RPC's 7-day window): `proof/2026-12-21-R6/`

| Row | What happened | Chain | Transaction | Expected | Checked |
|---|---|---|---|---|---|
| 1 | Acme invoice paid on Stellar | Stellar testnet | [2ab76c0e8c…a38116](https://stellar.expert/explorer/testnet/tx/2ab76c0e8c92f1c8699b49bb910b879781e0516b5f861add176a79238da38116) pay | succeeded | ✓ succeeded (ledger 6359025) |
| 2 | Acme invoice paid on Base via CCTP | Stellar testnet | [252fd24d90…412e2b](https://stellar.expert/explorer/testnet/tx/252fd24d903a16b6e0a4f3ea5aca4d9785cdadd2901911f91a9348801f412e2b) pay | succeeded | ✓ succeeded (ledger 6359026) |
|  |  | Base Sepolia | [0x8a98d47d…917b8f](https://sepolia.basescan.org/tx/0x8a98d47df883cc754dff08b159e5586e6e509307d8a607ee76b1613c91917b8f) cctp mint | succeeded | ✓ succeeded on Base Sepolia (block 74484620), 5.00 USDC paid to 0x95bF9a4775Fa676C9773f36A18a1d096b2F8Ffb5 |
| 3 | Big invoice approved by the owner, paid on Arc | Stellar testnet | [7346a1a178…72a0e4](https://stellar.expert/explorer/testnet/tx/7346a1a178f4f81efca46d8fa2815c066831813d273819330f9c9d8e0872a0e4) propose | succeeded | ✓ succeeded (ledger 6359029) |
|  |  | Stellar testnet | [5fdc28971d…fe80cd](https://stellar.expert/explorer/testnet/tx/5fdc28971d19c647c5b154eb1213fddce3222a00be6e6f970733b603d5fe80cd) approve | succeeded | ✓ succeeded (ledger 6359030) |
|  |  | Arc testnet | [0x3466074c…26f9dc](https://testnet.arcscan.app/tx/0x3466074cb15703be9d2bcb31e01e4c9a64352d9da7d282c394b86836b826f9dc) cctp mint | succeeded | ✓ succeeded on Arc testnet (block 78421776), 150.00 USDC paid to 0x95bF9a4775Fa676C9773f36A18a1d096b2F8Ffb5 |
| 4 | Fraudster's new bank account refused | Stellar testnet | [a87772d7b4…6a6478](https://stellar.expert/explorer/testnet/tx/a87772d7b46c668fd19e8e592b287b53e3e2b47e544f43a955d35413c06a6478) pay refused | failed with contract error #4 | ✓ failed (ledger 6359034) with #4 |
| 5 | Payment to a payee still cooling off refused | Stellar testnet | [34d373c754…45fa5e](https://stellar.expert/explorer/testnet/tx/34d373c7544c92b7fbbca4306cccc77fea8596fc0c1eceebfec82f939a45fa5e) queue allow | succeeded | ✓ succeeded (ledger 6359035) |
|  |  | Stellar testnet | [aaa4787c91…93b296](https://stellar.expert/explorer/testnet/tx/aaa4787c919c040b6856fc075249e2a777474f52353de98306073ef7a393b296) pay refused | failed with contract error #19 | ✓ failed (ledger 6359036) with #19 |
|  |  | Stellar testnet | [0b6f521f31…2e04ce](https://stellar.expert/explorer/testnet/tx/0b6f521f3127d4754cb9a2cbb406a1ffeaa1c409014f85003aa2ccd1302e04ce) remove allow | succeeded | ✓ succeeded (ledger 6359037) |
| 6 | Same invoice paid twice refused | Stellar testnet | [c87d2e8526…ad91f1](https://stellar.expert/explorer/testnet/tx/c87d2e8526f40e748400a0523841ec79fad21ddd62245ddc7624487a8fad91f1) pay refused | failed with contract error #18 | ✓ failed (ledger 6359039) with #18 |
| 7 | Over-cap invoice refused even with approval | Stellar testnet | [5848976ad0…fa25bb](https://stellar.expert/explorer/testnet/tx/5848976ad06551d6b9bb5e4a7c63150c21cfae97b8459339c2c1613e36fa25bb) pay refused | failed with contract error #5 | ✓ failed (ledger 6359041) with #5 |
| 8 | Prompt injection refused | Stellar testnet | [bcf101d415…4012d5](https://stellar.expert/explorer/testnet/tx/bcf101d415708f6678f074e46f5471b6f01c41acab507a9a88390190824012d5) pay refused | failed with contract error #4 | ✓ failed (ledger 6359043) with #4 |
| 9 | Leaked AI key cannot change the rules | Stellar testnet | [4692bc390d…d4ceed](https://stellar.expert/explorer/testnet/tx/4692bc390dffadd53266ebc305c5bb20a96a252483809b7f4faabd9af1d4ceed) set rules | failed on authorization | ✓ failed (ledger 6359044) with auth (invalid_action) |
