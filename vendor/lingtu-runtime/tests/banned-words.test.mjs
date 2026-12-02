import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const {createBackend}=createRequire(import.meta.url)('../electron/backend.cjs');

test('ignores retired rules files and rejects the retired write command', async () => {
 const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lingtu-legacy-rules-'));
 const legacy = path.join(dataDir, 'ai-banned-words.json');
 const rules = [{word: '颜色', replacement: '其他'}];
 try {
  for (const content of [JSON.stringify({version: 1, rules}), 'malformed']) {
   fs.writeFileSync(legacy, content);
   const backend = createBackend({dataDir, aiClient: {reply: async () => ({reply: '颜色'})}});
   try {
    assert.equal('bannedWords' in backend.snapshot(), false);
    assert.equal('bannedWords' in backend.engine.getConfig('any').safety, false);
    const result = await backend.execute({action: 'start-training', values: {question: '哪种颜色？', history: []}});
    assert.deepEqual(result.data, {reply: '颜色'});
    await assert.rejects(() => backend.execute({action: 'save-banned-words', values: {rules}}));
    assert.equal(fs.readFileSync(legacy, 'utf8'), content);
   } finally { backend.dispose(); }
  }
 } finally { fs.rmSync(dataDir, {recursive: true, force: true}); }
});
