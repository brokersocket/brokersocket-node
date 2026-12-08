# brokersocket

TypeScript client for the Brokersocket API: REST access to MetaTrader 4 and MetaTrader 5 (MT4 and MT5) accounts hosted by Brokersocket.

> Versions are 0.x for now: until 1.0, a minor release may change this package's API. [CHANGELOG.md](CHANGELOG.md) says what each one changes.

## Why

Brokersocket runs each MT4 or MT5 terminal for you and gives it an API, so your code runs anywhere Node runs.

|           | MetaQuotes' MetaTrader5 package (Python)                                                    | brokersocket                                              |
| --------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Platforms | MT5 only                                                                                    | MT5 and MT4, with the same calls                          |
| Runs on   | Windows only (its wheels on PyPI are all `win_amd64`, version 5.0.6231, checked 8 Dec 2026) | Linux, macOS, Windows, any server runtime                 |
| Needs     | An MT5 terminal running on the same machine                                                 | A Brokersocket account; the MT4 or MT5 terminal is hosted |

- One install, no runtime dependencies (it uses the built-in `fetch`).
- Typed answers, generated from the API's own OpenAPI document.
- Retries that are safe: the client knows which answers are worth another try.

## Install

```bash
npm install brokersocket
```

Node 22 or later. ESM only, with type declarations.

## Quickstart

Make your workspace's key on the dashboard's **API key** page, and keep it on your server:

```bash
export BROKERSOCKET_API_KEY=bsk_...
```

Then read the account, place an order on a demo account, handle its outcome, and close what it opened. It works on MT5 and MT4 accounts alike. A symbol allows only some volumes, and on MT5 only some filling modes, and the trade server rejects an order with any other (`10014`, `10030`), so the order takes them from the symbol. MT4 has no filling modes (its symbols list none), so on an MT4 account the order leaves `type_filling` out. The order also carries a `magic` number of your own, so the script closes only its own positions:

```ts
import { Brokersocket } from "brokersocket";

const client = new Brokersocket(); // reads BROKERSOCKET_API_KEY
const acct = client.account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

const account = await acct.get();
console.log(account.platform, account.status, account.balance, account.currency);

// A volume this symbol allows, and on MT5 a filling mode it allows: a market order can use fok or
// ioc (boc is for limit orders only). MT4 has no filling modes, so type_filling is left out there.
const eurusd = await acct.symbols.get("EURUSD");
let fill: { type_filling?: "fok" | "ioc" } = {};
if (account.platform === "mt5") {
  const filling = (["fok", "ioc"] as const).find((mode) => eurusd.filling_modes.includes(mode));
  if (!filling) throw new Error("EURUSD allows neither fok nor ioc, the filling modes a market order can use");
  fill = { type_filling: filling };
}

const MAGIC = 4021; // this script's own number, kept on its orders, deals and positions

let order = await acct.orders.place({
  symbol: "EURUSD",
  type: "buy",
  volume: eurusd.volume_min,
  magic: MAGIC,
  ...fill,
});
if (order.kind === "pending" || order.kind === "unknown") order = await acct.requests.wait(order.id);

switch (order.kind) {
  case "completed":
  case "partial":
  case "placed":
    // The trade server took the request. That alone doesn't mean filled: a fill has a deal (result.deal isn't 0);
    // a pending order placed has its order and deal 0, whether the state is placed or completed.
    if (order.result.deal === 0) {
      console.log("placed, not filled: order", order.result.order);
      break;
    }
    console.log("filled: deal", order.result.deal);
    // Close the position this order opened: on this symbol, with this script's magic number.
    for (const position of await acct.positions.list()) {
      if (position.symbol !== "EURUSD" || position.magic !== MAGIC) continue;
      const close = await acct.positions.close(position.ticket, { volume: position.volume, ...fill });
      console.log("close", position.ticket, close.state);
    }
    break;
  case "rejected":
    console.log("rejected:", order.result.retcode_name);
    break;
  case "not_sent":
  case "not_executed":
    console.log("not executed:", order.message);
    break;
  case "executed":
    console.log("executed, as settled by an owner or admin:", order.message);
    break;
  default:
    // Still pending or unknown after the wait, or a state this version doesn't know: it may have
    // executed, so read positions and history before trading again.
    console.log("outcome not known yet:", order.state);
}
```

Every call is for one account, so the client gives you a handle per account. Field names are the API's own (`type_filling`, `price_open`), as in the [API reference](https://docs.brokersocket.com).

## MT4 and MT5

An MT4 account takes the same calls, with the same request and answer shapes: MT5's field names, on MT4 too. `acct.get()` says which an account is, in `platform` (`"mt5"` or `"mt4"`). Where MT4 differs:

- `type_filling` is optional and ignored: MT4 has no filling mode in a trade request, and `symbols.get(name)` answers `filling_modes: []`. On MT5 it is required on `orders.place` and `positions.close`.
- MT5 only: `orders.check`, the `buy_stop_limit` and `sell_stop_limit` order types (and `stoplimit`), and a `type_time` of `day` or `specified_day`. On an MT4 account they throw `InvalidRequest` with the code `not_supported_on_mt4`, and nothing is sent.
- `magic`, `deviation` and tickets are at most 2147483647. A `magic` from 2000000000 to 2147483647 is reserved for Brokersocket's own orders and throws `InvalidRequest` with the code `magic_reserved`.
- A trade's `result` also carries MT4's own error, `mt4_error` (0 on success) and `mt4_error_text`, beside the MT5 `retcode` it maps to. After a partial close, MT4 gives the rest of the position a new ticket: `result.remainder_ticket` is that ticket (0 when nothing remains), so use it for the position from then on.
- In deal history, a closing (`out` or `out_by`) deal's `ticket` and `order` are MT4's ticket + 4294967296; an opening deal keeps MT4's own ticket, and `position` is the root ticket of the position's chain.
- A symbol also has `swap_long`, `swap_short` and `trade_allowed` (false on a quote-only symbol).

## Every call

| Call                                                                                                                                                                                                                                                      | Method                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [The account](https://docs.brokersocket.com/api/account)                                                                                                                                                                                                  | `acct.get()`                                                                                                                                                                                             |
| [Positions](https://docs.brokersocket.com/api/positions)                                                                                                                                                                                                  | `acct.positions.list()`                                                                                                                                                                                  |
| [Close a position](https://docs.brokersocket.com/api/close-a-position), [close by](https://docs.brokersocket.com/api/close-by), close all, [set stops](https://docs.brokersocket.com/api/set-stops)                                                       | `acct.positions.close(ticket, { volume, type_filling })`, `acct.positions.closeBy(ticket, { position_by })`, `acct.positions.closeAll({ symbol, side })`, `acct.positions.setLevels(ticket, { sl, tp })` |
| [Pending orders](https://docs.brokersocket.com/api/pending-orders)                                                                                                                                                                                        | `acct.orders.list()`                                                                                                                                                                                     |
| [Place](https://docs.brokersocket.com/api/place-an-order), [check](https://docs.brokersocket.com/api/check-an-order), [modify](https://docs.brokersocket.com/api/modify-an-order) or [cancel](https://docs.brokersocket.com/api/cancel-an-order) an order | `acct.orders.place(order)`, `acct.orders.check(order)` (MT5 only), `acct.orders.modify(ticket, changes)`, `acct.orders.cancel(ticket)`                                                                   |
| [Look up a request](https://docs.brokersocket.com/api/look-up-a-request)                                                                                                                                                                                  | `acct.requests.get(id)`, and `acct.requests.wait(id)` until it is final                                                                                                                                  |
| [Deal and order history](https://docs.brokersocket.com/api/history)                                                                                                                                                                                       | `acct.history.deals({ from, to })`, `acct.history.orders({ from, to })`                                                                                                                                  |
| [Symbols and prices](https://docs.brokersocket.com/api/symbols)                                                                                                                                                                                           | `acct.symbols.list()`, `acct.symbols.get(name)`, `acct.symbols.tick(name)`, `acct.symbols.bars(name, { timeframe, count })`                                                                              |
| [Kill switch](https://docs.brokersocket.com/api/kill-switch)                                                                                                                                                                                              | `acct.killSwitch.get()`, `acct.killSwitch.engage({ deviation })`, `acct.killSwitch.lift()`                                                                                                               |

`positions.closeAll(body)` closes every open position that matches the body's filters (all of them with no body). Each close is recorded under the key and the position's ticket, so sending the same `idempotencyKey` again never sends a second close for a position: the recorded close comes back instead. It goes through the trade calls' failure path: when an attempt may have reached the host and the retries run out, it throws `OutcomeUnknown` with the key, and retrying with that key is safe. `symbols.bars(name, query)` reads price bars (candles) from the terminal's history, oldest first, with a `Timeframe` such as `"H1"` and an optional `count`, `from` and `to`:

```ts
import { Brokersocket } from "brokersocket";

const acct = new Brokersocket().account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

const bars = await acct.symbols.bars("EURUSD", { timeframe: "H1", count: 2 });
console.log(bars.length, "bars, last close", bars.at(-1)?.close);

const outcome = await acct.positions.closeAll({ symbol: "EURUSD" });
console.log(outcome.message, outcome.closed.length, "closed,", outcome.remaining, "remaining");
```

History ranges are the broker's server time in whole seconds, both ends included, not UTC: build them from the account's `server_time`, never from your own clock:

```ts
import { Brokersocket } from "brokersocket";

const acct = new Brokersocket().account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

const { server_time } = await acct.get(); // the broker's server time, in seconds
if (typeof server_time !== "number") throw new Error("The terminal hasn't reported its server time yet");
const deals = await acct.history.deals({ from: server_time - 86_400, to: server_time });
console.log(deals.length, "deals in the last day");
```

Every call takes an options object last: `{ signal, timeoutMs, maxRetries }`, and the trade calls and `positions.closeAll` also `idempotencyKey`.

## Order outcomes

A trade call returns a `TradeRequest` for every answer that is a recorded request, whatever its state, rejections included. `kind` is the state, closed so that a `switch` on it narrows `result`; `state` is the API's own string. See [request ids](https://docs.brokersocket.com/accounts#request-ids) and [errors](https://docs.brokersocket.com/errors).

| `kind`         | Meaning                                                                                                     | `result`                                                    |
| -------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `completed`    | The trade server completed the request: an order filled, a pending order placed, or a change or cancel made | The answer: `retcode`, `order`, `deal`                      |
| `placed`       | The trade server placed it, such as a pending order. Not filled                                             | The answer, with `order` set and `deal` 0                   |
| `partial`      | The trade server filled part of it. Final for that request                                                  | The answer, with the `deal`                                 |
| `rejected`     | The trade server rejected it. Final: change it and send it again (a new call, a new key)                    | The answer: `retcode_name` says why, and on MT4 `mt4_error` |
| `pending`      | No answer from the trade server within 5 s. Never sent again: `requests.wait(id)`                           | `null`                                                      |
| `unknown`      | No answer within 130 s. It may have executed: check positions and history                                   | `null`                                                      |
| `not_sent`     | The terminal didn't send it. Call again to send it                                                          | `{ error, message }`                                        |
| `not_executed` | Was unknown, settled as never executed (`settlement` says by whom)                                          | `{ error, message }`, or who settled it                     |
| `executed`     | Was unknown, settled as executed by an owner or admin                                                       | Who settled it, and why                                     |
| `unrecognised` | A state this version doesn't know yet: read `state`                                                         | as sent                                                     |

`completed` doesn't mean filled. To tell a fill, read `result.deal`: it isn't 0 when an order filled (and its `sent.action` is `"deal"`). A pending order that the trade server accepted has `result.order` set and `deal` 0, whether it comes back `placed` or `completed`; so does a modify or a cancel.

`isAccepted(request)`, `isFinal(request)` and `isOutstanding(request)` answer the common questions, and `throwForState(request)` throws `TradeNotAccepted` for `rejected`, `not_sent` and `not_executed`, if you would rather have exceptions.

`requests.wait(id, { timeoutMs })` looks the request up until it is final or the timeout passes (30 s by default), then returns it as it stands. It never throws for "still pending", and it sends nothing but lookups.

## Retries and idempotency keys

Every trade call sends an `Idempotency-Key`, and every retry inside the call sends the same one, so a trade is never sent twice. Calling the method again is a new trade, with a new key.

When an attempt may have reached the account's host and no recorded request comes back (the connection dropped, `503 engine_unavailable`, `504 engine_timeout`), the call retries with the same key: that returns the request if the host recorded it, and sends it if it never arrived. If the retries run out, it throws `OutcomeUnknown`, with the key on it. The trade may or may not have been sent: call again with `idempotencyKey: error.idempotencyKey` (it returns the request, or sends the trade), or read positions and history first. Once an attempt may have been sent, the call never reports that nothing was sent.

To survive a crash or a cancelled call, make the key yourself and save it before sending:

```ts
import { newKey, OutcomeUnknown, Brokersocket } from "brokersocket";

const acct = new Brokersocket().account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

// A volume the symbol allows, and on MT5 a filling mode it allows (fok or ioc for a market order).
// MT4 has no filling modes: leave type_filling out there.
const { platform } = await acct.get();
const eurusd = await acct.symbols.get("EURUSD");
const filling = (["fok", "ioc"] as const).find((mode) => eurusd.filling_modes.includes(mode));
if (platform === "mt5" && !filling) throw new Error("EURUSD allows neither fok nor ioc");
const buy = {
  symbol: "EURUSD",
  type: "buy",
  volume: eurusd.volume_min,
  ...(platform === "mt5" && filling ? { type_filling: filling } : {}),
} as const;

const key = newKey();
// Save the key, with the order it is for, before sending (a database row, a file).
try {
  const order = await acct.orders.place(buy, { idempotencyKey: key });
  console.log(order.state);
} catch (error) {
  if (!(error instanceof OutcomeUnknown)) throw error;
  // Later, or after a restart: the same call with the same key returns the recorded request.
  const order = await acct.orders.place(buy, { idempotencyKey: key });
  console.log(order.state);
}
```

A key matches the first request made with it, whatever the body: never build keys from the order (such as `"buy-eurusd"`), and never reuse one for a different trade. A key protects its request for 7 days after the outcome is known.

## Errors and retries

When a call can't give you its answer, it throws a `BrokersocketError`. Every `BrokersocketError` a trade call throws carries the `idempotencyKey` it sent. Two things a trade call can throw are not `BrokersocketError`s: a `TypeError` for a bad argument (a malformed key or ticket), raised before anything is sent, which has no key; and your own `AbortSignal`'s reason, passed through as it is, which isn't guaranteed to carry it (a string or a frozen object can't). A cancelled trade may still have been sent, so for a call you may cancel, make the key with `newKey()` and save it first.

| Error                                                       | When                                                                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OutcomeUnknown`                                            | A trade may have been sent and no recorded request came back: see [retries and idempotency keys](#retries-and-idempotency-keys)                         |
| `APIConnectionError`, `APITimeoutError`                     | The network failed, or an attempt took longer than `timeoutMs`. If an answer broke off part way, `status` and `raw` keep what arrived                   |
| `AuthenticationError`                                       | 401: the key is missing, wrong, or was rolled                                                                                                           |
| `NotFound`                                                  | 404: no such account, order, position, request or symbol                                                                                                |
| `InvalidRequest`, `RangeTooLarge`                           | 400, 415 or 422: fix the call, such as `not_supported_on_mt4` for something only MT5 does. Nothing was sent                                             |
| `SymbolBusy`                                                | 409: an earlier request on the symbol has no outcome yet. `blocking` lists them; `retryAfter` is null when one is `unknown`. Nothing was sent           |
| `KillSwitchEngaged`, `BillingHold`                          | 423: new exposure is refused. Nothing was sent                                                                                                          |
| `AccountUnavailable`                                        | 503: the account's terminal isn't connected, is restarting, or needs a restart. On engaging the kill switch, `killSwitch` shows it engaged all the same |
| `Unavailable`                                               | 503 `engine_unavailable` or 504 `engine_timeout` on a call that is safe to repeat, after the retries                                                    |
| `EngineBusy`, `TerminalTimeout`, `TerminalError`, `NoPrice` | The host or the terminal couldn't answer                                                                                                                |
| `HistorySyncing`                                            | 503 `history_syncing`: the terminal is still loading the symbol's history. Ask again after `Retry-After`                                                |
| `APIError`                                                  | Any other refusal: `status`, `code`, `body` and `raw` say what came back                                                                                |
| `TradeNotAccepted`                                          | Only from `throwForState(request)`, for a request that was rejected, not sent or not executed                                                           |

```ts
import { AccountUnavailable, Brokersocket } from "brokersocket";

const acct = new Brokersocket().account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

try {
  console.log(await acct.positions.list());
} catch (error) {
  if (error instanceof AccountUnavailable) console.log("The terminal isn't running:", error.code);
  else throw error;
}
```

The client retries what is worth retrying, twice by default, and starts no new attempt 60 seconds after the first: a lost connection, `503 engine_unavailable`, `504 engine_timeout`, `503 engine_busy`, `504 terminal_timeout`, and `409 symbol_busy` or `503 history_syncing` with a `Retry-After`, waiting 0.5 s and then 1 s (with jitter) between attempts, or what `Retry-After` says. It never retries a refusal that won't change, such as a 401 or a 404, and never retries a recorded request: a `rejected` or `not_sent` one is returned. See [Errors and retcodes](https://docs.brokersocket.com/errors) for every code.

| Option            | Default                        |                                                                                                                                                         |
| ----------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiKey`          | `BROKERSOCKET_API_KEY`         | Never logged and never in an error message                                                                                                              |
| `timeoutMs`       | `40000`                        | Per attempt. The API itself waits up to 30 s for the account's host                                                                                     |
| `maxRetries`      | `2`                            | `0` turns retries off                                                                                                                                   |
| `retryDeadlineMs` | `60000`                        | No new attempt starts this long after the first                                                                                                         |
| `baseUrl`         | `https://api.brokersocket.com` | For a mock server in your own tests                                                                                                                     |
| `fetch`           | the runtime's `fetch`          | A custom one must make one attempt per call and follow no redirects. Its failures count as possibly sent unless it marks them with `markNotSent(error)` |

Cancel a call with an `AbortSignal`: the call throws the signal's reason as it is, and sends nothing more. A trade that was already written may still execute, so for a call you may cancel, make and save the key first, as above.

## Runtimes

| Runtime            | REST          |
| ------------------ | ------------- |
| Node 22 and later  | yes           |
| Bun                | yes           |
| Deno 2.5 and later | yes           |
| Cloudflare Workers | yes           |
| Browsers           | no, by design |

The client refuses to start in a browser: the API doesn't answer browsers' cross-origin requests, and an API key in a web page would leak. Call the API from your server.

## Links

- [Quickstart](https://docs.brokersocket.com/quickstart), [API reference](https://docs.brokersocket.com), [Errors and retcodes](https://docs.brokersocket.com/errors)
- [Examples](https://github.com/brokersocket/brokersocket-examples)
- [The MCP server](https://github.com/brokersocket/brokersocket-mcp)

## Versioning

Versions follow [semver](https://semver.org) and stay below 1.0 for now, so a minor version may change the API. [CHANGELOG.md](CHANGELOG.md) lists every change and the API document each release was built from.

## Support

Report SDK bugs in [this repository's issues](https://github.com/brokersocket/brokersocket-node/issues). For your account, billing or a trade, write to support@brokersocket.com. Security issues: see [SECURITY.md](SECURITY.md).

## Licence

MIT. See [LICENSE](LICENSE).

MetaTrader is a trademark of MetaQuotes Ltd. Brokersocket is not affiliated with MetaQuotes.
