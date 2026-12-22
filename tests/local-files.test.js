import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  localUrl,
  chooseLocal,
  chosenLocal,
  chosenFile,
  releaseLocal,
  retainLocalFiles,
  clearLocalFiles,
  onLocalChange,
  beginLocalAddition,
  isLocalAdditionPending,
} from '../frontend/src/localFiles.ts';

const makeFile = (name = 'movie.mp4') =>
  new File(['test-video-content'], name, {
    type: 'video/mp4',
  });

afterEach(() => clearLocalFiles());

test('registers and retrieves local media', () => {
  const file = makeFile();
  const url = localUrl(file);

  chooseLocal(url, file);

  assert.equal(chosenFile(url), file);
  assert.ok(chosenLocal(url));
});

test('releases a file and revokes its object URL', async () => {
  const file = makeFile();
  const url = localUrl(file);

  chooseLocal(url, file);
  const src = chosenLocal(url);

  assert.ok((await fetch(src)).ok);

  releaseLocal(url);

  assert.equal(chosenFile(url), undefined);
  assert.equal(chosenLocal(url), undefined);
  await assert.rejects(fetch(src));
});

test('replacement revokes the previous object URL', async () => {
  const file = makeFile();
  const url = localUrl(file);

  chooseLocal(url, file);
  const previous = chosenLocal(url);

  chooseLocal(url, file);

  assert.notEqual(chosenLocal(url), previous);
  await assert.rejects(fetch(previous));
  assert.ok((await fetch(chosenLocal(url))).ok);
});

test('retains required files and releases unused files', async () => {
  const a = makeFile('a.mp4');
  const b = makeFile('b.mp4');

  chooseLocal(localUrl(a), a);
  chooseLocal(localUrl(b), b);

  const removed = chosenLocal(localUrl(b));

  retainLocalFiles([localUrl(a)]);

  assert.equal(chosenFile(localUrl(a)), a);
  assert.equal(chosenFile(localUrl(b)), undefined);
  await assert.rejects(fetch(removed));
  assert.ok((await fetch(chosenLocal(localUrl(a)))).ok);
});

test('clears all registered media resources', async () => {
  const files = [makeFile('a.mp4'), makeFile('b.mp4')];

  for (const file of files) {
    chooseLocal(localUrl(file), file);
  }

  const sources = files.map(file => chosenLocal(localUrl(file)));

  clearLocalFiles();

  for (const file of files) {
    assert.equal(chosenFile(localUrl(file)), undefined);
  }

  for (const src of sources) {
    await assert.rejects(fetch(src));
  }
});

test('releasing an unknown file is safe', () => {
  assert.doesNotThrow(() => releaseLocal('unknown'));
  assert.doesNotThrow(() => clearLocalFiles());
});

test('bulk cleanup notifies listeners once', () => {
  const a = makeFile('a.mp4');
  const b = makeFile('b.mp4');

  chooseLocal(localUrl(a), a);
  chooseLocal(localUrl(b), b);

  let notifications = 0;
  const unsubscribe = onLocalChange(() => notifications++);

  try {
    clearLocalFiles();
    assert.equal(notifications, 1);

    clearLocalFiles();
    assert.equal(notifications, 1);
  } finally {
    unsubscribe();
  }
});

test('unsubscribed listeners receive no updates', () => {
  let notifications = 0;
  const unsubscribe = onLocalChange(() => notifications++);

  unsubscribe();

  const file = makeFile();
  chooseLocal(localUrl(file), file);

  assert.equal(notifications, 0);
});

test('tracks and completes pending additions', () => {
  const url = 'local:movie.mp4#100';
  const finish = beginLocalAddition(url);

  assert.equal(isLocalAdditionPending(url), true);

  finish();

  assert.equal(isLocalAdditionPending(url), false);
});

test('concurrent additions are independently protected', () => {
  const url = 'local:movie.mp4#100';

  const first = beginLocalAddition(url);
  const second = beginLocalAddition(url);

  first();
  first();

  assert.equal(isLocalAdditionPending(url), true);

  second();

  assert.equal(isLocalAdditionPending(url), false);
});

test('room departure clears pending additions', () => {
  const url = 'local:movie.mp4#100';

  beginLocalAddition(url);
  clearLocalFiles();

  assert.equal(isLocalAdditionPending(url), false);
});

test('old room completion cannot affect a new room', () => {
  const url = 'local:movie.mp4#100';

  const oldRequest = beginLocalAddition(url);

  clearLocalFiles();

  const newRequest = beginLocalAddition(url);

  oldRequest();

  assert.equal(isLocalAdditionPending(url), true);

  newRequest();

  assert.equal(isLocalAdditionPending(url), false);
});
