// Type-level contracts, checked by `pnpm typecheck` (tsc over test/) and by vitest's expectTypeOf.

import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, test } from "vitest";
import type {
  AccountView,
  ChangeFollower,
  ClosePositionBody,
  Copier,
  CopierFollower,
  CopierFollowerLive,
  CopierPosition,
  CopierScorecard,
  CopyTracesQuery,
  CreateCopier,
  CreateRule,
  EaChartReport,
  EaCompileInput,
  EaCompileResult,
  EaCompileUrl,
  EaFileToUpload,
  ErrorBody,
  FollowerSettings,
  FollowerSettingsInput,
  HandSettlement,
  JournalTradesQuery,
  KillSwitchLockView,
  KillSwitchView,
  ListRulesQuery,
  NewWebhook,
  PartnerAccount,
  PartnerAccountCreate,
  PartnerAccountStatus,
  PartnerAccountStatusReason,
  PartnerAccountUpdate,
  PartnerDeliveriesQuery,
  PartnerEvent,
  PartnerEventAccount,
  PartnerPlatform,
  PartnerWebhook,
  PartnerWebhookCreate,
  PartnerWebhookUpdate,
  PartnerWebhookWithSecret,
  PlaceOrderBody,
  Platform,
  PositionView,
  Rule,
  SentRequest,
  SymbolView,
  TradeRequest,
  TradeResult,
  Webhook,
  WebhookDelivery,
  WebhookDeliveryDetail,
  Webhooks,
  WebhookTestRequest,
} from "../src/index.js";

type FollowerSettingsAnswer = Copier["followers"][number]["settings"];
type FollowerSettingsBody = NonNullable<CreateCopier["followers"][number]["settings"]>;

describe("src/types.ts", () => {
  // Schemas the SDK names differently: the plain names belong to its own types.
  const NOT_ALIASED = new Set(["RequestState", "TradeRequest"]);

  test("every schema in the document has a named type", () => {
    const document = JSON.parse(readFileSync(new URL("../openapi.json", import.meta.url), "utf8"));
    const source = readFileSync(new URL("../src/types.ts", import.meta.url), "utf8");
    const aliased = new Set([...source.matchAll(/Schemas\["(\w+)"\]/g)].map((match) => match[1]));
    const names = Object.keys(document.components.schemas).filter((name) => !NOT_ALIASED.has(name));
    expect(names.filter((name) => !aliased.has(name))).toEqual([]);
  });
});

describe("enums", () => {
  test("enums in answers are open: a value the API adds later is still a valid answer", () => {
    expectTypeOf<"a_side_added_later">().toExtend<PositionView["type"]>();
    expectTypeOf<"a_mode_added_later">().toExtend<SymbolView["filling_modes"][number]>();
    expectTypeOf<"a_type_added_later">().toExtend<SentRequest["type"]>();
    // Open, but the known values still autocomplete: the type isn't plain string.
    expectTypeOf<PositionView["type"]>().not.toEqualTypeOf<string>();
  });

  test("enums in requests are closed: a typo is a type error", () => {
    expectTypeOf<"buy">().toExtend<PlaceOrderBody["type"]>();
    expectTypeOf<"bye">().not.toExtend<PlaceOrderBody["type"]>();
    expectTypeOf<"iok">().not.toExtend<PlaceOrderBody["type_filling"]>();
    const order = (body: PlaceOrderBody) => body;
    // @ts-expect-error: "iok" is not a filling mode.
    order({ symbol: "EURUSD", type: "buy", volume: 0.01, type_filling: "iok" });
  });
});

describe("copier, webhook and rules enums", () => {
  test("answers are open all the way down, through schemas requests share", () => {
    expectTypeOf<"a_sizing_added_later">().toExtend<FollowerSettingsAnswer["sizing"]["mode"]>();
    expectTypeOf<"a_unit_added_later">().toExtend<NonNullable<FollowerSettingsAnswer["max_price_distance"]>["unit"]>();
    expectTypeOf<"a_unit_added_later">().toExtend<NonNullable<FollowerSettingsAnswer["sl_buffer"]>["unit"]>();
    expectTypeOf<"an_event_added_later">().toExtend<Webhook["events"][number]>();
    expectTypeOf<"rule.triggered">().toExtend<Webhook["events"][number]>();
    expectTypeOf<"rules.*">().toExtend<Webhook["events"][number]>();
    expectTypeOf<"a_status_added_later">().toExtend<CopierFollower["engine_status"]>();
    expectTypeOf<null>().toExtend<CopierFollower["engine_status"]>();
    expectTypeOf<"a_status_added_later">().toExtend<Rule["status"]>();
    expectTypeOf<"a_template_added_later">().toExtend<Rule["template"]>();
  });

  test("request bodies and query strings are closed", () => {
    expectTypeOf<"multiplier">().toExtend<NonNullable<FollowerSettingsBody["sizing"]>["mode"]>();
    expectTypeOf<"multiplyer">().not.toExtend<NonNullable<FollowerSettingsBody["sizing"]>["mode"]>();
    expectTypeOf<"multiplyer">().not.toExtend<NonNullable<NonNullable<ChangeFollower["settings"]>["sizing"]>["mode"]>();
    expectTypeOf<"pip">().not.toExtend<NonNullable<FollowerSettingsBody["max_price_distance"]>["unit"]>();
    expectTypeOf<"pip">().not.toExtend<NonNullable<FollowerSettingsBody["sl_buffer"]>["unit"]>();
    expectTypeOf<"deal.created">().toExtend<NewWebhook["events"][number]>();
    expectTypeOf<"deal.creatd">().not.toExtend<NewWebhook["events"][number]>();
    expectTypeOf<"rule.triggered">().toExtend<NewWebhook["events"][number]>();
    expectTypeOf<"rule.warning">().toExtend<NewWebhook["events"][number]>();
    expectTypeOf<"rule.locked">().toExtend<NewWebhook["events"][number]>();
    expectTypeOf<"rule.unlocked">().toExtend<NewWebhook["events"][number]>();
    expectTypeOf<"rule.attention">().toExtend<NewWebhook["events"][number]>();
    expectTypeOf<"rules.*">().toExtend<NewWebhook["events"][number]>();
    expectTypeOf<"rule.*">().toExtend<NewWebhook["events"][number]>();
    expectTypeOf<"rule.triggerd">().not.toExtend<NewWebhook["events"][number]>();
    expectTypeOf<"stale_prize">().not.toExtend<CopyTracesQuery["code"]>();
    expectTypeOf<"breakeven">().toExtend<CreateRule["template"]>();
    expectTypeOf<"a_template_added_later">().not.toExtend<CreateRule["template"]>();
    expectTypeOf<"active">().toExtend<NonNullable<ListRulesQuery["status"]>>();
    expectTypeOf<"a_status_added_later">().not.toExtend<NonNullable<ListRulesQuery["status"]>>();
    const create = (body: NewWebhook) => body;
    // @ts-expect-error: "deal.creatd" is not an event pattern.
    create({ name: "Journal", url: "https://example.com/hook", events: ["deal.creatd"] });
  });

  test("a number enum in an answer opens to more numbers, not to strings", () => {
    expectTypeOf<3>().toExtend<WebhookDelivery["max_attempts"]>();
    expectTypeOf<3>().toExtend<WebhookDeliveryDetail["max_attempts"]>();
    expectTypeOf<"8">().not.toExtend<WebhookDelivery["max_attempts"]>();
  });
});

describe("copier follower settings", () => {
  test("an answer always has copy_sl and copy_tp, and null for a price guard or stop loss buffer that is off", () => {
    expectTypeOf<FollowerSettingsAnswer["copy_sl"]>().toEqualTypeOf<boolean>();
    expectTypeOf<FollowerSettingsAnswer["copy_tp"]>().toEqualTypeOf<boolean>();
    expectTypeOf<null>().toExtend<FollowerSettingsAnswer["max_price_distance"]>();
    expectTypeOf<null>().toExtend<FollowerSettingsAnswer["sl_buffer"]>();
    expectTypeOf<undefined>().not.toExtend<FollowerSettingsAnswer["max_price_distance"]>();
    expectTypeOf<undefined>().not.toExtend<FollowerSettingsAnswer["sl_buffer"]>();
  });

  test("the daily drawdown fields are gone: account rules replace them", () => {
    const settings = (body: FollowerSettingsInput) => body;
    // @ts-expect-error: daily_drawdown_pct was removed from the copier; use a daily_loss or max_drawdown account rule.
    settings({ daily_drawdown_pct: 4 });
    expectTypeOf<"daily_drawdown_pct">().not.toExtend<keyof FollowerSettings>();
    expectTypeOf<"daily_drawdown_pct">().not.toExtend<keyof CopierFollowerLive>();
    expectTypeOf<"daily_drawdown_limit_pct">().not.toExtend<keyof CopierFollowerLive>();
    expectTypeOf<"worst_daily_drawdown_pct">().not.toExtend<keyof CopierScorecard>();
  });

  test("the new answer fields are typed", () => {
    expectTypeOf<KillSwitchView["locks"]>().toEqualTypeOf<KillSwitchLockView[]>();
    expectTypeOf<CopierPosition["swap"]>().toEqualTypeOf<number | null>();
    expectTypeOf<CopierFollowerLive["connected"]>().toEqualTypeOf<boolean>();
  });

  test("a body may leave each out, turns the guard or buffer off with null, and refuses null for copy_sl and copy_tp", () => {
    expectTypeOf<FollowerSettingsBody["copy_sl"]>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<FollowerSettingsBody["copy_tp"]>().toEqualTypeOf<boolean | undefined>();
    const change = (body: ChangeFollower) => body;
    change({
      settings: { copy_sl: false, copy_tp: true, max_price_distance: null, sl_buffer: { unit: "pips", value: 2 } },
    });
    change({ settings: { sl_buffer: null } });
    // @ts-expect-error: copy_sl refuses null.
    change({ settings: { copy_sl: null } });
  });
});

describe("webhook test sends", () => {
  test("resume may be left out, as the API defaults it to false, and is a boolean when given", () => {
    expectTypeOf<WebhookTestRequest["resume"]>().toEqualTypeOf<boolean | undefined>();
    const send = (webhooks: Webhooks) => {
      webhooks.test("wh_1", {});
      webhooks.test("wh_1", { resume: true });
      // @ts-expect-error: resume is a boolean.
      webhooks.test("wh_1", { resume: "yes" });
    };
    expectTypeOf(send).toBeFunction();
  });
});

describe("cTrader accounts", () => {
  test("an account can be cTrader", () => {
    expectTypeOf<"ctrader">().toExtend<Platform>();
    expectTypeOf<"ctrader">().toExtend<AccountView["platform"]>();
  });

  test("a trade result has cTrader's own error and the levels set", () => {
    expectTypeOf<TradeResult["ctrader_error"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<TradeResult["ctrader_error_text"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<TradeResult["sl"]>().toEqualTypeOf<number | null | undefined>();
    expectTypeOf<TradeResult["tp"]>().toEqualTypeOf<number | null | undefined>();
  });
});

describe("journal and hosted EA types", () => {
  test("a journal filter is closed, and a hosted EA answer is open", () => {
    expectTypeOf<"winn">().not.toExtend<JournalTradesQuery["outcome"]>();
    expectTypeOf<"a_state_added_later">().toExtend<EaChartReport["state"]>();
    expectTypeOf<"a_kind_i_made_up">().not.toExtend<EaFileToUpload["kind"]>();
  });

  test("compile takes a platform or a grant, never both or neither", () => {
    const input = (value: EaCompileInput) => value;
    const sources = [{ name: "A.mq5", content: new Uint8Array() }];
    const grant = {} as EaCompileUrl;
    input({ sources, platform: "mt5" });
    input({ sources, entry_file: "A.mq5", grant });
    // @ts-expect-error: neither.
    input({ sources });
    // @ts-expect-error: both.
    input({ sources, platform: "mt5", grant });
  });

  test("only a compiled result has a program to download", () => {
    const handle = (result: EaCompileResult) => {
      if (result.status === "compiled") {
        expectTypeOf(result.download_url).toEqualTypeOf<string>();
        return result.file;
      }
      expectTypeOf(result.status).toEqualTypeOf<"failed">();
      // @ts-expect-error: source that failed has no program.
      return result.download_url;
    };
    expectTypeOf(handle).returns.not.toBeNever();
  });
});

describe("MT4 and MT5 accounts", () => {
  test("type_filling may be left out of an order or a close, for MT4 accounts", () => {
    const order = (body: PlaceOrderBody) => body;
    const close = (body: ClosePositionBody) => body;
    order({ symbol: "EURUSD", type: "buy", volume: 0.01 });
    close({ volume: 0.01 });
    expectTypeOf<undefined>().toExtend<PlaceOrderBody["type_filling"]>();
    expectTypeOf<undefined>().toExtend<ClosePositionBody["type_filling"]>();
  });

  test("an account says its platform; a platform added later is still a valid answer", () => {
    expectTypeOf<"mt4">().toExtend<AccountView["platform"]>();
    expectTypeOf<"mt5">().toExtend<AccountView["platform"]>();
    expectTypeOf<"a_platform_added_later">().toExtend<AccountView["platform"]>();
  });

  test("a trade result has MT4's own error and the remainder's ticket, which MT5 accounts leave out", () => {
    expectTypeOf<TradeResult["mt4_error"]>().toEqualTypeOf<number | null | undefined>();
    expectTypeOf<TradeResult["mt4_error_text"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<TradeResult["remainder_ticket"]>().toEqualTypeOf<number | null | undefined>();
  });
});

describe("TradeRequest", () => {
  test("a switch on kind narrows result", () => {
    const handle = (request: TradeRequest) => {
      switch (request.kind) {
        case "completed":
        case "placed":
        case "partial":
        case "rejected":
          expectTypeOf(request.result).toEqualTypeOf<TradeResult>();
          return request.result.retcode_name;
        case "not_sent":
          expectTypeOf(request.result).toEqualTypeOf<ErrorBody>();
          return request.result.error;
        case "not_executed":
          expectTypeOf(request.result).toEqualTypeOf<ErrorBody | HandSettlement>();
          return request.settlement;
        case "executed":
          expectTypeOf(request.result).toEqualTypeOf<HandSettlement>();
          return request.result.settled_by;
        case "pending":
        case "unknown":
          expectTypeOf(request.result).toEqualTypeOf<null>();
          return null;
        case "unrecognised":
          expectTypeOf(request.result).toEqualTypeOf<unknown>();
          return request.state;
        default: {
          // Exhaustive: every kind is handled above.
          const none: never = request;
          return none;
        }
      }
    };
    expectTypeOf(handle).returns.not.toBeNever();
  });

  test("a switch on realised.kind narrows to the amounts, which only known has", () => {
    const handle = (request: TradeRequest) => {
      const realised = request.realised;
      switch (realised?.kind) {
        case "known":
          expectTypeOf(realised.profit).toEqualTypeOf<number>();
          return realised.currency;
        case "pending":
        case "unknown":
        case "unrecognised":
          // @ts-expect-error: no amounts until every closing deal is known.
          return realised.profit;
        case undefined:
          return null;
        default: {
          const none: never = realised;
          return none;
        }
      }
    };
    expectTypeOf(handle).returns.not.toBeNever();
    expectTypeOf<NonNullable<TradeRequest["realised"]>["status"]>().toEqualTypeOf<string>();
  });

  test("state stays the wire's plain string", () => {
    expectTypeOf<TradeRequest["state"]>().toEqualTypeOf<string>();
  });
});

describe("Partner API types", () => {
  test("platforms are mt5 or mt4 in requests and arguments, and answers stay open", () => {
    expectTypeOf<"mt5">().toExtend<PartnerPlatform>();
    expectTypeOf<"mt4">().toExtend<PartnerPlatform>();
    expectTypeOf<"ctrader">().not.toExtend<PartnerPlatform>();
    expectTypeOf<"mt4">().toExtend<PartnerAccount["platform"]>();
    expectTypeOf<"a_platform_added_later">().toExtend<PartnerAccount["platform"]>();
  });

  test("account status and reason are named unions, and answers stay open", () => {
    expectTypeOf<"connected">().toExtend<PartnerAccountStatus>();
    expectTypeOf<"auth_failed">().toExtend<PartnerAccountStatus>();
    expectTypeOf<"credentials_required">().toExtend<PartnerAccountStatusReason>();
    expectTypeOf<"broker_refused">().toExtend<PartnerAccountStatusReason>();
    expectTypeOf<"a_status_added_later">().toExtend<PartnerAccount["status"]>();
    expectTypeOf<"a_reason_added_later">().toExtend<NonNullable<PartnerAccount["status_reason"]>>();
  });

  test("update clears label and external_account_id with null, but never external_user_id", () => {
    const update = (body: PartnerAccountUpdate) => body;
    update({});
    update({ label: null, external_account_id: null });
    update({ external_user_id: "usr_2" });
    // @ts-expect-error external_user_id can't be cleared.
    update({ external_user_id: null });
    expectTypeOf<"mt4">().toExtend<PartnerAccountCreate["platform"]>();
    expectTypeOf<"ctrader">().not.toExtend<PartnerAccountCreate["platform"]>();
    expectTypeOf<PartnerAccountCreate["external_account_id"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<PartnerAccountCreate["label"]>().toEqualTypeOf<string | null | undefined>();
    const change = (body: PartnerWebhookUpdate) => body;
    change({ name: "Renamed", url: "https://example.com/hook", events: ["deal.created"] });
    // @ts-expect-error null means nothing there.
    change({ name: null });
  });

  test("webhook event names are closed, include the new events, and a create answer carries the secret", () => {
    expectTypeOf<"account.deleted">().toExtend<PartnerWebhookCreate["events"][number]>();
    expectTypeOf<"request.settled">().toExtend<PartnerWebhookCreate["events"][number]>();
    expectTypeOf<"kill_switch.engaged">().toExtend<PartnerWebhookCreate["events"][number]>();
    expectTypeOf<"kill_switch.lifted">().toExtend<PartnerWebhookCreate["events"][number]>();
    expectTypeOf<"partner.slots_low">().toExtend<PartnerWebhookCreate["events"][number]>();
    expectTypeOf<"*">().toExtend<PartnerWebhookCreate["events"][number]>();
    expectTypeOf<"deal.creatd">().not.toExtend<PartnerWebhookCreate["events"][number]>();
    expectTypeOf<PartnerWebhookWithSecret["secret"]>().toEqualTypeOf<string>();
    expectTypeOf<PartnerWebhook["events"][number]>().not.toEqualTypeOf<never>();
    expectTypeOf<"webhook.test">().toExtend<NonNullable<PartnerDeliveriesQuery["event_type"]>>();
    expectTypeOf<"a_type_added_later">().toExtend<NonNullable<PartnerDeliveriesQuery["event_type"]>>();
  });

  test("a PartnerEvent narrows its account and data by type", () => {
    const handle = (event: PartnerEvent) => {
      expectTypeOf(event.account).toEqualTypeOf<PartnerEventAccount | null>();
      switch (event.type) {
        case "account.deleted":
          expectTypeOf(event.data.status).toEqualTypeOf<"deleted">();
          return event.account?.platform;
        case "request.settled":
          expectTypeOf(event.data.deals).toEqualTypeOf<number[]>();
          return event.data.deals;
        case "kill_switch.engaged":
        case "kill_switch.lifted":
          return event.data.engaged_at;
        case "deal.created":
          return event.data.symbol;
        default:
          return null;
      }
    };
    expectTypeOf(handle).returns.not.toBeNever();
  });
});
