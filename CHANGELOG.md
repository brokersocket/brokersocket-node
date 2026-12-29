# Changelog

## 0.9.1 (Dec 29, 2026)

No call, type name or field changed.

- Changed: engaging an account's kill switch now blocks new orders first, then stops its Hosted EAs, then cancels pending orders and closes positions. `503 hosted_ea_not_stopped` now means the switch is engaged and blocks new orders, but the Hosted EAs couldn't be stopped: they may still trade, and nothing was canceled or closed. It is still retried, then thrown as `Unavailable`, with the switch's view in `error.body.kill_switch`. Engage it again shortly.
- Changed: `403 read_only` now also covers a cTrader account connected with read-only access; connect its cTrader ID again with trading access.
- Changed: `feed` on the copier's live Master (`CopierMasterLive`) is marked deprecated in the document and in the types.
- Changed: a ticket in the path that isn't a whole number now answers 400 `invalid_request` with a JSON body, thrown as `InvalidRequest`; an empty 400 body is still handled the same way.
- Changed: the documentation and TSDoc are in US English.
- Spec: synced `openapi.json` with the published document (still 92 operations).

## 0.9.0 (Dec 28, 2026)

Partner API client (`BrokersocketPartners`) for connecting and managing MT5 and MT4 accounts, looking up broker servers, reading capacity and managing partner webhooks, plus the `ReadOnlyAccount` error. Built from the current API document. No breaking changes.

- Added: `BrokersocketPartners` for `https://partners.brokersocket.com`, reading `apiKey` or `BROKERSOCKET_PARTNER_KEY` (never `BROKERSOCKET_API_KEY`). Takes the same options as `Brokersocket`, except `webSocket`.
- Added: `accounts` (`create`, `list`, `get`, `update`, `updateCredentials`, `start`, `stop`, `restart`, `delete`), `brokers` (`servers`, `checkServer` for `"mt5"` and `"mt4"`), `capacity()`, and `webhooks` (`list`, `create`, `get`, `update`, `delete`, `rotate`, `pause`, `resume`, `test`, `deliveries`, `delivery`, `replay`).
- Added: partner retry rules and error mappings to the existing error classes. Reads and `checkServer` retry like other reads; `accounts.create` retries with the same `Idempotency-Key` (a generated UUID when omitted) and ends as `OutcomeUnknown` if an attempt may have reached the server. Every other change is sent once, and `login_throttled`, `replay_limit` and `environment_full` are never retried.
- Added: `Partner...` types for accounts, broker servers, capacity, webhooks, deliveries and the typed `PartnerEvent` envelope.
- Added: `ReadOnlyAccount` for `403 read_only`, thrown by trade calls, `closeAll` and engaging the kill switch when the account is logged in with its investor (read-only) password. Nothing was sent, and it is never retried: change the account's password to its trading (master) password to trade. If an earlier attempt may have been sent, the call ends as `OutcomeUnknown` with `ReadOnlyAccount` as its cause. A request already recorded when the login turned out to be read-only is returned as a `not_sent` request, as before.
- Added: `read_only` on `AccountView`: whether the account is logged in with an investor password, or `null` until its login is known.
- Changed: editing a Journal trade while Journal is off for its account answers `409 conflict`, which throws `Conflict`.
- Spec: synced `openapi.json` with the published document (still 92 operations).

## 0.8.0 (Dec 27, 2026)

Trade journal and Hosted EAs, with compile, upload and download helpers and `PaymentRequired`. Built from the current API document. No breaking changes.

- Added: `client.journal`, covering all 8 operations under `/v1/journal`: `trades`, `trade`, `updateTrade`, `stats`, `playbooks`, `tags`, `day` and `updateDay`. Answers are the API's JSON as it is, envelopes included. Reads retry like other reads; changes (`updateTrade` and `updateDay`) are sent once, whatever `maxRetries` says.
- Added: `client.hostedEas`, covering all 19 operations under `/v1/ea`: `list`, `get`, `logs`, `createCompileUrl`, `createUploadUrl`, `attach`, `replace`, `rollback`, `updateUrls`, `delete`, `attachChart`, `updateChart`, `deleteChart`, `updateAutoTrading`, `control`, `dataFiles`, `commitDataFile`, `readDataFile` and `deleteDataFile`. `readDataFile` returns a `Uint8Array` of the file's raw bytes. Reads retry like other reads; changes are sent once, whatever `maxRetries` says.
- Added: three helpers on `client.hostedEas` for the compile and upload services: `compile` (compiles MQL5 or MQL4 source with a `platform` or a 15-minute `grant` from `createCompileUrl`; a `failed` compile is an answer with `diagnostics`, not an error), `downloadCompiled` (fetches a compiled program's bytes from `download_url` with no `Authorization` header, retried like a read) and `uploadFiles` (hashes files with Web Crypto, requests upload grants, uploads each file in order to be checked and scanned for malware, and returns `{ upload, expires_at, files, scans }` with `EaFileRef` entries ready for `attach`, `replace`, or with `path` added for `commitDataFile`). Grants, compiles and uploads are sent once and never retried; the API key is never sent to the compile or upload service.
- Added: `PaymentRequired` for `402 payment_required`, thrown on a Hosted EA change for an account whose Hosted EAs are not paid for. Nothing was changed. Distinct from `BillingHold` (423).
- Added: error mappings for the compile and upload services' codes: `AuthenticationError` (`invalid_grant`, `expired_grant`), `RateLimited` (`busy`), `Unavailable` (`compiler_unavailable`, `scanner_unavailable`), `NotFound` (`not_found` for an expired download) and `InvalidRequest` (`bad_request`, `too_large`, `bad_source`, `entry_required`, `entry_not_found`, `compile_timeout`, `file_mismatch`, `bad_name`, `not_a_program`, `dll_import`, `not_text`, `malware`).
- Added: named types for the Journal and Hosted EA schemas, their query types (`JournalTradesQuery`, `JournalStatsQuery`, `JournalDayQuery`, `HostedEaLogKind`, `HostedEaLogsQuery`), and types for the compile and upload helpers (`EaFileToUpload`, `EaFileScan`, `EaUploaded`, `EaSourceFile`, `EaCompileInput`, `EaDiagnostic`, `EaSourceAnalysis`, `EaSourceInput`, `EaSourceInputOption`, `EaPreflightWarning`, `EaCompiled`, `EaCompileFailed`, `EaCompileResult`).
- Changed: Hosted EA calls default to the 95 s attempt timeout used by copiers and rules (the gateway waits up to 90 s); Journal calls use the 40 s default (like webhooks). `timeoutMs` applies per request. `InvalidRequest.fieldErrors` also reads field errors from Journal and Hosted EA `422 invalid` refusals.
- Spec: synced `openapi.json` with the published document (92 operations, up from 65: 8 Journal and 19 Hosted EA operations).

## 0.7.0 (Dec 23, 2026)

Rules, the `rule_blocked` error, rule webhook events, and the Trade copier's daily drawdown limit removed in favor of account rules. Built from the current API document.

- Removed (breaking): the Trade copier's daily drawdown fields: `daily_drawdown_pct` from `FollowerSettings` and `FollowerSettingsInput`, `daily_drawdown_pct` and `daily_drawdown_limit_pct` from `CopierFollowerLive`, and `worst_daily_drawdown_pct` from `CopierScorecard`. To migrate, set a `daily_loss` or `max_drawdown` account rule with `client.rules`; `equity_protector` stays in the enums for older history.
- Added: `client.rules`, covering all 13 operations under `/v1/rules`: `list`, `create`, `preview`, `status`, `get`, `update`, `delete`, `liftLock`, `presets`, `applyPreset`, `clone`, `executions` and `execution`. Answers are the API's JSON as it is, envelopes included. Reads and `preview` (a POST that stores nothing) are retried; changes are sent once, whatever `maxRetries` says. `liftLock` takes `{ confirm: true }`, which the SDK never fills in.
- Added: `RuleBlocked` for `423 rule_blocked`, thrown when an order would cross a rule's limit on the account. The message names the rule and its limit; closing positions, canceling orders and setting stops still work. Never retried: nothing was sent. If an earlier attempt may have been sent, the call ends as `OutcomeUnknown` with `RuleBlocked` as its cause.
- Added: named types for the rules schemas, `ListRulesQuery`, `RuleStatusQuery`, `RuleExecutionsQuery`, `KillSwitchLockView` and `RuleRefusal`, plus `locks` and `message` on `KillSwitchView`, `swap` on `CopierPosition`, and `connected` on `CopierFollowerLive`.
- Added: webhook event types `rule.triggered`, `rule.warning`, `rule.locked`, `rule.unlocked` and `rule.attention`, and patterns `rules.*` and `rule.*`.
- Changed: rules calls use the copier calls' 95 s default attempt timeout; webhooks keep 40 s. Rules refusals throw the existing `NotFound`, `InvalidRequest` (with `fieldErrors` by path such as `stages.0.when.value`), `Conflict` and `Unavailable`.
- Changed: lifting an account's kill switch removes only the manual lock; when a rule holds the switch too, the answer still has `engaged: true` with the rules in `locks` and a `message` naming them. `resume` on a Follower now resumes one paused by `conflict` or `spec_drift`.
- Spec: synced `openapi.json` with the published document (65 operations, up from 52).

## 0.6.1 (Dec 22, 2026)

Built from the current API document. No API or behavior changes from `0.6.0`.

- Spec: synced `openapi.json` and the generated type comments with the published document, which rewords the description of `feed` on `CopierMasterLive`.

## 0.6.0 (Dec 22, 2026)

The sandbox copier is gone from the API, so its methods and types are removed. Engaging the kill switch on an account with Hosted EAs has its own failure. Built from the current API document.

- Removed (breaking): `client.copiers.launchSandbox` and `client.copiers.sandboxTest`, and the types `SandboxCopierLaunch`, `CopierSandboxTest` and `CopierSandboxTestResult`. The API no longer has a sandbox copier, and the workspace's sandbox account can't be a Master or a Follower: use broker demo accounts to try a copier. The sandbox account itself still works on every account call.
- Removed (breaking): `is_sandbox` from `Copier` and `CopierSummary`, `sandbox_role` from `CopierAccount`, and `listed` from `CopierSymbolMapping`'s `source`. The API no longer sends them, and `CopierAccount`'s `sandbox` is always `false`.
- Added: the `hosted_ea_not_stopped` error code (503), from engaging an account's kill switch when its Hosted EAs couldn't be stopped first. It is retried, then throws `Unavailable`, not `AccountUnavailable`: the switch is not engaged, nothing was blocked, deleted or closed, and the EAs may still be trading. Engage it again shortly.
- Spec: synced `openapi.json` with the published document: 52 operations, without `POST /v1/copiers/sandbox` and `POST /v1/copiers/{copier}/sandbox-tests`, and removing a Follower no longer answers `409`.

## 0.5.0 (Dec 17, 2026)

Live prices over a WebSocket. No method or type is removed, and the package still has no runtime dependencies.

- Added: `acct.prices.stream(symbols, { reconnect, signal, webSocket })`, an account's price stream. It is an async iterable of `PriceEvent`s (`ConnectedEvent`, `SubscribedEvent`, `TickEvent`, `StatusEvent` and `ErrorEvent`, told apart by `type`, with the API's field names), and `subscribe`, `unsubscribe` and `set` (`[]` included) change what it watches, with a `subscribed` or `error` event as the answer. `close()`, breaking out of the loop, or aborting `signal` closes it.
- Added: reconnects. A dropped stream (`1001`, `1006`, `1012`, `4008`, a network fault, or a `503` or `504` before it opens) reconnects after 0.5 s doubling to 30 s, with jitter, starting over once a connection stays up 30 seconds; a stream moved to another host (`4010`) reconnects at once. Each reconnect asks for the symbols as last set. A long set that doesn't fit the URL's 2,048 bytes, with each name encoded to RFC 3986's unreserved characters as the gateway encodes it for the account's host, goes out with `set` once the stream opens. `reconnect: false` ends the stream with the first such failure's error instead.
- Added: the stream ends on a refusal that won't mend, throwing from the loop: `AuthenticationError` (401, or close `4001`), `NotFound` (404, or close `4004`), `RateLimited` (429: `rate_limited` or `too_many_streams`), `InvalidRequest` (400, such as `too_many_symbols`, or close `1009`) or another `APIError`. A refusal's class follows its status whatever its code or body, which the error keeps; after a close, `status` is the close code, as in the Python SDK. A close `1000` ends it without an error. Symbol names (1 to 64 bytes, no commas, control characters or spaces at either end) and the 50-symbol limit are checked before anything is sent, throwing `InvalidRequest`.
- Added: the `webSocket` client option, and the `WebSocketFactory` and `WebSocketLike` types, for a WebSocket other than the runtime's own (Node 22 and later, Bun), such as the `ws` package's. It must send the headers it is given (the key goes in `Authorization`, never in the URL) and follow no redirects.
- Added: Trade copier follower settings `copy_sl` and `copy_tp` (whether a stop loss or take profit is copied, after `reverse`) and `sl_buffer` (widens the copied stop loss, or `null` for none). `max_price_distance` can now be `null` in an answer, the price guard off, which is the new default for a Follower.
- Known limit: the runtime's WebSocket doesn't say why the stream was refused before it opened, so the client asks the same URL with a plain request, which answers a bad key, a missing account and a rate limit as they are. A refusal after those checks (the account's symbols used up, too many streams, the host unavailable) answers only `426` there: the client keeps trying with backoff and ends with an `APIError` (status 426) after 10 in a row. A custom `webSocket` can report the refusal's `status`, `body` and `headers` on its `error` event instead, or an `APIError` of its own as the event or its `error`, which the stream throws as it is.

## 0.4.0 (Dec 13, 2026)

What a close realized, flattening an account with close-all, and MT5 orders and closes that leave `type_filling` to the symbol. Built from the current API document. No method or type is removed.

- Added: `realised` on a `TradeRequest`: what the request's closing deals made, from a close, a close by, a netting account's market order or filled pending order, and `requests.get`. Its closed `kind` is `known` (with `profit`, `commission`, `swap`, `fee`, `currency` and `deals`), `pending` or `unknown` (no amounts, never 0 in their place: look the request up again), or `unrecognised` for a status added later; `status` and `raw` stay as sent. It is left out when the request closed nothing. An account handle keeps the `known` totals of the last 1000 requests it has seen final, so a slower answer for one of those that is still `pending` or `unknown` doesn't take them back. The new `RealisedOutcome` and `RealisedKind` types name it, and `toTradeRequest(item.request).realised` types the requests in a close-all's or the kill switch's answer.
- Added: `cancel_pending: true` on `positions.closeAll`, which flattens the whole account: every pending order canceled, then every position closed, then a fresh read. The answer's type, `FlattenOutcome`, always has `cancellations` (removals sent), `cancel_failed` (orders nothing was sent for) and `orders_remaining`, beside `closed`, `failed`, `remaining` and `flat`. `FlattenAccountBody` takes no `symbol`, `side` or `magic`. Left out, close-all behaves as before. The same key with the same body sends only what never reached the broker, never a rejected close or removal again and never anything opened since; a new key reads the account again.
- Added: the `filling_unavailable` error code (422): an MT5 order or close without `type_filling` whose symbol can't decide one. It throws `InvalidRequest`, never retried: nothing was sent.
- Added: the types `Realised`, `RealisedKnown`, `RealisedAwaited` and `CancelRefused` for the document's new schemas, and `CloseAll`, the overloaded type of `positions.closeAll`.
- Changed: on MT5, `type_filling` may be left out of `orders.place`, `orders.check` and `positions.close`: the symbol decides (a market order or a whole or partial close `fok`, else `ioc`, else by its execution; a pending order `return`), and `sent.type_filling` says the mode sent. A mode you name is sent as it is. The body types were already optional; the doc comments and README no longer say MT5 needs it. MT4 and cTrader are unchanged.
- Changed: placing an order or closing a position without `type_filling` reads `503 terminal_error` and `504 terminal_timeout` as refusals before anything was recorded: `terminal_error` is retried once and `terminal_timeout` like other refusals, both with the same key, then thrown with it. A call that names its mode reads no symbol, so on it `terminal_error` still ends as `OutcomeUnknown` once retries run out, as does an order's `terminal_timeout`. A close reads its position whatever the mode, so its `terminal_timeout` is retried and thrown as before. A close may also throw `NotFound` with `no_such_symbol`, with nothing sent.
- Changed: the README quickstart and key example leave `type_filling` out on every platform, and the README covers flattening an account and what a close realized.
- Spec: synced `openapi.json` with the published document: `realised` on `RequestView` (`Realised`, `RealisedKnown`, `RealisedAwaited`), `cancel_pending`, `cancellations`, `cancel_failed` and `orders_remaining` on close-all (`CancelRefused`), the close-all's optional `type_filling`, MT5's optional `type_filling` on placing and checking an order, and `filling_unavailable`, `no_such_symbol`, `terminal_error` and `terminal_timeout` on those two operations. Closing a position: MT5's optional `type_filling`, and `filling_unavailable`, `no_such_symbol` and `terminal_error` on it. Close-all and the kill switch: on MT5 a close whose symbol can't decide goes with `return`.

## 0.3.1 (Dec 13, 2026)

Built from the current API document, which adds two Trade copier response fields. No method changes from `0.3.0`.

- Added: `failed` on a copier's `last_24h` counts (copies that failed), and `open_copies` on a follower's live state (copies its host holds open, or `null` while unknown).
- Added: README links to the website, interactive API demo, SDK documentation and free MT5 sandbox.

## 0.3.0 (Dec 12, 2026)

cTrader accounts, the Trade copier and webhooks. The client now covers all 54 operations of the API document: 21 account calls, 20 Trade copier calls and 13 webhook calls.

- Added: `client.copiers`, the workspace's Trade copier: `list`, `get`, `create`, `update`, `delete`, `preview`, `launchSandbox`, `engageKillSwitch`, `liftKillSwitch`, `addFollower`, `changeFollower`, `removeFollower`, `followerSymbols`, `putFollowerSymbols`, `rescanFollowerSymbols`, `status`, `sandboxTest`, `traces`, `trace` and `scorecard`. Answers are the API's JSON as it is: `list()` answers `{ copiers }`, and `traces` a page with `next`.
- Added: `client.webhooks`, the workspace's outbound webhooks: `list`, `get`, `create`, `update`, `delete`, `rotateSecret`, `pause`, `resume`, `test`, `deliveries`, `delivery`, `replayDelivery` and `retryDelivery`. `list()` answers `{ webhooks }`, and `deliveries` a page with `next`. No answer carries a signing secret, only `secret_hint`.
- Added: cTrader accounts. `platform` can be `"ctrader"`, and the `not_supported_on_ctrader` error code (422) throws `InvalidRequest`, never retried: nothing was sent. A trade's `result` can carry `ctrader_error`, `ctrader_error_text`, and on cTrader a pending order's, modify's or set stops' `sl` and `tp`.
- Added: `RateLimited`, for `429 rate_limited` from the gateway or from an account's read limits, with `retryAfter` in seconds. Nothing was sent.
- Added: `Conflict`, for a copier or webhook call's `409` (`conflict`, `too_many_webhooks`, `endpoint_paused`, `not_retrying`, `not_replayable`), and `InvalidRequest.fieldErrors`, each field's messages from a copier's `422 invalid`. Their `not_found` throws `NotFound`, and their `503`s (`host_unavailable`, `control_unavailable`, `not_ready`) throw `Unavailable`.
- Changed: a copier call's attempt may take 95 seconds by default (the gateway gives it up to 90), where other calls keep 40. A `timeoutMs` you set, on the client or the call, replaces both defaults.
- Changed: a `429 rate_limited` with a `Retry-After` is retried on every account call (reads, order checks, the kill switch and trade calls) and on the copier and webhook reads, waiting what `Retry-After` says; without one it throws `RateLimited` at once. A copier or webhook change is never retried.
- Changed: the copier and webhook changes (every call but their `GET`s) are never retried, whatever `maxRetries` says: they carry no idempotency key, so a lost answer (`APIConnectionError`, or `Unavailable` for `503 control_unavailable`) may have made the change. Their reads retry like the account reads.
- Changed: the README covers cTrader, lists every call, and adds Trade copier and webhook sections with examples that use only the sandbox copier and reads. Its quickstart leaves `type_filling` out on cTrader as on MT4, runs only on a demo hedging account, and closes only the position its order opened: the one whose ticket is `result.position` (on MT5 and MT4, the order's ticket when the result gives none), where it used to close every EURUSD position with its magic number.
- Spec: synced `openapi.json` with the published document: the Trade copier (`/v1/copiers`) and webhook (`/v1/webhooks`) operations, cTrader accounts (`ctrader` in `Platform`, and `x-platform-note` on the fields where cTrader differs), the `not_supported_on_ctrader` and `rate_limited` error codes, and `429` on every account call.

## 0.2.0 (Dec 8, 2026)

MetaTrader 4 support: Brokersocket hosts MT4 accounts beside MT5 ones, and this client calls both with the same methods. Built from the API document that covers MT4 and MT5 accounts.

- Added: MT4 accounts. `acct.get()` answers `platform` (`"mt5"` or `"mt4"`), and the new `Platform` type names it. The README's quickstart and key examples read it and work on both.
- Added: the `not_supported_on_mt4` error code (422), for something only MT5 does on an MT4 account (`orders.check`, a stop-limit order or price, a `day` or `specified_day` expiry). It throws `InvalidRequest`, like `invalid_request` and `magic_reserved`, and is never retried: nothing was sent.
- Added: MT4's fields in answers: a trade result's `mt4_error`, `mt4_error_text` and `remainder_ticket` (the ticket of a position's rest after a partial close), and a symbol's `swap_long`, `swap_short` and `trade_allowed`.
- Changed: `type_filling` is optional in `orders.place` (and `orders.check`) and `positions.close` bodies. MT5 accounts still need it; MT4 accounts ignore it, and a body sent without it has none.
- Spec: synced `openapi.json` with the published document. MT4 notes on fields and operations (`x-platforms`, `x-platform-note`), MT4 limits on `magic`, `deviation` and tickets (2147483647, with `magic` 2000000000 and above reserved), and MT4's ticket numbering in deal history (closing deals at the ticket + 4294967296).
- Fixed: `account(id)`'s doc comment and the README examples use the account id format the API has (`acc_` and 32 hex characters).

## 0.1.2 (Dec 7, 2026)

- Added MetaTrader 5 / MT5 search keywords and updated package metadata and support contact. No code or API changes from `0.1.1`.

## 0.1.1 (Dec 7, 2026)

- Re-published through GitHub Actions trusted publishing with npm provenance attestation. No code or API changes from `0.1.0`.

## 0.1.0 (Dec 7, 2026)

The first release. Versions stay 0.x for now, so a minor release may still change the API.

- `Brokersocket`, the client, and `client.account(id)`, a handle for one account. The key comes from `BROKERSOCKET_API_KEY` unless you pass `apiKey`.
- Every REST call: the account, positions (list, close, close by, close all and set stops), pending orders (list, place, check, modify and cancel), recorded requests (`get` and `wait`), deal and order history, symbols (list, get, tick and bars), and the kill switch.
- The trade calls and `positions.closeAll` send an `Idempotency-Key`, the same one on every retry, and return recorded requests for every answer that is one, rejections included. `closeAll` returns its outcome JSON on 200, and shares the trade calls' failure path: an outcome that may have been sent ends as `OutcomeUnknown` with the key.
- Types for every answer and request body, generated from the committed OpenAPI document. Enums in answers are open, so a value the API adds later still type-checks.
- An error class for every error code the API has, and retries for the answers worth another try.
