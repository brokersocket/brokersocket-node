// The Journal calls: workspace-wide, under /v1/journal.

import type { CallOptions } from "./client.js";
import { type ControlContext, queryString, segment, type WriteOptions } from "./control.js";
import type {
  JournalDayQuery,
  JournalDayShown,
  JournalPlaybookList,
  JournalStats,
  JournalStatsQuery,
  JournalTagList,
  JournalTradePage,
  JournalTradeShown,
  JournalTradesQuery,
  UpdateJournalDay,
  UpdateJournalTrade,
} from "./types.js";

/**
 * The workspace's Journal: `client.journal`.
 *
 * Reads are retried like any other read. Changes (updateTrade and updateDay) are sent once and never
 * retried: when one fails with no answer, or with a 5xx, it may still have been made. They write a
 * trade's review and a day's notes, never anything at the broker.
 */
export class Journal {
  readonly #send: ControlContext["send"];

  /** Use `client.journal` rather than this. */
  constructor(context: ControlContext) {
    this.#send = context.send;
  }

  #read<T>(path: string, options: CallOptions | undefined): Promise<T> {
    return this.#send({ call: "read", method: "GET", path: `/v1/journal${path}` }, options) as Promise<T>;
  }

  #update<T>(path: string, body: unknown, options: WriteOptions | undefined): Promise<T> {
    return this.#send({ call: "write", method: "PATCH", path: `/v1/journal${path}`, body }, options) as Promise<T>;
  }

  /** A page of the trades that pass the filters, newest first, with the totals of all of them. */
  async trades(query?: JournalTradesQuery, options?: CallOptions): Promise<JournalTradePage> {
    return this.#read(`/trades${queryString(query)}`, options);
  }

  /** One trade in full: its fills, what happened to it, its checklist, notes and copies. */
  async trade(id: string, options?: CallOptions): Promise<JournalTradeShown> {
    return this.#read(`/trades/${segment("The trade id", id)}`, options);
  }

  /**
   * Changes a trade's review: its playbook and checklist, grade, tags, notes and risk, and whether it
   * is reviewed. A field left out keeps its value, and a note is replaced whole.
   */
  async updateTrade(id: string, body: UpdateJournalTrade, options?: WriteOptions): Promise<JournalTradeShown> {
    return this.#update(`/trades/${segment("The trade id", id)}`, body, options);
  }

  /** The statistics of the closed trades that pass the filters. Money is null across several currencies. */
  async stats(query?: JournalStatsQuery, options?: CallOptions): Promise<JournalStats> {
    return this.#read(`/stats${queryString(query)}`, options);
  }

  /** Every playbook, with its checklist and the figures of the trades that used it. */
  async playbooks(options?: CallOptions): Promise<JournalPlaybookList> {
    return this.#read("/playbooks", options);
  }

  /** Every tag, with the id that tags and filters trades. */
  async tags(options?: CallOptions): Promise<JournalTagList> {
    return this.#read("/tags", options);
  }

  /** One local date (`YYYY-MM-DD`): the trades that closed on it, what rules did, the routine and notes. */
  async day(date: string, query?: JournalDayQuery, options?: CallOptions): Promise<JournalDayShown> {
    return this.#read(`/days/${segment("The date", date)}${queryString(query)}`, options);
  }

  /**
   * Writes a date's premarket and debrief notes and checks off its routine. A field left out keeps its
   * value. The notes and routine are the workspace's: `query` only chooses what the answer shows.
   */
  async updateDay(
    date: string,
    body: UpdateJournalDay,
    query?: JournalDayQuery,
    options?: WriteOptions,
  ): Promise<JournalDayShown> {
    return this.#update(`/days/${segment("The date", date)}${queryString(query)}`, body, options);
  }
}
