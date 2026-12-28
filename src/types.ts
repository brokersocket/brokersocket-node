// Named types for the API's schemas. Each is an alias of the generated type, so a rename in the
// document shows up here as a type error instead of a silent change for users. Every schema in the
// document has an alias here (test/types.test.ts checks it).

import type { components, operations } from "./generated/schema.js";

type Schemas = components["schemas"];
type Query<Id extends keyof operations> = NonNullable<operations[Id]["parameters"]["query"]>;

// Account answers: their enums are open, so a value the API adds later is still a valid answer.
export type AccountView = Schemas["AccountView"];
export type BarView = Schemas["BarView"];
export type Blocking = Schemas["Blocking"];
export type CheckResult = Schemas["CheckResult"];
export type CheckView = Schemas["CheckView"];
/** A pending order a close-all with `cancel_pending` sent nothing for, and why. */
export type CancelRefused = Schemas["CancelRefused"];
export type CloseAllOutcome = Schemas["CloseAllOutcome"];
export type ClosingRefused = Schemas["ClosingRefused"];
export type DealView = Schemas["DealView"];
export type ErrorBody = Schemas["ErrorBody"];
export type HandSettlement = Schemas["HandSettlement"];
export type HistoryOrderView = Schemas["HistoryOrderView"];
export type KillSwitchNotConnected = Schemas["KillSwitchNotConnected"];
export type KillSwitchOutcome = Schemas["KillSwitchOutcome"];
/** A kill switch call answered 503: a refusal, or the switch engaged while the terminal stopped answering. */
export type KillSwitchUnavailable = Schemas["KillSwitchUnavailable"];
export type KillSwitchLockView = Schemas["KillSwitchLockView"];
export type KillSwitchView = Schemas["KillSwitchView"];
export type PendingOrderView = Schemas["PendingOrderView"];
export type PositionView = Schemas["PositionView"];
/**
 * A recorded request's `realised` as the API sends it. A TradeRequest carries it as a
 * `RealisedOutcome`, whose closed `kind` narrows to the amounts.
 */
export type Realised = Schemas["Realised"];
export type RealisedAwaited = Schemas["RealisedAwaited"];
export type RealisedKnown = Schemas["RealisedKnown"];
export type Remaining = Schemas["Remaining"];
/** A recorded request's `result`: the trade server's answer, a refusal, or a settlement by hand. */
export type RequestResult = Schemas["RequestResult"];
export type RequestView = Schemas["RequestView"];
export type SweptOrder = Schemas["SweptOrder"];
export type SweptPosition = Schemas["SweptPosition"];
export type SymbolBusyBody = Schemas["SymbolBusy"];
export type SymbolSummaryView = Schemas["SymbolSummaryView"];
export type SymbolView = Schemas["SymbolView"];
export type TickView = Schemas["TickView"];
/** A trade call answered 409: `symbol_busy`, or a request that was `not_executed`. */
export type TradeConflict = Schemas["TradeConflict"];
/** A trade call answered 403 `read_only`: a refusal, or a request recorded as `not_sent`. */
export type TradeReadOnly = Schemas["TradeReadOnly"];
/** A trade call answered 422: a refusal, or a request recorded as `rejected`. */
export type TradeRejected = Schemas["TradeRejected"];
/** The trade server's answer, with MT4's or cTrader's own error on those accounts. */
export type TradeResult = Schemas["TradeResult"];
/** A trade call answered 503: a refusal, or a request the terminal did not send (`not_sent`). */
export type TradeUnavailable = Schemas["TradeUnavailable"];
/** The trade request as Brokersocket sent it (a request's `sent`): MT5's fields, on MT4 and cTrader accounts too. */
export type SentRequest = Schemas["TradeRequest"];

// Account request bodies: their enums are closed, so a typo is a type error.
export type CloseAllPositions = Schemas["CloseAllPositions"];
export type CloseByBody = Schemas["CloseBy"];
export type ClosePositionBody = Schemas["ClosePosition"];
export type EngageKillSwitchBody = Schemas["EngageKillSwitch"];
export type ModifyOrderBody = Schemas["ModifyOrder"];
export type PlaceOrderBody = Schemas["PlaceOrder"];
export type PositionLevelsBody = Schemas["PositionLevels"];

/**
 * A close-all body that flattens the whole account: `cancel_pending: true` cancels every pending order
 * first, then closes every position, so it takes no `symbol`, `side` or `magic` filter.
 */
export type FlattenAccountBody = Omit<CloseAllPositions, "symbol" | "side" | "magic" | "cancel_pending"> & {
  cancel_pending: true;
  symbol?: never;
  side?: never;
  magic?: never;
};
/**
 * What a close-all with `cancel_pending: true` did. Sent: `closed` and `cancellations` (whatever their
 * state). Nothing sent: `failed` and `cancel_failed`. `flat` is true only when a fresh read found no
 * position and no pending order, and no trade that could add exposure has an unknown outcome.
 */
export type FlattenOutcome = CloseAllOutcome &
  Required<Pick<CloseAllOutcome, "cancellations" | "cancel_failed">> & {
    /** Pending orders a fresh read found afterwards, all of the account's; null when that read was skipped or failed. */
    orders_remaining: number | null;
  };

export type Action = Schemas["Action"];
export type Filling = Schemas["Filling"];
export type OrderType = Schemas["OrderType"];
/** The terminal an account runs in: `mt5`, `mt4` or `ctrader` (AccountView's `platform`). */
export type Platform = Schemas["Platform"];
export type PositionSide = Schemas["PositionSide"];
export type Settlement = Schemas["Settlement"];
export type Timeframe = Schemas["Timeframe"];
export type TypeTime = Schemas["TypeTime"];

// Refusals of the workspace's calls: copier, webhook, rules, journal and hosted EA.
/** A refusal from the gateway, before the call reaches the service behind it. */
export type GatewayError = Schemas["GatewayError"];
export type CopierRefusal = Schemas["CopierRefusal"];
export type WebhookRefusal = Schemas["WebhookRefusal"];
export type RuleRefusal = Schemas["RuleRefusal"];
export type JournalRefusal = Schemas["JournalRefusal"];
export type HostedEaRefusal = Schemas["HostedEaRefusal"];

// Trade copier answers.
export type Copier = Schemas["Copier"];
export type CopierAccount = Schemas["CopierAccount"];
export type CopierDeleted = Schemas["CopierDeleted"];
export type CopierFollower = Schemas["CopierFollower"];
export type CopierFollowerBrief = Schemas["CopierFollowerBrief"];
export type CopierFollowerLive = Schemas["CopierFollowerLive"];
export type CopierFollowerRemoved = Schemas["CopierFollowerRemoved"];
export type CopierFollowerSymbols = Schemas["CopierFollowerSymbols"];
export type CopierLast24h = Schemas["CopierLast24h"];
export type CopierList = Schemas["CopierList"];
export type CopierLotPreview = Schemas["CopierLotPreview"];
export type CopierLotPreviewRow = Schemas["CopierLotPreviewRow"];
export type CopierMasterLive = Schemas["CopierMasterLive"];
export type CopierPosition = Schemas["CopierPosition"];
export type CopierScorecard = Schemas["CopierScorecard"];
export type CopierStatus = Schemas["CopierStatus"];
export type CopierSummary = Schemas["CopierSummary"];
export type CopierSymbolBlock = Schemas["CopierSymbolBlock"];
export type CopierSymbolCounts = Schemas["CopierSymbolCounts"];
export type CopierSymbolFingerprint = Schemas["CopierSymbolFingerprint"];
export type CopierSymbolMapping = Schemas["CopierSymbolMapping"];
export type CopierSymbolSpec = Schemas["CopierSymbolSpec"];
export type CopyTrace = Schemas["CopyTrace"];
export type CopyTraceDetail = Schemas["CopyTraceDetail"];
export type CopyTracePage = Schemas["CopyTracePage"];
export type CopyTraceStep = Schemas["CopyTraceStep"];
/** A Follower's copy settings as a copier answers them, every field set. */
export type FollowerSettings = Schemas["FollowerSettings"];

// Trade copier requests: their enums are closed. CopierSizing and CopierPriceDistance are the
// request shapes; answers carry an open copy of each.
export type ChangeFollower = Schemas["ChangeFollower"];
export type CopierPriceDistance = Schemas["CopierPriceDistance"];
export type CopierSizing = Schemas["CopierSizing"];
export type CopierSymbolChoice = Schemas["CopierSymbolChoice"];
export type CreateCopier = Schemas["CreateCopier"];
export type CreateCopierFollower = Schemas["CreateCopierFollower"];
export type FollowerSettingsInput = Schemas["FollowerSettingsInput"];
export type PutFollowerSymbols = Schemas["PutFollowerSymbols"];
export type UpdateCopier = Schemas["UpdateCopier"];
export type PreviewCopierQuery = Query<"preview_copier">;
export type CopyTracesQuery = Query<"copy_traces">;
export type CopierScorecardQuery = Query<"copier_scorecard">;

// Webhook answers.
export type Webhook = Schemas["Webhook"];
export type WebhookAttempt = Schemas["WebhookAttempt"];
export type WebhookDeleted = Schemas["WebhookDeleted"];
export type WebhookDelivery = Schemas["WebhookDelivery"];
export type WebhookDeliveryAccount = Schemas["WebhookDeliveryAccount"];
export type WebhookDeliveryDetail = Schemas["WebhookDeliveryDetail"];
export type WebhookDeliveryEndpoint = Schemas["WebhookDeliveryEndpoint"];
export type WebhookDeliveryPage = Schemas["WebhookDeliveryPage"];
export type WebhookDeliveryRequest = Schemas["WebhookDeliveryRequest"];
export type WebhookEventType = Schemas["WebhookEventType"];
export type WebhookHealth = Schemas["WebhookHealth"];
export type WebhookList = Schemas["WebhookList"];
export type WebhookRotation = Schemas["WebhookRotation"];
export type WebhookStats = Schemas["WebhookStats"];
export type WebhookTestOutcome = Schemas["WebhookTestOutcome"];

// Webhook requests: their enums are closed. WebhookEventPattern is the request shape; a webhook's
// `events` in an answer is open.
export type ChangeWebhook = Schemas["ChangeWebhook"];
export type NewWebhook = Schemas["NewWebhook"];
export type WebhookEventPattern = Schemas["WebhookEventPattern"];
export type WebhookTestRequest = Schemas["WebhookTestRequest"];
export type WebhookDeliveriesQuery = Query<"webhook_deliveries">;

// Rule answers.
export type Rule = Schemas["Rule"];
export type RuleAccount = Schemas["RuleAccount"];
export type RuleAccountStatus = Schemas["RuleAccountStatus"];
export type RuleAttention = Schemas["RuleAttention"];
export type RuleDeleted = Schemas["RuleDeleted"];
export type RuleEngineAttention = Schemas["RuleEngineAttention"];
export type RuleExecution = Schemas["RuleExecution"];
export type RuleExecutionAccount = Schemas["RuleExecutionAccount"];
export type RuleExecutionLock = Schemas["RuleExecutionLock"];
export type RuleExecutionMetric = Schemas["RuleExecutionMetric"];
export type RuleExecutionPage = Schemas["RuleExecutionPage"];
export type RuleExecutionRule = Schemas["RuleExecutionRule"];
export type RuleExecutionShown = Schemas["RuleExecutionShown"];
export type RuleKillSwitch = Schemas["RuleKillSwitch"];
export type RuleKillSwitchLock = Schemas["RuleKillSwitchLock"];
export type RuleLifted = Schemas["RuleLifted"];
export type RuleList = Schemas["RuleList"];
export type RuleLock = Schemas["RuleLock"];
export type RuleMeter = Schemas["RuleMeter"];
export type RulePack = Schemas["RulePack"];
export type RulePackInput = Schemas["RulePackInput"];
export type RulePackList = Schemas["RulePackList"];
export type RulePackRule = Schemas["RulePackRule"];
export type RulePreview = Schemas["RulePreview"];
export type RuleSaved = Schemas["RuleSaved"];
export type RuleSavedAll = Schemas["RuleSavedAll"];
export type RuleShown = Schemas["RuleShown"];
export type RuleState = Schemas["RuleState"];
export type RuleStatus = Schemas["RuleStatus"];
export type RuleStatusList = Schemas["RuleStatusList"];
export type RuleSummary = Schemas["RuleSummary"];

// Rule requests: their enums are closed; answers carry an open copy of each.
export type ApplyRulePreset = Schemas["ApplyRulePreset"];
export type CloneRules = Schemas["CloneRules"];
export type CreateRule = Schemas["CreateRule"];
export type LiftRule = Schemas["LiftRule"];
export type ListRulesQuery = Query<"list_rules">;
export type PreviewRule = Schemas["PreviewRule"];
export type RuleAccountMeasure = Schemas["RuleAccountMeasure"];
export type RuleAccountScope = Schemas["RuleAccountScope"];
export type RuleAction = Schemas["RuleAction"];
export type RuleActionBreakeven = Schemas["RuleActionBreakeven"];
export type RuleActionClose = Schemas["RuleActionClose"];
export type RuleActionFlatten = Schemas["RuleActionFlatten"];
export type RuleActionLock = Schemas["RuleActionLock"];
export type RuleActionPartialClose = Schemas["RuleActionPartialClose"];
export type RuleActionSetLevels = Schemas["RuleActionSetLevels"];
export type RuleActionTrail = Schemas["RuleActionTrail"];
export type RuleBlackout = Schemas["RuleBlackout"];
export type RuleBlackoutDated = Schemas["RuleBlackoutDated"];
export type RuleBlackoutWeekly = Schemas["RuleBlackoutWeekly"];
export type RuleDailyFlat = Schemas["RuleDailyFlat"];
export type RuleDay = Schemas["RuleDay"];
export type RuleDefinition = Schemas["RuleDefinition"];
export type RuleDefinitionAccount = Schemas["RuleDefinitionAccount"];
export type RuleDefinitionPosition = Schemas["RuleDefinitionPosition"];
export type RuleOffsetMeasure = Schemas["RuleOffsetMeasure"];
export type RulePositionScope = Schemas["RulePositionScope"];
export type RuleReset = Schemas["RuleReset"];
export type RuleStage = Schemas["RuleStage"];
export type RuleStatusQuery = Query<"rule_status">;
export type RuleStopLevel = Schemas["RuleStopLevel"];
export type RuleTargetLevel = Schemas["RuleTargetLevel"];
export type RuleTemplate = Schemas["RuleTemplate"];
export type RuleTrailDistance = Schemas["RuleTrailDistance"];
export type RuleTrigger = Schemas["RuleTrigger"];
export type RuleWeekend = Schemas["RuleWeekend"];
export type RuleWhenConsistencyDynamic = Schemas["RuleWhenConsistencyDynamic"];
export type RuleWhenConsistencyTarget = Schemas["RuleWhenConsistencyTarget"];
export type RuleWhenDailyLoss = Schemas["RuleWhenDailyLoss"];
export type RuleWhenDailyProfit = Schemas["RuleWhenDailyProfit"];
export type RuleWhenDailyProfitPullback = Schemas["RuleWhenDailyProfitPullback"];
export type RuleWhenHeld = Schemas["RuleWhenHeld"];
export type RuleWhenMaxDrawdown = Schemas["RuleWhenMaxDrawdown"];
export type RuleWhenOpened = Schemas["RuleWhenOpened"];
export type RuleWhenOvertrading = Schemas["RuleWhenOvertrading"];
export type RuleWhenProfit = Schemas["RuleWhenProfit"];
export type RuleWhenSession = Schemas["RuleWhenSession"];
export type RuleWindow = Schemas["RuleWindow"];
export type UpdateRule = Schemas["UpdateRule"];
export type RuleExecutionsQuery = Query<"list_rule_executions">;

// Journal answers.
export type JournalAccount = Schemas["JournalAccount"];
export type JournalBreakdown = Schemas["JournalBreakdown"];
export type JournalCheckCount = Schemas["JournalCheckCount"];
export type JournalCheckedItem = Schemas["JournalCheckedItem"];
export type JournalCopy = Schemas["JournalCopy"];
export type JournalDay = Schemas["JournalDay"];
export type JournalDayNotes = Schemas["JournalDayNotes"];
export type JournalDayRule = Schemas["JournalDayRule"];
export type JournalDayShown = Schemas["JournalDayShown"];
export type JournalExcursion = Schemas["JournalExcursion"];
export type JournalFill = Schemas["JournalFill"];
export type JournalHold = Schemas["JournalHold"];
export type JournalMistake = Schemas["JournalMistake"];
export type JournalNotes = Schemas["JournalNotes"];
export type JournalPlaybook = Schemas["JournalPlaybook"];
export type JournalPlaybookCheck = Schemas["JournalPlaybookCheck"];
export type JournalPlaybookList = Schemas["JournalPlaybookList"];
export type JournalRatios = Schemas["JournalRatios"];
export type JournalRoutineItem = Schemas["JournalRoutineItem"];
export type JournalSessionNet = Schemas["JournalSessionNet"];
export type JournalSource = Schemas["JournalSource"];
export type JournalStats = Schemas["JournalStats"];
export type JournalTag = Schemas["JournalTag"];
export type JournalTagList = Schemas["JournalTagList"];
export type JournalTotals = Schemas["JournalTotals"];
export type JournalTrade = Schemas["JournalTrade"];
export type JournalTradeDetail = Schemas["JournalTradeDetail"];
export type JournalTradeEvent = Schemas["JournalTradeEvent"];
export type JournalTradePage = Schemas["JournalTradePage"];
export type JournalTradePlaybook = Schemas["JournalTradePlaybook"];
export type JournalTradeShown = Schemas["JournalTradeShown"];

// Journal requests: their enums are closed.
export type UpdateJournalDay = Schemas["UpdateJournalDay"];
export type UpdateJournalTrade = Schemas["UpdateJournalTrade"];
export type JournalDayQuery = Query<"journal_day">;
export type JournalStatsQuery = Query<"journal_stats">;
export type JournalTradesQuery = Query<"list_journal_trades">;

// Hosted EA answers.
export type EaAccountList = Schemas["EaAccountList"];
export type EaAccountSummary = Schemas["EaAccountSummary"];
export type EaBuild = Schemas["EaBuild"];
export type EaChange = Schemas["EaChange"];
export type EaChart = Schemas["EaChart"];
export type EaChartFailure = Schemas["EaChartFailure"];
export type EaChartLastEvent = Schemas["EaChartLastEvent"];
export type EaChartReport = Schemas["EaChartReport"];
export type EaCompileUrl = Schemas["EaCompileUrl"];
export type EaDataFile = Schemas["EaDataFile"];
export type EaDataFiles = Schemas["EaDataFiles"];
export type EaDetail = Schemas["EaDetail"];
export type EaEligibleAccount = Schemas["EaEligibleAccount"];
export type EaFile = Schemas["EaFile"];
export type EaGrantFile = Schemas["EaGrantFile"];
export type EaIndicator = Schemas["EaIndicator"];
export type EaLogLine = Schemas["EaLogLine"];
export type EaLogTail = Schemas["EaLogTail"];
export type EaPaymentDue = Schemas["EaPaymentDue"];
export type EaStartup = Schemas["EaStartup"];
export type EaTrial = Schemas["EaTrial"];
export type EaUploadGrants = Schemas["EaUploadGrants"];

// Hosted EA requests: their enums are closed.
export type AttachHostedEa = Schemas["AttachHostedEa"];
export type CreateEaCompileUrl = Schemas["CreateEaCompileUrl"];
export type CreateEaUploads = Schemas["CreateEaUploads"];
export type EaAction = Schemas["EaAction"];
export type EaAutoTrading = Schemas["EaAutoTrading"];
export type EaChartEdit = Schemas["EaChartEdit"];
export type EaChartInput = Schemas["EaChartInput"];
export type EaDataFileCommit = Schemas["EaDataFileCommit"];
export type EaDataFileRef = Schemas["EaDataFileRef"];
export type EaFileRef = Schemas["EaFileRef"];
export type EaReplace = Schemas["EaReplace"];
export type EaRollback = Schemas["EaRollback"];
export type EaUploadFile = Schemas["EaUploadFile"];
export type EaUrls = Schemas["EaUrls"];
export type HostedEaLogKind = operations["get_hosted_ea_logs"]["parameters"]["path"]["kind"];
export type HostedEaLogsQuery = Query<"get_hosted_ea_logs">;

// The compile and upload services' files and answers. They are not in the API document, so these
// types are written by hand.

/** A file for `hostedEas.uploadFiles`. */
export interface EaFileToUpload {
  /** The file's name with its extension, such as `TrendBot.ex5`. */
  name: string;
  kind: EaUploadFile["kind"];
  content: Uint8Array;
}

/** The upload service's answer to a file it checked, scanned and kept. */
export interface EaFileScan {
  status: "clean" | (string & {});
  sha256: string;
}

/** What `hostedEas.uploadFiles` uploaded. Both lists are in the order the files were given. */
export interface EaUploaded {
  /** The upload's id, for `attach`, `replace` or `commitDataFile`. */
  upload: string;
  /** When the upload's grants stop working. */
  expires_at: string;
  /** Each file as `attach` and `replace` take it. `commitDataFile` takes it with a `path` added. */
  files: EaFileRef[];
  scans: EaFileScan[];
}

/** A source file for `hostedEas.compile`. */
export interface EaSourceFile {
  /** Its relative path, such as `Experts/TrendBot.mq5`. */
  name: string;
  /** A `.mq5`, `.mq4` or `.mqh` file, a resource, or a `.zip` of them. */
  content: Uint8Array;
}

interface EaCompileSources {
  sources: EaSourceFile[];
  /** The file to compile, by its name among the sources. Needed only when several could be. */
  entry_file?: string;
}

/**
 * What `hostedEas.compile` takes: the sources, and either the `platform`, to get a grant for this one
 * compile, or a `grant` from `createCompileUrl`, to use one for every compile until it expires.
 */
export type EaCompileInput =
  | (EaCompileSources & { platform: CreateEaCompileUrl["platform"]; grant?: never })
  | (EaCompileSources & { grant: EaCompileUrl; platform?: never });

/** A message of the compiler's. */
export interface EaDiagnostic {
  /** The path as you sent it, or `Include/...` for the standard library. */
  file: string;
  /** `line`, `column` and `code` are null when the compiler doesn't say. */
  line: number | null;
  column: number | null;
  severity: "error" | "warning" | (string & {});
  code: number | null;
  message: string;
}

/** What the source asks for before it runs, read from the entry file and the headers it includes. */
export interface EaSourceAnalysis {
  inputs: EaSourceInput[];
  /** The `https://host[:port]` origins it calls with `WebRequest`. */
  web_requests: string[];
  /** Whether it calls an address that can't be read from the source. */
  has_dynamic_web_request: boolean;
  /** The indicators it loads with `iCustom`. */
  custom_indicators: string[];
  has_magic_input: boolean;
  preflight_warnings: EaPreflightWarning[];
}

export interface EaSourceInput {
  name: string;
  mql_type: string;
  default: string;
  label: string | null;
  group: string | null;
  /** The choices of an enum input. */
  options: EaSourceInputOption[] | null;
}

export interface EaSourceInputOption {
  value: string;
  name: string;
  label: string | null;
}

export interface EaPreflightWarning {
  code:
    | "web_request_detected"
    | "dynamic_web_request"
    | "non_https_web_request"
    | "custom_indicator_detected"
    | "indicator_in_subfolder"
    | "missing_magic_input"
    | (string & {});
  message: string;
}

interface EaCompileReport {
  /** The file it compiled, by the path you sent. */
  entry_file: string;
  /** The compiler's totals, which also count what `diagnostics` leaves out. */
  errors: number;
  warnings: number;
  /** Errors first, at most 200. */
  diagnostics: EaDiagnostic[];
  compile_ms: number;
  analysis?: EaSourceAnalysis;
}

export interface EaCompiled extends EaCompileReport {
  status: "compiled";
  /** The program's name, such as `TrendBot.ex5`. */
  file: string;
  /** Whether it imports a Windows DLL: it can be downloaded, but not hosted. */
  dll_import: boolean;
  size: number;
  sha256: string;
  /** A secret: whoever has it can download the program until `expires_at`. */
  download_url: string;
  expires_at: string;
}

export interface EaCompileFailed extends EaCompileReport {
  status: "failed";
}

/** What compiling came to. Source with errors in it is an answer too: `status` is then `failed`. */
export type EaCompileResult = EaCompiled | EaCompileFailed;
