// Older extensions appended the original site's menu and tab names.
// Keep the observation and timestamp without exposing localized page text.
export function englishLogLine(line) {
  return String(line).replace(/(No player section on the game page\.)\s*Sections:.*/i, "$1");
}
