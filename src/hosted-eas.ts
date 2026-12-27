// The Hosted EA calls, under /v1/ea, and the helpers that send files to the compile and upload services.

import type { CallOptions, CallSpec } from "./client.js";
import { type ControlContext, queryString, segment, type WriteOptions } from "./control.js";
import { BrokersocketError } from "./errors.js";
import type {
  AttachHostedEa,
  CreateEaCompileUrl,
  CreateEaUploads,
  EaAccountList,
  EaAction,
  EaAutoTrading,
  EaChange,
  EaChartEdit,
  EaChartInput,
  EaCompileInput,
  EaCompileResult,
  EaCompileUrl,
  EaDataFileCommit,
  EaDataFiles,
  EaDetail,
  EaFileRef,
  EaFileScan,
  EaFileToUpload,
  EaLogTail,
  EaReplace,
  EaRollback,
  EaUploaded,
  EaUploadGrants,
  EaUrls,
  HostedEaLogKind,
  HostedEaLogsQuery,
} from "./types.js";

/**
 * The Expert Advisors the workspace's MT5 and MT4 accounts host: `client.hostedEas`.
 *
 * Reads are retried like any other read, and so is `downloadCompiled`. Changes are sent once and never
 * retried, and so are a grant, a compile and a file sent to be scanned. When a change fails with no
 * answer, or with a 5xx (`503 host_unavailable` included), it may still have been made: read the
 * account back before sending it again.
 *
 * Most changes restart the account's terminal, which stops all of its EAs for a moment. Open positions
 * stay open.
 */
export class HostedEas {
  readonly #context: ControlContext;

  /** Use `client.hostedEas` rather than this. */
  constructor(context: ControlContext) {
    this.#context = context;
  }

  #call<T>(spec: CallSpec, options: CallOptions | undefined): Promise<T> {
    // A hosted EA call can wait on the account's host, for up to 90 seconds at the gateway.
    const timeoutMs = options?.timeoutMs ?? this.#context.controlTimeoutMs;
    return this.#context.send(spec, { ...options, timeoutMs }) as Promise<T>;
  }

  #read<T>(path: string, options: CallOptions | undefined): Promise<T> {
    return this.#call<T>({ call: "read", method: "GET", path: `/v1/ea${path}` }, options);
  }

  #write<T>(method: CallSpec["method"], path: string, body: unknown, options: WriteOptions | undefined): Promise<T> {
    const spec: CallSpec = { call: "write", method, path: `/v1/ea${path}` };
    if (body !== undefined) spec.body = body;
    return this.#call<T>(spec, options);
  }

  /** The accounts that host EAs, and the eligible ones that don't yet. */
  async list(options?: CallOptions): Promise<EaAccountList> {
    return this.#read("/accounts", options);
  }

  /** One account's hosted state: its status, EAs with their builds and charts, and indicators. */
  async get(account: string, options?: CallOptions): Promise<EaDetail> {
    return this.#read(accountPath(account), options);
  }

  /** The newest lines of the account's `experts` or `journal` log, oldest first. */
  async logs(
    account: string,
    kind: HostedEaLogKind,
    query?: HostedEaLogsQuery,
    options?: CallOptions,
  ): Promise<EaLogTail> {
    return this.#read(`${accountPath(account)}/logs/${segment("The log kind", kind)}${queryString(query)}`, options);
  }

  /**
   * A grant to compile source with for 15 minutes, as often as you like: pass the whole answer to
   * `compile`. The grant is a secret.
   */
  async createCompileUrl(body: CreateEaCompileUrl, options?: WriteOptions): Promise<EaCompileUrl> {
    return this.#write("POST", "/compile-url", body, options);
  }

  /** A 30-minute grant to upload each file with. `uploadFiles` does this and sends the files too. */
  async createUploadUrl(account: string, body: CreateEaUploads, options?: WriteOptions): Promise<EaUploadGrants> {
    return this.#write("POST", `${accountPath(account)}/uploads`, body, options);
  }

  /**
   * Attaches an uploaded EA, with its indicators, WebRequest URLs and charts. A chart trades only with
   * `allow_trading: true`; without it, it only observes. The answer's `file_id` is the EA's id.
   */
  async attach(account: string, body: AttachHostedEa, options?: WriteOptions): Promise<EaChange> {
    return this.#write("POST", `${accountPath(account)}/files`, body, options);
  }

  /** Replaces an EA's build with an uploaded one. Its charts, inputs and trading switches stay. */
  async replace(account: string, file: string, body: EaReplace, options?: WriteOptions): Promise<EaChange> {
    return this.#write("POST", `${filePath(account, file)}/replace`, body, options);
  }

  /** Goes back to a build in the EA's history, by its `sha256`; `{}` is the newest one before this. */
  async rollback(account: string, file: string, body: EaRollback, options?: WriteOptions): Promise<EaChange> {
    return this.#write("POST", `${filePath(account, file)}/rollback`, body, options);
  }

  /** Sets every HTTPS origin the EA may call with `WebRequest`. */
  async updateUrls(account: string, file: string, body: EaUrls, options?: WriteOptions): Promise<EaChange> {
    return this.#write("PUT", `${filePath(account, file)}/urls`, body, options);
  }

  /** Deletes an EA with its charts, and the indicators no other EA uses. Open positions stay open. */
  async delete(account: string, file: string, options?: WriteOptions): Promise<EaChange> {
    return this.#write("DELETE", filePath(account, file), undefined, options);
  }

  /** Runs an EA on another chart. It trades only with `allow_trading: true`. */
  async attachChart(account: string, file: string, body: EaChartInput, options?: WriteOptions): Promise<EaChange> {
    return this.#write("POST", `${filePath(account, file)}/charts`, body, options);
  }

  /** Changes a chart; a field left out stays. `inputs` are merged in, unless `replace_inputs` is true. */
  async updateChart(account: string, chart: string, body: EaChartEdit, options?: WriteOptions): Promise<EaChange> {
    return this.#write("PUT", chartPath(account, chart), body, options);
  }

  /** Takes the EA off one chart. The EA stays on the account, and open positions stay open. */
  async deleteChart(account: string, chart: string, options?: WriteOptions): Promise<EaChange> {
    return this.#write("DELETE", chartPath(account, chart), undefined, options);
  }

  /** Turns AutoTrading on or off for the account's whole terminal. */
  async updateAutoTrading(account: string, body: EaAutoTrading, options?: WriteOptions): Promise<EaChange> {
    return this.#write("PUT", `${accountPath(account)}/autotrading`, body, options);
  }

  /** Pauses, resumes or restarts all of the account's EAs. */
  async control(account: string, body: EaAction, options?: WriteOptions): Promise<EaChange> {
    return this.#write("POST", `${accountPath(account)}/actions`, body, options);
  }

  /** The files in the terminal's `Files` folder, by path. */
  async dataFiles(account: string, options?: CallOptions): Promise<EaDataFiles> {
    return this.#read(`${accountPath(account)}/data-files`, options);
  }

  /** Puts an uploaded data file in the terminal's `Files` folder, replacing one already there. */
  async commitDataFile(account: string, body: EaDataFileCommit, options?: WriteOptions): Promise<EaChange> {
    return this.#write("POST", `${accountPath(account)}/data-files`, body, options);
  }

  /** The bytes of a file in the terminal's `Files` folder, by its path there. */
  async readDataFile(account: string, path: string, options?: CallOptions): Promise<Uint8Array> {
    const spec: CallSpec = { call: "read", method: "GET", path: dataFilePath(account, path), successBytes: true };
    return this.#call(spec, options);
  }

  /** Deletes a file from the terminal's `Files` folder, by its path there. */
  async deleteDataFile(account: string, path: string, options?: WriteOptions): Promise<EaChange> {
    return this.#call({ call: "write", method: "DELETE", path: dataFilePath(account, path) }, options);
  }

  /**
   * Uploads files to be checked and scanned for malware: programs together, or one data file on its
   * own. Nothing is attached yet: pass the answer's `upload` and `files` to `attach`, `replace` or
   * `commitDataFile`.
   *
   * The files are sent one at a time. One that is refused raises its error, and those after it are not
   * sent. `timeoutMs` is for each request, not for them all.
   */
  async uploadFiles(account: string, files: EaFileToUpload[], options?: WriteOptions): Promise<EaUploaded> {
    const copies = copyFiles("files", files);
    const declared = await Promise.all(
      copies.map(async ({ name, kind, content }) => ({
        name,
        kind,
        size: content.length,
        sha256: await sha256Hex(content),
      })),
    );
    const granted = await this.createUploadUrl(account, { files: declared }, options);
    const path = `${serviceUrl("The upload URL", granted.url).replace(/\/+$/, "")}/v1/files`;
    const uploads = copies.map(({ content }, i) => ({ grant: usableGrant(granted.files[i]?.grant), body: content }));
    const scans: EaFileScan[] = [];
    for (const service of uploads) {
      scans.push(await this.#call<EaFileScan>({ call: "write", method: "PUT", path, service }, options));
    }
    // Only what `attach` and `replace` take: the API refuses a field it doesn't know.
    const refs = declared.map(({ name, size, sha256 }): EaFileRef => ({ name, size, sha256 }));
    return { upload: granted.upload, expires_at: granted.expires_at, files: refs, scans };
  }

  /**
   * Compiles MQL5 or MQL4 source. Source with errors in it is an answer, with `status` `failed` and the
   * compiler's `diagnostics`, not an error.
   *
   * With a `platform`, each call gets its own grant. To compile again and again while fixing the source,
   * pass one `grant` from `createCompileUrl`: it works for 15 minutes. `timeoutMs` is for each request.
   */
  async compile(input: EaCompileInput, options?: WriteOptions): Promise<EaCompileResult> {
    const { sources, entry_file, platform, grant } = input;
    if ((platform == null) === (grant == null)) {
      throw new TypeError("compile takes either a platform or a grant");
    }
    const form = new FormData();
    for (const { name, content } of copyFiles("sources", sources)) form.append("source", new Blob([content]), name);
    if (entry_file != null) form.append("entry_file", entry_file);

    const granted = grant ?? (await this.createCompileUrl({ platform }, options));
    const path = serviceUrl("The grant's compile_url", granted.compile_url);
    const service = { grant: usableGrant(granted.grant), body: form };
    return this.#call({ call: "write", method: "POST", path, service }, options);
  }

  /**
   * The bytes of a compiled program, from the `download_url` of `compile`'s answer. The link works for
   * 15 minutes, then answers `404 not_found`. It takes no key, so it is a secret itself.
   */
  async downloadCompiled(downloadUrl: string, options?: CallOptions): Promise<Uint8Array> {
    const path = serviceUrl("The download URL", downloadUrl);
    return this.#call({ call: "read", method: "GET", path, successBytes: true, service: { grant: null } }, options);
  }
}

function accountPath(account: string): string {
  return `/accounts/${segment("The account id", account)}`;
}

function filePath(account: string, file: string): string {
  return `${accountPath(account)}/files/${segment("The EA's file id", file)}`;
}

function chartPath(account: string, chart: string): string {
  return `${accountPath(account)}/charts/${segment("The chart id", chart)}`;
}

function dataFilePath(account: string, path: string): string {
  return `/v1/ea${accountPath(account)}/data-files/content${queryString({ path })}`;
}

/** The files with their contents copied, so that what is sent is what was hashed. */
function copyFiles<File extends { name: string; content: Uint8Array }>(argument: string, files: File[]) {
  if (!Array.isArray(files) || files.length === 0) throw new TypeError(`${argument} must have at least one file`);
  return files.map((file, i) => {
    if (typeof file?.name !== "string" || file.name === "") {
      throw new TypeError(`${argument}[${i}].name must be a non-empty string`);
    }
    if (!(file.content instanceof Uint8Array)) throw new TypeError(`${argument}[${i}].content must be a Uint8Array`);
    return { ...file, content: new Uint8Array(file.content) };
  });
}

async function sha256Hex(content: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", content);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A service's URL. The errors here don't show it: a download URL is a secret. */
function serviceUrl(name: string, value: unknown): string {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : undefined;
  // fetch refuses a URL with a username or password, quoting it.
  if (!url || !/^https?:$/.test(url.protocol) || url.username !== "" || url.password !== "") {
    throw new TypeError(`${name} must be an http or https URL`);
  }
  return value as string;
}

/** A grant that a header can carry. Checked here because fetch's header errors quote the value. */
function usableGrant(grant: unknown): string {
  if (typeof grant !== "string" || !/^[\x21-\x7e]+$/.test(grant)) {
    throw new BrokersocketError("A grant is missing, or has characters that a grant never has.");
  }
  return grant;
}
