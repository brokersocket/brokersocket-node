# Changelog

## 0.2.0 (8 Dec 2026)

MetaTrader 4 support: Brokersocket hosts MT4 accounts beside MT5 ones, and this client calls both with the same methods. Built from the API document that covers MT4 and MT5 accounts.

- Added: MT4 accounts. `acct.get()` answers `platform` (`"mt5"` or `"mt4"`), and the new `Platform` type names it. The README's quickstart and key examples read it and work on both.
- Added: the `not_supported_on_mt4` error code (422), for something only MT5 does on an MT4 account (`orders.check`, a stop-limit order or price, a `day` or `specified_day` expiry). It throws `InvalidRequest`, like `invalid_request` and `magic_reserved`, and is never retried: nothing was sent.
- Added: MT4's fields in answers: a trade result's `mt4_error`, `mt4_error_text` and `remainder_ticket` (the ticket of a position's rest after a partial close), and a symbol's `swap_long`, `swap_short` and `trade_allowed`.
- Changed: `type_filling` is optional in `orders.place` (and `orders.check`) and `positions.close` bodies. MT5 accounts still need it; MT4 accounts ignore it, and a body sent without it has none.
- Spec: synced `openapi.json` with the published document. MT4 notes on fields and operations (`x-platforms`, `x-platform-note`), MT4 limits on `magic`, `deviation` and tickets (2147483647, with `magic` 2000000000 and above reserved), and MT4's ticket numbering in deal history (closing deals at the ticket + 4294967296).
- Fixed: `account(id)`'s doc comment and the README examples use the account id format the API has (`acc_` and 32 hex characters).

## 0.1.2 (7 Dec 2026)

- Added MetaTrader 5 / MT5 search keywords and updated package metadata and support contact. No code or API changes from `0.1.1`.

## 0.1.1 (7 Dec 2026)

- Re-published through GitHub Actions trusted publishing with npm provenance attestation. No code or API changes from `0.1.0`.

## 0.1.0 (7 Dec 2026)

The first release. Versions stay 0.x for now, so a minor release may still change the API.

- `Brokersocket`, the client, and `client.account(id)`, a handle for one account. The key comes from `BROKERSOCKET_API_KEY` unless you pass `apiKey`.
- Every REST call: the account, positions (list, close, close by, close all and set stops), pending orders (list, place, check, modify and cancel), recorded requests (`get` and `wait`), deal and order history, symbols (list, get, tick and bars), and the kill switch.
- The trade calls and `positions.closeAll` send an `Idempotency-Key`, the same one on every retry, and return recorded requests for every answer that is one, rejections included. `closeAll` returns its outcome JSON on 200, and shares the trade calls' failure path: an outcome that may have been sent ends as `OutcomeUnknown` with the key.
- Types for every answer and request body, generated from the committed OpenAPI document. Enums in answers are open, so a value the API adds later still type-checks.
- An error class for every error code the API has, and retries for the answers worth another try.
