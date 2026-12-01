// Manual browser QA only. No model, credentials, or production notes are used.
import express from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../server/app';

const directory = await mkdtemp(path.join(tmpdir(), 'flutter-browser-test-'));
const app = createApp(directory, async (input, signal, stage, preview) => {
  if (input.intent === 'ambient') return null;
  stage('Reading the selected passage…');
  const message = input.selection
    ? `This is a controlled test response about “${input.selection}”. The original passage stays in your note while we explore the idea beside it.`
    : 'This is a controlled streaming example. You can keep writing while the reply arrives, stop it, or return home without losing your note.';
  await delay(500, undefined, { signal });
  for (let length = 12; length < message.length; length += 12) {
    preview?.(message.slice(0, length));
    await delay(350, undefined, { signal });
    if (input.prompt.includes('disconnect') && length > 48) throw new Error('Simulated disconnect');
  }
  return { message, mode: 'offline', blocks: [{ type: 'math', content: 'L_{next} \\geq L' }] };
});
app.use(express.static(path.resolve('dist')));
const server = app.listen(3001, '127.0.0.1', () =>
  console.log('Controlled QA preview: http://127.0.0.1:3001'),
);
process.on('SIGINT', () => {
  server.close();
  void rm(directory, { recursive: true, force: true }).then(() => process.exit(0));
});
