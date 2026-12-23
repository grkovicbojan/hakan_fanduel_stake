import { chunkBytes } from "../../../../shared/media.mjs";

// Advance only on acknowledgement. Replaying an identical chunk is safe,
// including a final chunk whose HTTP response was lost.
export async function sendOriginal(file, progress, send, report) {
  while (progress.offset < file.size) {
    const offset = progress.offset;
    const end = Math.min(offset + chunkBytes, file.size);
    const blob = file.slice(offset, end, "application/octet-stream");
    for (let attempt = 0; ; attempt++) {
      try {
        if (end === file.size) report("Verifying original…");
        const result = await send("/media/" + progress.id + "/chunk?offset=" + offset, blob);
        if (result.offset !== end || (end === file.size && !result.sha256)) {
          throw Error("Unexpected upload acknowledgement.");
        }
        progress.offset = end;
        report(Math.floor(100 * end / file.size) + "% uploaded");
        break;
      } catch (error) {
        if (attempt === 2 || (error.status && error.status < 500 && error.status !== 429)) throw error;
        report("Retrying upload…");
        await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
      }
    }
  }
}
