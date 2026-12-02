import { t, translateError } from "../i18n/core";
import type { Request, Reply } from "../contracts/messages";
export async function rpc<T>(request: Request): Promise<T> {
  const reply = (await chrome.runtime.sendMessage(request)) as
    Reply<T> | undefined;
  if (!reply) throw Error(t("扩展未响应，请重新打开面板"));
  if (!reply.ok) throw Error(translateError(reply.error));
  return reply.data;
}
