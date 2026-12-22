// CloudMail template v1. Only these fixed routes can receive credentials.
const integer = (minimum = 1, maximum = Number.MAX_SAFE_INTEGER) =>
  ({ type: "integer", minimum, maximum });
const string = (maxLength: number, minLength = 1) => ({ type: "string", minLength, maxLength });
const enumOf = (...values: (string | number)[]) =>
  ({ type: typeof values[0] === "number" ? "integer" : "string", enum: values });
const array = (items: Schema, maxItems: number) => ({ type: "array", items, minItems: 1, maxItems });
const object = (properties: Record<string, Schema>, required: string[] = []) =>
  ({ type: "object", properties, required, additionalProperties: false });
interface Schema {
  type: string;
  enum?: (string | number)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
}
export const email = { ...string(254), format: "email" };
const ids = array(integer(), 50);
const flag = enumOf(0, 1);
const page = { emailId: integer(), size: integer(1, 50), timeSort: flag, full: flag };
const attachment = object({
  filename: string(255), content: string(400_000), contentType: string(120), size: integer(0, 300_000),
}, ["filename", "content"]);

function operation(method: string, route: string, properties: Record<string, Schema> = {}, required: string[] = [], fields = "") {
  return { method, route, schema: object(properties, required), fields: fields.split(" ").filter(Boolean) };
}

const mailFields = "id emailId accountId accountEmail userEmail sendEmail receiveEmail toEmail cc bcc subject name type status unread isDel isStar userId createTime sendTime receiveTime";
export const operations = {
  identity: operation("GET", "my/loginUserInfo", {}, [], "id userId email name type roleId permKeys sendCount accountCount role account accountId sendType userType"),
  list_email: operation("GET", "email/list", {
    ...page, accountId: integer(), type: flag, allReceive: enumOf(0),
  }, ["accountId"], mailFields),
  send_email: operation("POST", "email/send", {
    accountId: integer(), receiveEmail: array(email, 50), subject: string(998), content: string(100_000),
    text: string(100_000, 0), name: string(254), sendType: enumOf("", "reply", "forward"),
    emailId: integer(), attachments: array(attachment, 10),
  }, ["accountId", "receiveEmail", "subject", "content"], "id emailId accountId sendEmail status"),
  delete_email: operation("DELETE", "email/delete", { accountId: integer(), emailIds: ids }, ["accountId", "emailIds"]),
  list_accounts: operation("GET", "account/list", {
    size: integer(1, 30), accountId: integer(), lastSort: integer(0),
  }, [], "id accountId email name userId sort allReceive isDel createTime"),
  add_account: operation("POST", "account/add", { email, token: string(4096) }, ["email"], "id accountId email name userId sort addVerifyOpen"),
  delete_account: operation("DELETE", "account/delete", { accountId: integer() }, ["accountId"]),
  list_users: operation("GET", "user/list", {
    num: integer(), size: integer(1, 50), email: string(254), timeSort: flag, status: enumOf(-1, 0, 1), isDel: flag,
  }, [], "id userId email name status isDel roleId ip device createTime loginTime sendCount receiveCount username avatar platform trustLevel sendAction hasPerm sendType"),
  add_user: operation("POST", "user/add", { email, password: string(256, 6) }, ["email", "password"]),
  set_user_status: operation("PUT", "user/setStatus", { userId: integer(), status: flag }, ["userId", "status"]),
  delete_users: operation("DELETE", "user/delete", { userIds: ids }, ["userIds"]),
  list_all_email: operation("GET", "allEmail/list", {
    ...page, type: enumOf("all", "receive", "send", "delete", "noone"), name: string(254), subject: string(998),
    userEmail: string(254), accountEmail: string(254),
  }, [], mailFields),
  delete_all_email: operation("DELETE", "allEmail/delete", { emailIds: ids }, ["emailIds"]),
  list_reg_keys: operation("GET", "regKey/list", { code: string(128) }, [], "id regKeyId code roleId roleName userId count expireTime createTime createEmail"),
  add_reg_key: operation("POST", "regKey/add", {
    code: string(128), roleId: integer(), count: integer(), expireTime: string(64),
  }, ["code", "roleId", "count", "expireTime"]),
  reg_key_history: operation("GET", "regKey/history", { regKeyId: integer() }, ["regKeyId"], "id email userEmail createTime registerTime"),
  delete_reg_keys: operation("DELETE", "regKey/delete", { regKeyIds: ids }, ["regKeyIds"]),
};

export type Operation = keyof typeof operations;
export const operationNames = Object.keys(operations) as Operation[];
export function isOperation(value: string): value is Operation {
  return Object.hasOwn(operations, value);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function valid(schema: Schema & { format?: string }, value: unknown): boolean {
  if (schema.enum) return schema.enum.some((item) => item === value);
  if (schema.type === "integer") return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= schema.minimum! && value <= schema.maximum!;
  if (schema.type === "string") return typeof value === "string" && value.length >= schema.minLength! &&
    value.length <= schema.maxLength! && (schema.format !== "email" || /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value));
  if (schema.type === "array") return Array.isArray(value) && value.length >= schema.minItems! &&
    value.length <= schema.maxItems! && value.every((item) => valid(schema.items!, item));
  const record = asRecord(value);
  return !!record && schema.required!.every((key) => Object.hasOwn(record, key)) &&
    Object.keys(record).every((key) => Object.hasOwn(schema.properties!, key) && valid(schema.properties![key]!, record[key]));
}

export function validArguments(operation: Operation, args: Record<string, unknown>): boolean {
  if (!valid(operations[operation].schema, args)) return false;
  if (operation === "send_email") {
    if (args.sendType === "reply" && !args.emailId) return false;
    if ((String(args.content).match(/<img\b/gi) || []).length > 10) return false;
    const attachments = args.attachments as { content: string }[] | undefined;
    if (attachments?.some(({ content }) => content.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(content))) return false;
  }
  return operation !== "add_reg_key" || Number.isFinite(Date.parse(String(args.expireTime)));
}
