// File size is independent of the reverse proxy's per-request body limit.
export const maxMediaMiB = 500;
export const maxMediaBytes = maxMediaMiB * 1024 * 1024;
export const chunkBytes = 768 * 1024;
// The hosted Telegram Bot API has a separate sendDocument limit.
export const telegramBytes = 50 * 1024 * 1024;
