# Changelog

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
