import assert from "node:assert/strict";
import test from "node:test";
import { chunkBytes, maxMediaBytes } from "../../shared/media.mjs";
import { sendOriginal } from "../../frontend/src/projects/tipico-phase-2/upload.js";

test("the mobile uploader slices a 500 MiB file and requires the final digest", async () => {
  const parts = [];
  const file = { size:maxMediaBytes, slice:(start,end,type) => ({ start,end,type }) };
  const progress = { id:"video",offset:0 };
  await sendOriginal(file,progress,async (path,part) => {
    assert.equal(path,"/media/video/chunk?offset="+progress.offset);
    assert.equal(part.start,progress.offset);
    assert.equal(part.type,"application/octet-stream");
    assert.ok(part.end-part.start <= chunkBytes);
    parts.push(part);
    return { offset:part.end,sha256:part.end === file.size ? "digest" : undefined };
  },()=>{});
  assert.equal(parts.length,Math.ceil(file.size/chunkBytes));
  assert.equal(progress.offset,524288000);
});

test("resuming an interruption never repeats an acknowledged chunk", async () => {
  const file = new Blob([new Uint8Array(chunkBytes + 5)]);
  const progress = { id:"test",offset:0 };
  const paths = [];
  await assert.rejects(sendOriginal(file,progress,async path=>{
    paths.push(path);
    if (progress.offset) throw Object.assign(new Error("rejected"),{status:409});
    return { offset:chunkBytes };
  },()=>{}),/rejected/);
  assert.equal(progress.offset,chunkBytes);
  await sendOriginal(file,progress,async (path,part)=>{
    paths.push(path);
    assert.equal(part.size,5);
    return { offset:file.size, sha256:"digest" };
  },()=>{});
  assert.equal(paths[1],paths[2]);
  assert.equal(progress.offset,file.size);
});
