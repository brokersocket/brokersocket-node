# brokersocket

[Website](https://brokersocket.com) · [Try the API](https://brokersocket.com/metatrader-rest-api) · [Documentation](https://docs.brokersocket.com/sdks) · [Free sandbox](https://app.brokersocket.com/register)

TypeScript client for the Brokersocket API: REST access to MetaTrader 5, MetaTrader 4 and cTrader accounts hosted by Brokersocket, the Trade copier between them, webhooks and automation rules.

> Versions are 0.x for now: until 1.0, a minor release may change this package's API. [CHANGELOG.md](CHANGELOG.md) says what each one changes.

## Why

Brokersocket runs each MT5 or MT4 terminal, or cTrader connection, for you and gives it an API, so your code runs anywhere Node runs.

|           | MetaQuotes' MetaTrader5 package (Python)                                                    | brokersocket                                                         |
| --------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Platforms | MT5 only                                                                                    | MT5, MT4 and cTrader, with the same calls                            |
| Runs on   | Windows only (its wheels on PyPI are all `win_amd64`, version 5.0.6231, checked 8 Dec 2026) | Linux, macOS, Windows, any server runtime                            |
| Needs     | An MT5 terminal running on the same machine                                                 | A Brokersocket account; the terminal or cTrader connection is hosted |

- One install, no runtime dependencies (it uses the built-in `fetch` and `WebSocket`).
- Every call in the API document: 21 account calls, 18 Trade copier calls, 13 webhook calls and 13 rules calls.
- Live prices over a WebSocket that reconnects on its own and keeps the symbols you asked for.
- Typed answers, generated from the API's own OpenAPI document.
- Retries that are safe: the client knows which answers are worth another try, and never repeats a change to a copier, a webhook or a rule.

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

Then read the account, place an order, handle its outcome, and close what it opened. It works on MT5, MT4 and cTrader accounts alike. A symbol allows only some volumes, and the trade server rejects an order with any other (`10014`), so the order takes its volume from the symbol. It leaves `type_filling` out: on MT5 the symbol decides the filling mode, MT4 has none, and cTrader fills a market order `ioc`. Try it on a demo account, and a hedging one: on a netting account an order adds to the symbol's existing position, and closing that would close more than the script opened. The script refuses any other account, and closes only the position its own order opened, found by its ticket:

```ts
import { Brokersocket } from "brokersocket";

const client = new Brokersocket(); // reads BROKERSOCKET_API_KEY
const acct = client.account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

const account = await acct.get();
console.log(account.platform, account.status, account.balance, account.currency);
if (account.trade_mode !== "demo" || account.margin_mode !== "hedging") {
  throw new Error(`Not a demo hedging account: ${account.trade_mode}, ${account.margin_mode}`);
}

// A volume this symbol allows. No type_filling: on MT5 the symbol decides, and sent.type_filling
// says the mode sent.
const eurusd = await acct.symbols.get("EURUSD");

let order = await acct.orders.place({ symbol: "EURUSD", type: "buy", volume: eurusd.volume_min });
if (order.kind === "pending" || order.kind === "unknown") order = await acct.requests.wait(order.id);

switch (order.kind) {
  case "completed":
  case "partial":
  case "placed": {
    // The trade server took the request. That alone doesn't mean filled: a fill has a deal (result.deal isn't 0);
    // a pending order placed has its order and deal 0, whether the state is placed or completed.
    if (order.result.deal === 0) {
      console.log("placed, not filled: order", order.result.order);
      break;
    }
    console.log("filled: deal", order.result.deal, "filling", order.sent.type_filling);
    // The position this order opened: cTrader gives its ticket in result.position, and on MT5 and
    // MT4 a hedging position takes the ticket of the order that opened it.
    let opened = order.result.position;
    if (!opened && account.platform !== "ctrader") opened = order.result.order;
    const position = (await acct.positions.list()).find((p) => p.ticket === opened);
    if (!position) {
      console.log("no open position from this order: read positions before closing anything");
      break;
    }
    const close = await acct.positions.close(position.ticket, { volume: position.volume });
    console.log("close", position.ticket, close.state, "realised", close.realised?.kind);
    break;
  }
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

## MT5, MT4 and cTrader

MT4 and cTrader accounts take the same calls as MT5 ones, with the same request and answer shapes: MT5's field names, on every platform. `acct.get()` says which an account is, in `platform` (`"mt5"`, `"mt4"` or `"ctrader"`), and the platform never changes once the account exists. On MT5 and cTrader a `magic` from 0 to 2^52 - 1 is yours; from 2^52 to 2^53 - 1 is reserved for Brokersocket's own orders and throws `InvalidRequest` with the code `magic_reserved`.

On MT5, `type_filling` may be left out of `orders.place`, `orders.check` and `positions.close`: the order's symbol decides. A market order, and a close of a whole position or of part of one, sends `fok` if the symbol allows it, else `ioc` if it allows that, else `fok` under instant or request execution and `return` under exchange execution; a pending order sends `return`. The answer's `sent.type_filling` is the mode sent (or, for a check, checked). A mode you name is sent as it is, with no symbol read (a close still reads the account to find its position). When the symbol can't decide (its details can't be read, or a market order or close under market execution allows neither `fok` nor `ioc`), the call throws `InvalidRequest` with the code `filling_unavailable` and nothing is sent: name `type_filling`. A symbol the broker doesn't have throws `NotFound` with the code `no_such_symbol`. `positions.closeAll` and the kill switch pick each close's mode the same way, but never refuse: where the symbol can't decide, they send `return`.

Leaving the mode out of `orders.place` or `positions.close` also changes what `503 terminal_error` and `504 terminal_timeout` mean on it: a read failed before anything was recorded, so the call retries with the same key and then throws `TerminalError` or `TerminalTimeout`. A call that names its mode reads no symbol, so on it `terminal_error` may follow a send and ends as `OutcomeUnknown` once the retries run out, as does `terminal_timeout` on an order. A close's `terminal_timeout` is from reading its position, so it is retried and thrown as `TerminalTimeout` either way.

Where MT4 differs:

- `type_filling` is optional and ignored: MT4 has no filling mode in a trade request, and `symbols.get(name)` answers `filling_modes: []`.
- MT5 only: `orders.check`, the `buy_stop_limit` and `sell_stop_limit` order types (and `stoplimit`), and a `type_time` of `day` or `specified_day`. On an MT4 account they throw `InvalidRequest` with the code `not_supported_on_mt4`, and nothing is sent.
- `magic`, `deviation` and tickets are at most 2147483647. A `magic` from 2000000000 to 2147483647 is reserved for Brokersocket's own orders and throws `InvalidRequest` with the code `magic_reserved`.
- A trade's `result` also carries MT4's own error, `mt4_error` (0 on success) and `mt4_error_text`, beside the MT5 `retcode` it maps to. After a partial close, MT4 gives the rest of the position a new ticket: `result.remainder_ticket` is that ticket (0 when nothing remains), so use it for the position from then on.
- In deal history, a closing (`out` or `out_by`) deal's `ticket` and `order` are MT4's ticket + 4294967296; an opening deal keeps MT4's own ticket, and `position` is the root ticket of the position's chain.
- A symbol also has `swap_long`, `swap_short` and `trade_allowed` (false on a quote-only symbol).

Where cTrader differs (you connect cTrader accounts with your cTrader ID in the dashboard; Brokersocket never sees the password):

- Not on cTrader: `orders.check`, `positions.closeBy`, the stop-limit order types (and `stoplimit`), a `type_time` of `day` or `specified_day`, and `type_filling` `fok`, `return` or `boc` on a market order. They throw `InvalidRequest` with the code `not_supported_on_ctrader`, and nothing is sent.
- `type_filling` is optional and `ioc` when left out; a symbol's `filling_modes` lists only `ioc`. A pending order ignores it.
- `volume` must be a whole multiple of the symbol's `volume_step`, within `volume_min` and `volume_max`; any other is a `rejected` request with retcode `10014`, and nothing reaches the broker.
- `sl` and `tp` on a market order are set with the order, at the same distance from the fill as from the price asked for. The result carries no levels: read them from `positions.list()`. A pending order's, a modify's and a set stops' `result` has `sl` and `tp` (0 for none).
- A refused trade's `result` also carries cTrader's own error, `ctrader_error` (such as `MARKET_CLOSED`) and `ctrader_error_text`, beside the MT5 `retcode` it maps to.
- Times are UTC: `server_time`, `time_msc`, history ranges and a pending order's `expiration`. History is read in windows of up to a week, and a range too long for one answer throws `RangeTooLarge`.

See [MT4 accounts](https://docs.brokersocket.com/mt4) and [cTrader accounts](https://docs.brokersocket.com/ctrader) for the rest.

## Every call

The client covers all 65 operations of the [API document](https://docs.brokersocket.com/openapi.json): the account calls on a handle from `client.account(id)`, and the workspace's Trade copier, webhooks and automation rules on `client.copiers`, `client.webhooks` and `client.rules`.

### Accounts

| Call                                                                                                                                                                                                                                                      | Method                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [The account](https://docs.brokersocket.com/api/account)                                                                                                                                                                                                  | `acct.get()`                                                                                                                                                                                                             |
| [Positions](https://docs.brokersocket.com/api/positions)                                                                                                                                                                                                  | `acct.positions.list()`                                                                                                                                                                                                  |
| [Close a position](https://docs.brokersocket.com/api/close-a-position), [close by](https://docs.brokersocket.com/api/close-by), close all, [set stops](https://docs.brokersocket.com/api/set-stops)                                                       | `acct.positions.close(ticket, { volume })`, `acct.positions.closeBy(ticket, { position_by })` (not on cTrader), `acct.positions.closeAll({ symbol, side })` (or flatten), `acct.positions.setLevels(ticket, { sl, tp })` |
| [Pending orders](https://docs.brokersocket.com/api/pending-orders)                                                                                                                                                                                        | `acct.orders.list()`                                                                                                                                                                                                     |
| [Place](https://docs.brokersocket.com/api/place-an-order), [check](https://docs.brokersocket.com/api/check-an-order), [modify](https://docs.brokersocket.com/api/modify-an-order) or [cancel](https://docs.brokersocket.com/api/cancel-an-order) an order | `acct.orders.place(order)`, `acct.orders.check(order)` (MT5 only), `acct.orders.modify(ticket, changes)`, `acct.orders.cancel(ticket)`                                                                                   |
| [Look up a request](https://docs.brokersocket.com/api/look-up-a-request)                                                                                                                                                                                  | `acct.requests.get(id)`, and `acct.requests.wait(id)` until it is final                                                                                                                                                  |
| [Deal and order history](https://docs.brokersocket.com/api/history)                                                                                                                                                                                       | `acct.history.deals({ from, to })`, `acct.history.orders({ from, to })`                                                                                                                                                  |
| [Symbols and prices](https://docs.brokersocket.com/api/symbols)                                                                                                                                                                                           | `acct.symbols.list()`, `acct.symbols.get(name)`, `acct.symbols.tick(name)`, `acct.symbols.bars(name, { timeframe, count })`                                                                                              |
| [Kill switch](https://docs.brokersocket.com/api/kill-switch)                                                                                                                                                                                              | `acct.killSwitch.get()`, `acct.killSwitch.engage({ deviation })`, `acct.killSwitch.lift()`                                                                                                                               |

### Trade copier

A copier's id is `cp_...`; a Follower's own id is `cf_...`, from the copier's `followers` (not its account id).

| Call                                                                                                                                                          | Method                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [List, make, read, change or delete copiers](https://docs.brokersocket.com/api/copiers)                                                                       | `client.copiers.list()`, `client.copiers.create(body)`, `client.copiers.get(id)`, `client.copiers.update(id, { name, status })`, `client.copiers.delete(id)`                                                                                 |
| [A copier's live status](https://docs.brokersocket.com/api/copiers#copier_status)                                                                             | `client.copiers.status(id)`                                                                                                                                                                                                                  |
| [Followers](https://docs.brokersocket.com/api/copier-followers)                                                                                               | `client.copiers.addFollower(id, { account, settings })`, `client.copiers.changeFollower(id, follower, { settings, enabled, resume })`, `client.copiers.removeFollower(id, follower)`                                                         |
| [A Follower's symbols](https://docs.brokersocket.com/api/copier-symbols), [preview the lots](https://docs.brokersocket.com/api/copier-symbols#preview_copier) | `client.copiers.followerSymbols(id, follower)`, `client.copiers.putFollowerSymbols(id, follower, { mappings })`, `client.copiers.rescanFollowerSymbols(id, follower)`, `client.copiers.preview({ master, follower, mode, value, max_lots })` |
| [The copier's kill switch](https://docs.brokersocket.com/api/copier-kill-switch)                                                                              | `client.copiers.engageKillSwitch(id)`, `client.copiers.liftKillSwitch(id)`                                                                                                                                                                   |
| [Copy trace and scorecard](https://docs.brokersocket.com/api/copy-trace)                                                                                      | `client.copiers.traces(id, { follower, code, result, cursor, limit })`, `client.copiers.trace(id, trace)`, `client.copiers.scorecard(id, { days, follower })`                                                                                |

### Webhooks

A webhook's id is `wh_...` and a delivery's `wdl_...`.

| Call                                                                                                         | Method                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [List, make, read, change or delete webhooks](https://docs.brokersocket.com/api/webhook-endpoints)           | `client.webhooks.list()`, `client.webhooks.create({ name, url, events, accounts })`, `client.webhooks.get(id)`, `client.webhooks.update(id, changes)`, `client.webhooks.delete(id)`                                  |
| [Rotate the signing secret, pause, resume, send a test](https://docs.brokersocket.com/api/webhook-endpoints) | `client.webhooks.rotateSecret(id)`, `client.webhooks.pause(id)`, `client.webhooks.resume(id)`, `client.webhooks.test(id, { resume })`                                                                                |
| [Deliveries](https://docs.brokersocket.com/api/webhook-deliveries)                                           | `client.webhooks.deliveries(id, { event, account, status, before, limit })`, `client.webhooks.delivery(id, delivery)`, `client.webhooks.replayDelivery(id, delivery)`, `client.webhooks.retryDelivery(id, delivery)` |

Answers are the API's JSON as it is, envelopes included: `copiers.list()` answers `{ copiers }`, `webhooks.list()` answers `{ webhooks }`, `rules.list()` answers `{ rules }`, and a page answers `next`, `null` on the last page: pass it as `cursor` to `copiers.traces` or `rules.executions`, or as `before` to `webhooks.deliveries`, for the page after.

### Rules

A rule's id is `rl_...`; an execution's id is `ev_...`; a preset pack's id is one of the pack's `id` values.

| Call                                                                            | Method                                                                                                                                                              |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [List, make, read, change or delete rules](https://docs.brokersocket.com/rules) | `client.rules.list({ account, scope, status })`, `client.rules.create(body)`, `client.rules.get(id)`, `client.rules.update(id, changes)`, `client.rules.delete(id)` |
| [Preview a rule and read rule status](https://docs.brokersocket.com/rules)      | `client.rules.preview(body)`, `client.rules.status({ account })`                                                                                                    |
| [Lift a rule's lock](https://docs.brokersocket.com/rules)                       | `client.rules.liftLock(id, { confirm: true })`                                                                                                                      |
| [Preset packs](https://docs.brokersocket.com/api/rule-presets)                  | `client.rules.presets()`, `client.rules.applyPreset(pack, { accounts, inputs, monitor_only })`                                                                      |
| [Clone rules](https://docs.brokersocket.com/rules)                              | `client.rules.clone({ rules, accounts, monitor_only })`                                                                                                             |
| [Executions](https://docs.brokersocket.com/api/rule-executions)                 | `client.rules.executions({ account, rule, outcome, since, cursor, limit })`, `client.rules.execution(id)`                                                           |

### Positions, bars and history

`positions.closeAll(body)` closes every open position that matches the body's filters (all of them with no body). `closed` lists each close sent, with its request and what it realised so far; `failed` lists the positions nothing was sent for, and why. Pending orders are left alone unless the body has `cancel_pending: true` (see [flattening an account](#flattening-an-account)). It goes through the trade calls' failure path: when an attempt may have reached the host and the retries run out, it throws `OutcomeUnknown` with the key, and retrying with that key is safe. `symbols.bars(name, query)` reads price bars (candles) from the terminal's history, oldest first, with a `Timeframe` such as `"H1"` and an optional `count`, `from` and `to`:

```ts
import { Brokersocket } from "brokersocket";

const acct = new Brokersocket().account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

const bars = await acct.symbols.bars("EURUSD", { timeframe: "H1", count: 2 });
console.log(bars.length, "bars, last close", bars.at(-1)?.close);

const outcome = await acct.positions.closeAll({ symbol: "EURUSD" });
console.log(outcome.message, outcome.closed.length, "closed,", outcome.remaining, "remaining");
```

### Flattening an account

`positions.closeAll({ cancel_pending: true })` flattens the whole account: it cancels every pending order, closes every position (one an order opened while it was being cancelled too), then reads the account again. It takes no `symbol`, `side` or `magic` (the API refuses them with `invalid_request`). The answer, a `FlattenOutcome`, always has the cancellation fields:

- Sent: `closed` (each close, whatever its state) and `cancellations` (each removal, a rejected one included).
- Nothing sent: `failed` (positions) and `cancel_failed` (pending orders), each with its `error` and `message`.
- `flat`: true only when that last read found no position and no pending order, and no trade that could add exposure has an unknown outcome. `remaining` and `orders_remaining` count what the read found, or are null when it was skipped or failed; both can be 0 while `flat` is false, and then `message` names the requests still unknown.

Without `cancel_pending` nothing changes: pending orders are left alone and the answer has no cancellation fields.

The same `idempotencyKey` with the same body sends only what never reached the broker (`failed` and `cancel_failed`). It never sends a close or removal again, a rejected one included, and never touches anything opened or placed since: the first call's requests come back instead. A different body with that key throws `InvalidRequest` with the code `idempotency_key_reused`. A new key reads the account again: use one to retry a rejected close, or to close what an unknown order opened once it fills.

```ts
import { Brokersocket, newKey, toTradeRequest } from "brokersocket";

const acct = new Brokersocket().account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

// This closes and cancels everything on the account: try it on a demo one.
const account = await acct.get();
if (account.trade_mode !== "demo") throw new Error(`Not a demo account: ${account.trade_mode}`);

const key = newKey(); // save it first: sent again, it retries only what was never sent
const outcome = await acct.positions.closeAll({ cancel_pending: true }, { idempotencyKey: key });
console.log(outcome.flat ? "flat" : outcome.message);
// Each request sent, with its state: the broker may have rejected it.
for (const { order, request } of outcome.cancellations) {
  console.log("cancellation request for order", order, toTradeRequest(request).kind);
}
for (const { position, request } of outcome.closed) {
  const { kind, realised } = toTradeRequest(request);
  console.log("close request for position", position, kind, "realised", realised?.kind);
}
for (const refused of [...outcome.failed, ...outcome.cancel_failed]) console.log("nothing sent:", refused.error);
```

History ranges are the account's server time in whole seconds, both ends included: the broker's on MT5 and MT4, UTC on cTrader. Build them from the account's `server_time`, never from your own clock:

```ts
import { Brokersocket } from "brokersocket";

const acct = new Brokersocket().account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

const { server_time } = await acct.get(); // the account's server time, in seconds
if (typeof server_time !== "number") throw new Error("The terminal hasn't reported its server time yet");
const deals = await acct.history.deals({ from: server_time - 86_400, to: server_time });
console.log(deals.length, "deals in the last day");
```

Every call takes an options object last: `{ signal, timeoutMs, maxRetries }`, and the trade calls and `positions.closeAll` also `idempotencyKey`. The copier, webhook and rules calls take the same options, but their changes are never retried: see [Trade copier](#trade-copier) and [Rules](#rules). `rules.preview` is a read, though it is a POST, so it takes `maxRetries` and is retried.

## Order outcomes

A trade call returns a `TradeRequest` for every answer that is a recorded request, whatever its state, rejections included. `kind` is the state, closed so that a `switch` on it narrows `result`; `state` is the API's own string. See [request ids](https://docs.brokersocket.com/accounts#request-ids) and [errors](https://docs.brokersocket.com/errors).

| `kind`         | Meaning                                                                                                     | `result`                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `completed`    | The trade server completed the request: an order filled, a pending order placed, or a change or cancel made | The answer: `retcode`, `order`, `deal`                                                     |
| `placed`       | The trade server placed it, such as a pending order. Not filled                                             | The answer, with `order` set and `deal` 0                                                  |
| `partial`      | The trade server filled part of it. Final for that request                                                  | The answer, with the `deal`                                                                |
| `rejected`     | The trade server rejected it. Final: change it and send it again (a new call, a new key)                    | The answer: `retcode_name` says why, and `mt4_error` or `ctrader_error` the platform's own |
| `pending`      | No answer from the trade server within 5 s. Never sent again: `requests.wait(id)`                           | `null`                                                                                     |
| `unknown`      | No answer within 130 s. It may have executed: check positions and history                                   | `null`                                                                                     |
| `not_sent`     | The terminal didn't send it. Call again to send it                                                          | `{ error, message }`                                                                       |
| `not_executed` | Was unknown, settled as never executed (`settlement` says by whom)                                          | `{ error, message }`, or who settled it                                                    |
| `executed`     | Was unknown, settled as executed by an owner or admin                                                       | Who settled it, and why                                                                    |
| `unrecognised` | A state this version doesn't know yet: read `state`                                                         | as sent                                                                                    |

`completed` doesn't mean filled. To tell a fill, read `result.deal`: it isn't 0 when an order filled (and its `sent.action` is `"deal"`). A pending order that the trade server accepted has `result.order` set and `deal` 0, whether it comes back `placed` or `completed`; so does a modify or a cancel.

### What a close realised

A close's and a close by's `TradeRequest` has `realised`: what its closing deals made. On a netting account a market order (or a pending order once it fills) has it too, as it may reduce, close or reverse the symbol's position. `realised.kind` is closed, like `kind`:

| `realised.kind` | Meaning                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `known`         | Every closing deal is known: `profit`, `commission`, `swap` and `fee`, each summed, in `currency`, and the deals' tickets in `deals`            |
| `pending`       | No answer yet, or the broker hasn't reported every deal: no amounts (never 0 in their place). Look the request up again later                   |
| `unknown`       | The request's deals can't be told apart yet (its outcome is `unknown`, or it executed without its order on record). It changes once they can be |
| `unrecognised`  | A status this version doesn't know yet: read `status` and `raw`                                                                                 |

`realised` is left out when the request is known to have closed nothing (any other request, or one `rejected`, `not_sent` or `not_executed`), and may be missing from a request recorded before the API reported it: read its deals in `history.deals` then. `requests.get(id)` returns it as it stands now. An account handle remembers the last 1000 requests it has seen final: when one of those had its totals `known`, a slower answer for it that is still `pending` or `unknown` gets those totals back. A new handle, or an older request, gets the API's answer as it is. The requests in a close-all's or the kill switch's answer are the API's JSON: `toTradeRequest(item.request).realised` types theirs.

```ts
import { Brokersocket } from "brokersocket";

const acct = new Brokersocket().account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

// A close's request id, from its answer (close.id) or your own records. Looking it up sends nothing.
const close = await acct.requests.get("req_5f0c2a9e41d7b3a8c6e2f190");
const realised = close.realised;
switch (realised?.kind) {
  case "known":
    console.log("realised", realised.profit + realised.commission + realised.swap + realised.fee, realised.currency);
    break;
  case "pending":
  case "unknown":
    console.log("totals not known yet, look it up again later; deals so far:", realised.deals);
    break;
  case "unrecognised":
    console.log("realised status this version doesn't know:", realised.status);
    break;
  default:
    console.log("no realised: it closed nothing, or was recorded before the API reported it:", close.state);
}
```

`isAccepted(request)`, `isFinal(request)` and `isOutstanding(request)` answer the common questions, and `throwForState(request)` throws `TradeNotAccepted` for `rejected`, `not_sent` and `not_executed`, if you would rather have exceptions.

`requests.wait(id, { timeoutMs })` looks the request up until it is final or the timeout passes (30 s by default), then returns it as it stands. It never throws for "still pending", and it sends nothing but lookups.

## Retries and idempotency keys

Every trade call sends an `Idempotency-Key`, and every retry inside the call sends the same one, so a trade is never sent twice. Calling the method again is a new trade, with a new key.

When an attempt may have reached the account's host and no recorded request comes back (the connection dropped, `503 engine_unavailable`, `504 engine_timeout`), the call retries with the same key: that returns the request if the host recorded it, and sends it if it never arrived. If the retries run out, it throws `OutcomeUnknown`, with the key on it. The trade may or may not have been sent: call again with `idempotencyKey: error.idempotencyKey` (it returns the request, or sends the trade), or read positions and history first. Once an attempt may have been sent, the call never reports that nothing was sent.

To survive a crash or a cancelled call, make the key yourself and save it before sending:

```ts
import { newKey, OutcomeUnknown, Brokersocket } from "brokersocket";

const acct = new Brokersocket().account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");

// A volume the symbol allows. No type_filling: on MT5 the symbol decides.
const eurusd = await acct.symbols.get("EURUSD");
const buy = { symbol: "EURUSD", type: "buy", volume: eurusd.volume_min } as const;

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

| Error                                                       | When                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OutcomeUnknown`                                            | A trade may have been sent and no recorded request came back: see [retries and idempotency keys](#retries-and-idempotency-keys)                                                                                                                                                                                 |
| `APIConnectionError`, `APITimeoutError`                     | The network failed, or an attempt took longer than `timeoutMs`. If an answer broke off part way, `status` and `raw` keep what arrived                                                                                                                                                                           |
| `AuthenticationError`                                       | 401: the key is missing, wrong, or was rolled                                                                                                                                                                                                                                                                   |
| `NotFound`                                                  | 404: no such account, order, position, request or symbol, or no such copier, Follower, trace, webhook, delivery, rule, execution or pack in the key's workspace                                                                                                                                                 |
| `RateLimited`                                               | 429 `rate_limited`: over the gateway's request rate, or too many reads in progress on one account. Nothing was sent. `retryAfter` is the wait in seconds                                                                                                                                                        |
| `InvalidRequest`, `RangeTooLarge`                           | 400, 413, 415 or 422: fix the call, such as `not_supported_on_mt4` or `not_supported_on_ctrader` for something that platform can't do, `filling_unavailable` to name `type_filling`, or a rule's `invalid` with `fieldErrors` by path such as `stages.0.when.value`. Nothing was sent                           |
| `Conflict`                                                  | 409 from a copier, webhook or rules call: the change doesn't fit what is there now, such as `too_many_webhooks`, deleting a rule that holds a lock, or lifting a rule that holds none. Nothing was changed                                                                                                      |
| `SymbolBusy`                                                | 409: an earlier request on the symbol has no outcome yet. `blocking` lists them; `retryAfter` is null when one is `unknown`. Nothing was sent                                                                                                                                                                   |
| `KillSwitchEngaged`, `BillingHold`                          | 423: new exposure is refused: the kill switch is engaged (when a rule engaged it, the message names the rule and when it lifts), or the workspace has a billing hold. Nothing was sent                                                                                                                          |
| `RuleBlocked`                                               | 423 `rule_blocked`: an automation rule on the account limits how much it may take on and this order would go past it. The message names the rule and its limit; closing positions, cancelling orders and setting stops still work. Nothing was sent                                                             |
| `AccountUnavailable`                                        | 503: the account's terminal isn't connected, is restarting, or needs a restart. On engaging the kill switch, `killSwitch` shows it engaged all the same                                                                                                                                                         |
| `Unavailable`                                               | 503 `engine_unavailable` or 504 `engine_timeout` on a call that is safe to repeat, after the retries; or a copier, webhook or rules call's 503; or, on engaging the kill switch, 503 `hosted_ea_not_stopped`: the account's Hosted EAs couldn't be stopped, so the switch is not engaged and nothing was closed |
| `EngineBusy`, `TerminalTimeout`, `TerminalError`, `NoPrice` | The host or the terminal couldn't answer                                                                                                                                                                                                                                                                        |
| `HistorySyncing`                                            | 503 `history_syncing`: the terminal is still loading the symbol's history. Ask again after `Retry-After`                                                                                                                                                                                                        |
| `APIError`                                                  | Any other refusal: `status`, `code`, `body` and `raw` say what came back                                                                                                                                                                                                                                        |
| `TradeNotAccepted`                                          | Only from `throwForState(request)`, for a request that was rejected, not sent or not executed                                                                                                                                                                                                                   |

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

The client retries what is worth retrying, twice by default, and starts no new attempt 60 seconds after the first: a lost connection, `503 engine_unavailable`, `504 engine_timeout`, `503 engine_busy`, `503 hosted_ea_not_stopped`, `504 terminal_timeout`, and `409 symbol_busy`, `429 rate_limited` or `503 history_syncing` with a `Retry-After`, waiting 0.5 s and then 1 s (with jitter) between attempts, or what `Retry-After` says. A `429` with a `Retry-After` is retried on every account call (reads, order checks, the kill switch and trade calls) and on the copier, webhook and rules reads; without one it throws `RateLimited` at once. It never retries a refusal that won't change, such as a 401 or a 404, and never retries a recorded request: a `rejected` or `not_sent` one is returned. The copier, webhook and rules reads (their `GET` calls, and `rules.preview`, a POST that stores nothing) retry like the account reads; their changes are never retried, whatever `maxRetries` says. See [Errors and retcodes](https://docs.brokersocket.com/errors) for every code.

| Option            | Default                                        |                                                                                                                                                                                                                 |
| ----------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiKey`          | `BROKERSOCKET_API_KEY`                         | Never logged and never in an error message                                                                                                                                                                      |
| `timeoutMs`       | `40000`, or `95000` for copier and rules calls | Per attempt. The API itself waits up to 30 s for the account's host, and up to 90 s on a copier or rules call, which may wait on several hosts. A `timeoutMs` you set, on the client or the call, replaces both |
| `maxRetries`      | `2`                                            | `0` turns retries off                                                                                                                                                                                           |
| `retryDeadlineMs` | `60000`                                        | No new attempt starts this long after the first                                                                                                                                                                 |
| `baseUrl`         | `https://api.brokersocket.com`                 | For a mock server in your own tests                                                                                                                                                                             |
| `fetch`           | the runtime's `fetch`                          | A custom one must make one attempt per call and follow no redirects. Its failures count as possibly sent unless it marks them with `markNotSent(error)`                                                         |
| `webSocket`       | the runtime's `WebSocket`                      | Opens a price stream's WebSocket: `(url, init) => new WebSocket(url, init)` with the `ws` package. It must send `init.headers` and follow no redirects                                                          |

Cancel a call with an `AbortSignal`: the call throws the signal's reason as it is, and sends nothing more. A trade that was already written may still execute, so for a call you may cancel, make and save the key first, as above.

## Price streaming

`acct.prices.stream(symbols)` opens a WebSocket that pushes the account's prices as the broker sends them, so you don't have to poll `symbols.tick`. It works on MT5, MT4 and cTrader accounts and on the sandbox, watches up to 50 symbols, and only reads: trade with the calls above. Iterate it with `for await`:

```ts
import { Brokersocket } from "brokersocket";

const acct = new Brokersocket().account("acc_0195f1e2a3b47c8d9e0f1a2b3c4d5e6f");
const stream = acct.prices.stream(["EURUSD", "XAUUSD"]);

let ticks = 0;
for await (const event of stream) {
  switch (event.type) {
    case "connected":
      // First on every connection, a reconnect's too. A change lasts across reconnects.
      console.log("watching", event.subscribed, "pending", event.pending, "unknown", event.unknown);
      if (!stream.symbols.includes("GBPUSD")) stream.subscribe(["GBPUSD"]);
      break;
    case "subscribed":
      console.log("watching", event.symbols, "pending", event.pending, "unknown", event.unknown);
      break;
    case "tick":
      console.log(event.symbol, event.bid, event.ask, event.time_msc);
      ticks += 1;
      if (ticks === 1000) stream.close(); // ends the loop
      break;
    case "status":
      console.log(event.connected ? "broker connected" : `broker away: ${event.reason}`);
      break;
    case "error":
      console.log("change refused:", event.code, event.message);
      break;
  }
}
```

- **Events.** `PriceEvent` is the union of five, told apart by `type`, with the API's field names. `connected` comes first on every connection: `subscribed` are watched, `pending` wait for the broker (a `subscribed` event follows), and `unknown` are names the broker doesn't have. `tick` has the tick call's fields, at most one every 50 ms for each symbol (the latest price wins). `subscribed` is the whole set after a change. `status` is the account's connection to the broker: ticks stop while it is away. `error` is a change the server refused (`code` `invalid_message`, `too_many_symbols` or `rate_limited`): nothing changed, and the stream stays open.
- **Changes.** `subscribe(symbols)`, `unsubscribe(symbols)` and `set(symbols)` change what it watches, and `set([])` watches nothing with the stream still open. They return at once; the server answers with a `subscribed` or `error` event, and takes one change a second, in bursts of up to 4. A name is 1 to 64 bytes, with no commas, control characters or spaces at either end, and a stream watches at most 50: a change that breaks either throws `InvalidRequest`, with nothing sent. `stream.symbols` is the set the stream asks for.
- **Reconnects.** When the stream drops (a release, a network fault, the account's host restarting), it reconnects on its own: at once when the account moved host (close `4010`), otherwise after 0.5 s doubling to 30 s, with jitter, starting over once a connection stays up 30 seconds. Each reconnect asks for the symbols as you last set them, a change the server refused included: `unsubscribe` or `set` drops it. With `{ reconnect: false }` the first such failure ends the stream with its error instead.
- **Ends.** The loop throws on a refusal that won't mend: `AuthenticationError` when the key is missing, wrong or revoked (401, or close `4001`), `NotFound` when the account isn't there or was removed (404, or close `4004`), `InvalidRequest` for a 400 (such as `too_many_symbols`, the account's symbols used up by its other streams) or close `1009` (a message over 8 KiB), `RateLimited` for a 429, `rate_limited` or `too_many_streams` (with `retryAfter`), and another `APIError` for any other 4xx. The refusal's class follows its status whatever its `code` or body, which the error keeps. After a close, `status` is the close code (`4001`, `4004` or `1009`), as in the Python SDK. A close `1000` from the server ends the loop without an error. `close()` or breaking out of the loop closes the stream, and aborting `{ signal }` closes it and throws the signal's reason.
- **Read events as fast as they come.** They wait in memory until you read them.
- **From your server only.** The key goes in the `Authorization` header of the request that opens the stream, which a browser can't set, and never in the URL. The client uses the runtime's own WebSocket (Node 22 and later, Bun). For another runtime, or the `ws` package, pass `webSocket: (url, init) => new WebSocket(url, init)` on the client or the stream: it must send `init.headers` and follow no redirects.

When the stream is refused before it opens, the runtime's WebSocket doesn't say why, so the client asks the same URL with a plain request (one more request against your rate). That answers a bad key, a missing account and a rate limit as they are. A refusal after those checks (the account's symbols used up by its other streams, too many streams open, the account's host unavailable or stopped) answers only `426` to a plain request: the client keeps trying with the waits above, and ends with an `APIError` (status 426) after 10 such refusals in a row, about one to two minutes. A `webSocket` of your own can give its `error` event the refusal's `status`, and optionally `body` (its text) and `headers` (a `Headers`): the client then reads those, with no extra request. Or it can make the event, or the event's `error`, an `APIError` of its own: the stream ends with that error as it is (or retries it, from 500 up), with no extra request. See [Price streaming](https://docs.brokersocket.com/price-streaming) for the protocol and its limits.

## Trade copier

The Trade copier copies one account's trades, the Master's, to up to 20 Followers in the same workspace, MT5, MT4 and cTrader in any mix, each sized for its own balance. The calls act for the key's workspace, with no prompt to confirm, so know what each one does to positions before you automate it:

- **Nothing copies on a symbol until its mapping is confirmed.** Exact matches are confirmed when a Follower joins; read the rest with `followerSymbols` and confirm them with `putFollowerSymbols`.
- **Pausing keeps closes flowing; removing and deleting don't.** `update(id, { status: "paused" })`, or `changeFollower(id, follower, { enabled: false })`, stops new copies while closes and reductions of copied positions still reach the Followers. `removeFollower` and `delete` stop everything: copied positions stay open and nothing manages them any more.
- **The copier's kill switch closes positions.** `engageKillSwitch(id)` closes every copied position on every Follower and skips new copies until `liftKillSwitch(id)`; the Master is not touched, and lifting reopens nothing. An account's own kill switch is `acct.killSwitch`.
- **A change is never retried.** These calls carry no idempotency key, so a lost answer (a dropped connection, `503 control_unavailable`) may still have made the change, and the client throws (`APIConnectionError` or `Unavailable`) instead of sending it again. Read the copier before you send it again.

The workspace's sandbox account can't be part of a copier, as Master or Follower: its prices are simulated. To try one, use broker demo accounts, which can be either. This reads what your copiers did last:

```ts
import { Brokersocket } from "brokersocket";

const client = new Brokersocket();

const { copiers } = await client.copiers.list();
for (const copier of copiers) {
  const { traces } = await client.copiers.traces(copier.id, { limit: 5 });
  console.log(copier.name, copier.status, traces.length, "recent copies");
  for (const trace of traces) console.log(trace.master_symbol, trace.result, trace.code, trace.delay_ms, "ms");
}
```

`copiers.preview({ master, follower, mode, value })` shows what a 1.00 lot Master trade would be on a Follower before you add it, and stores nothing. `status(id)` asks every host for its positions and each Follower's copy status, and `scorecard(id, { days })` sums up delay, fill rate and slippage. `changeFollower(id, follower, { resume: true })` resumes a Follower paused by `conflict` or `spec_drift`. A refusal throws `NotFound` (`not_found`), `InvalidRequest` (`invalid`: its `fieldErrors` has each field's messages by the field's path, such as `followers.0.settings.sizing.value`), `Conflict` (`conflict`: the copier doesn't allow it now) or `Unavailable` (`host_unavailable`: a host didn't answer). See the [Trade copier guide](https://docs.brokersocket.com/trade-copier) for sizing, stops and stale guards.

Daily loss and drawdown limits are account rules, not copier settings: the former `daily_drawdown_pct` setting is gone, and its replacement is a `daily_loss` or `max_drawdown` account rule with `client.rules` (see [Rules](#rules)).

## Rules

Automation rules watch one account's positions or the whole account and act when their trigger is met, such as moving stops to breakeven, trailing, a partial close, or flattening and locking the account. The calls act for the key's workspace, with no prompt to confirm, so know what each one does:

- **A live rule can close positions and lock the account when its limit is reached.** Start with `monitor_only: true` (a dry run), or check a definition with `preview` first: it stores nothing, and is a POST that is retried like a read.
- **A change is never retried.** `create`, `update`, `delete`, `liftLock`, `applyPreset` and `clone` carry no idempotency key, so a lost answer (a dropped connection, `503 control_unavailable`) may still have made the change, and the client throws (`APIConnectionError` or `Unavailable`) instead of sending it again. Read the rule before you send it again.
- **A lock is lifted with `liftLock(id, { confirm: true })`.** Trading opens again at once if no other lock is held, and the rule is suspended until its next reset. A rule that holds no lock answers `Conflict`. A `503 host_unavailable` on `liftLock` leaves the lock's state unknown: read the rule before trying again.
- **An order past a rule's limit throws `RuleBlocked` (423).** The message names the rule and its limit; closing positions, cancelling orders and setting stops still work. When a rule engages the account's kill switch, `acct.killSwitch.lift()` takes off only the manual lock: the answer still has `engaged: true`, the rules in `locks`, and a `message` naming them.
- **Refusals reuse the error classes.** `NotFound` (`not_found`), `InvalidRequest` (`invalid`, with `fieldErrors` by path such as `stages.0.when.value`), `Conflict` (`conflict`: deleting a rule that holds a lock, lifting one that holds none, or the engine refusing the lift) and `Unavailable` (`host_unavailable`, `control_unavailable`, `not_ready`).

This reads what your rules are doing:

```ts
import { Brokersocket } from "brokersocket";

const client = new Brokersocket();

const { rules } = await client.rules.list();
console.log(rules.length, "rules");
for (const rule of rules) console.log(rule.id, rule.name, rule.template, rule.status);

const { accounts } = await client.rules.status();
for (const account of accounts) {
  console.log(account.account.id, account.answered, account.rules.length, "rules watched");
  for (const rule of account.rules) console.log(rule.rule, rule.state);
}
```

See the [Rules guide](https://docs.brokersocket.com/rules), and the [preset packs](https://docs.brokersocket.com/api/rule-presets) and [executions](https://docs.brokersocket.com/api/rule-executions) reference.

## Webhooks

A webhook is a URL on your own HTTPS server that Brokersocket posts signed events to: a deal filled, a request settled, an account disconnected, the kill switch engaged, an automation rule triggered, warned, locked, unlocked or needing attention, a TradingView alert refused. Subscribe with an event type such as `deal.created` or a pattern such as `order.*`, `rules.*` or `rule.*`. A workspace has at most 20. The API never answers a webhook's signing secret, only `secret_hint`, its last four characters: the secret itself is in the dashboard. `rotateSecret(id)` makes a new one, and the old one keeps signing for 24 hours.

```ts
import { Brokersocket } from "brokersocket";

const client = new Brokersocket();

const { webhooks } = await client.webhooks.list();
for (const webhook of webhooks) {
  const { deliveries } = await client.webhooks.deliveries(webhook.id, { status: "failed", limit: 10 });
  console.log(webhook.name, webhook.status, deliveries.length, "failed deliveries");
}
```

`test(id)` sends a `webhook.test` event with one attempt and answers it; `test(id, { resume: true })` also makes a paused webhook active again when your server answers `2xx`. `replayDelivery` sends a delivered or failed event again, as a new delivery with the same event id, and `retryDelivery` makes a waiting delivery's next attempt now. Like the copier's, these changes are never retried: read the delivery before you send one again. A refusal throws `NotFound`, `InvalidRequest` (`invalid_request`: a bad URL, name, events or accounts), or `Conflict`, with the webhook's own `code`: `too_many_webhooks`, `endpoint_paused`, `not_retrying` or `not_replayable`. Verify each delivery's signature on your server with a [Standard Webhooks](https://www.standardwebhooks.com) library: see [Verify the signature](https://docs.brokersocket.com/webhooks#verify-the-signature).

## Runtimes

| Runtime            | REST          | Price stream                          |
| ------------------ | ------------- | ------------------------------------- |
| Node 22 and later  | yes           | yes                                   |
| Bun                | yes           | yes                                   |
| Deno 2.5 and later | yes           | with a `webSocket` that sends headers |
| Cloudflare Workers | yes           | with a `webSocket` that sends headers |
| Browsers           | no, by design | no, by design                         |

The client refuses to start in a browser: the API doesn't answer browsers' cross-origin requests, and an API key in a web page would leak. Call the API from your server.

## Links

- [Quickstart](https://docs.brokersocket.com/quickstart), [API reference](https://docs.brokersocket.com), [Errors and retcodes](https://docs.brokersocket.com/errors), [Rate limits](https://docs.brokersocket.com/rate-limits)
- [MT4 accounts](https://docs.brokersocket.com/mt4), [cTrader accounts](https://docs.brokersocket.com/ctrader), [Trade copier](https://docs.brokersocket.com/trade-copier), [Rules](https://docs.brokersocket.com/rules), [Webhooks](https://docs.brokersocket.com/webhooks)
- [Examples](https://github.com/brokersocket/brokersocket-examples)
- [The MCP server](https://github.com/brokersocket/brokersocket-mcp)

## Versioning

Versions follow [semver](https://semver.org) and stay below 1.0 for now, so a minor version may change the API. [CHANGELOG.md](CHANGELOG.md) lists every change and the API document each release was built from.

## Support

Report SDK bugs in [this repository's issues](https://github.com/brokersocket/brokersocket-node/issues). For your account, billing or a trade, write to support@brokersocket.com. Security issues: see [SECURITY.md](SECURITY.md).

## Licence

MIT. See [LICENSE](LICENSE).

MetaTrader is a trademark of MetaQuotes Ltd. Brokersocket is not affiliated with MetaQuotes.
