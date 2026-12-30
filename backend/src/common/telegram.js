import { phase2Events as categories } from '../../../shared/notificationRules.mjs';

const channels = ["internal", "premium"];
export function telegramConfig(channel, config = process.env) {
  if (!channels.includes(channel)) return null;
  const prefix = "P2_" + channel.toUpperCase();
  const token = config[prefix + "_BOT_TOKEN"], chat = config[prefix + "_CHAT_ID"];
  if (!token || !chat) return null;
  const events = (config[prefix + "_EVENTS"] ?? "").split(",").map(s => s.trim()).filter(k => Object.hasOwn(categories, k));
  return { token, chat, events };
}
export function destinations() {
  return channels.filter(channel => telegramConfig(channel));
}

export async function telegram(channel, text, file, send = fetch) {
  const cfg = telegramConfig(channel);
  if (!cfg) throw Error("Telegram is not configured");
  return sendTelegram(cfg, text, file, send);
}

export async function sendTelegram(cfg, text, file, send = fetch, presentation) {
  const data = new FormData();
  data.set("chat_id", cfg.chat);
  if (presentation) {
    data.set('parse_mode','HTML');
    if (presentation.keyboard) data.set('reply_markup',JSON.stringify(presentation.keyboard));
  }
  if (presentation?.photo) {
    data.set('photo',new Blob([presentation.photo],{type:'image/jpeg'}),'value.jpg');
    if (presentation.caption) data.set('caption',presentation.caption);
  } else if (file) {
    data.set("caption", text.slice(0, 1000));
    data.set("document", new Blob([file.original], { type: file.mime }), file.id + "." + file.ext);
  } else {
    data.set("text", text.slice(0, 4000));
    data.set("link_preview_options", JSON.stringify({is_disabled:true}));
    data.set("disable_web_page_preview", "true");
  }
  const method = presentation?.photo ? "sendPhoto" : file ? "sendDocument" : "sendMessage";
  // A transport exception can contain the URL, which includes the bot token.
  let status;
  try {
    const response = await send("https://api.telegram.org/bot" + cfg.token + "/" + method, {
      method: "POST", body: data, signal: AbortSignal.timeout(file ? 60000 : 10000), redirect: "error"
    });
    status = response.status;
    if (response.ok && (await response.json()).ok) return;
  } catch { /* Never expose an upstream error or response body. */ }
  // Only a definite rejection is safe to retry as text. A timeout may
  // already have delivered the photo.
  if (presentation?.photo && [400,413].includes(status) && !presentation.expired()) {
    return sendTelegram(cfg,text,null,send,{keyboard:presentation.keyboard});
  }
  const reason = {
    400: "Check the chat ID and start the bot in Telegram first.",
    401: "Check the bot token.", 404: "Check the bot token.",
    403: "The bot cannot send to this chat. Check its permissions.",
    429: "Too many requests. Try again later."
  }[status] || "Check the bot and try again.";
  throw Object.assign(new Error("Telegram delivery failed. " + reason), { statusCode: status });
}
