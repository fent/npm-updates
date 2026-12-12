import assert from 'node:assert';
import sinon from 'sinon';

import NPMUpdates from '../src';

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }) as Response;

describe('NPMUpdates', () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('fetches initial update_seq and emits new, update, publish, and delete events', async () => {
    const clock = sandbox.useFakeTimers();
    const fetchStub = sandbox.stub();

    fetchStub
      .withArgs('https://replicate.npmjs.com/registry/')
      .resolves(jsonResponse({ update_seq: 100 }));
    fetchStub
      .withArgs(
        'https://replicate.npmjs.com/registry/_changes?since=100&limit=1000',
      )
      .resolves(
        jsonResponse({
          last_seq: 103,
          results: [
            { seq: 0, id: 'ignored', changes: [] },
            { seq: 101, id: 'new-pkg', changes: [{ rev: '1-a' }] },
            { seq: 102, id: 'upd-pkg', changes: [{ rev: '2-b' }] },
            {
              seq: 103,
              id: 'del-pkg',
              changes: [{ rev: '3-c' }],
              deleted: true,
            },
          ],
        }),
      );
    fetchStub.withArgs('https://registry.npmjs.org/new-pkg').resolves(
      jsonResponse({
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { name: 'new-pkg', version: '1.0.0' } },
      }),
    );
    fetchStub.withArgs('https://registry.npmjs.org/upd-pkg').resolves(
      jsonResponse({
        'dist-tags': { latest: '2.0.0' },
        versions: {
          '1.0.0': { name: 'upd-pkg', version: '1.0.0' },
          '2.0.0': { name: 'upd-pkg', version: '2.0.0' },
        },
      }),
    );

    const npm = new NPMUpdates({
      fetch: fetchStub as unknown as typeof fetch,
    });

    const changes: string[] = [];
    const news: string[] = [];
    const updates: string[] = [];
    const published: string[] = [];
    const deleted: string[] = [];

    npm.on('change', (c: NPMUpdates.Change) => changes.push(c.id));
    npm.on('new', (p: NPMUpdates.PackageVersion) =>
      news.push(`${p.name}@${p.version}`),
    );
    npm.on('update', (p: NPMUpdates.PackageVersion) =>
      updates.push(`${p.name}@${p.version}`),
    );
    npm.on('publish', (p: NPMUpdates.PackageVersion) =>
      published.push(`${p.name}@${p.version}`),
    );
    npm.on('delete', (id: string) => deleted.push(id));

    await clock.tickAsync(0);
    npm.stop();

    assert.deepEqual(changes, ['new-pkg', 'upd-pkg', 'del-pkg']);
    assert.deepEqual(news, ['new-pkg@1.0.0']);
    assert.deepEqual(updates, ['upd-pkg@2.0.0']);
    assert.deepEqual(published, ['new-pkg@1.0.0', 'upd-pkg@2.0.0']);
    assert.deepEqual(deleted, ['del-pkg']);
    assert.equal(npm.lastSeq, 103);
  });

  it('defaults update_seq to 0 and handles missing results/last_seq', async () => {
    const clock = sandbox.useFakeTimers();
    const fetchStub = sandbox.stub();
    fetchStub.onFirstCall().resolves(jsonResponse({}));
    fetchStub.onSecondCall().resolves(jsonResponse({}));

    const npm = new NPMUpdates({
      autoStart: false,
      fetch: fetchStub as unknown as typeof fetch,
    });
    npm.start();
    // Calling start() twice is a no-op
    npm.start();
    await clock.tickAsync(0);
    assert.equal(npm.lastSeq, 0);
    npm.stop();
  });

  it('deduplicates rapid changes within infoTimeout and re-emits after timeout', async () => {
    const clock = sandbox.useFakeTimers();
    const fetchStub = sandbox.stub();
    fetchStub
      .withArgs(
        'https://replicate.npmjs.com/registry/_changes?since=10&limit=1000',
      )
      .resolves(
        jsonResponse({
          last_seq: 12,
          results: [
            { seq: 11, id: '@scope/pkg', changes: [{ rev: '1-a' }] },
            { seq: 12, id: '@scope/pkg', changes: [{ rev: '2-b' }] },
          ],
        }),
      );
    fetchStub
      .withArgs(
        'https://replicate.npmjs.com/registry/_changes?since=12&limit=1000',
      )
      .resolves(
        jsonResponse({
          last_seq: 13,
          results: [{ seq: 13, id: '@scope/pkg', changes: [{ rev: '3-c' }] }],
        }),
      );
    fetchStub.withArgs('https://registry.npmjs.org/%40scope%2Fpkg').resolves(
      jsonResponse({
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { name: '@scope/pkg', version: '1.0.0' } },
      }),
    );

    const npm = new NPMUpdates({
      lastSeq: 10,
      timeBetween: 1000,
      infoTimeout: 500,
      fetch: fetchStub as unknown as typeof fetch,
    });
    const changes = sandbox.spy();
    npm.on('change', changes);

    await clock.tickAsync(0);
    assert.equal(changes.callCount, 1);

    // After infoTimeout (500ms) and timeBetween (1000ms), second poll runs and emits again
    await clock.tickAsync(1000);
    assert.equal(changes.callCount, 2);
    npm.stop();
  });

  it('emits errors on non-200 status and network failures, and ignores abort on stop', async () => {
    const clock = sandbox.useFakeTimers();
    const fetchStub = sandbox.stub();
    fetchStub.onCall(0).resolves(jsonResponse({}, 503));
    fetchStub.onCall(1).resolves(jsonResponse({ update_seq: 5 }));
    fetchStub.onCall(2).resolves(jsonResponse({}, 500));
    fetchStub.onCall(3).callsFake((_url: string, init?: RequestInit) => {
      return new Promise((_res, rej) => {
        init?.signal?.addEventListener('abort', () => {
          rej(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    const npm = new NPMUpdates({
      timeBetween: 100,
      fetch: fetchStub as unknown as typeof fetch,
    });
    const errors: Error[] = [];
    npm.on('error', (err: Error) => errors.push(err));

    // Poll 1: root 503
    await clock.tickAsync(0);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /Status Code: 503/);

    // Poll 2: root ok, _changes 500
    await clock.tickAsync(100);
    assert.equal(errors.length, 2);
    assert.match(errors[1].message, /Status Code: 500/);

    // Poll 3: in-flight when stop() is called -> aborted silently
    await clock.tickAsync(100);
    npm.stop();
    await clock.tickAsync(100);
    assert.equal(errors.length, 2);
  });

  it('retries getInfo up to 3 times when dist-tags.latest is missing', async () => {
    const clock = sandbox.useFakeTimers();
    const fetchStub = sandbox.stub();
    fetchStub.onCall(0).resolves(jsonResponse({}));
    fetchStub.onCall(1).resolves(jsonResponse({ 'dist-tags': {} }));
    fetchStub
      .onCall(2)
      .resolves(
        jsonResponse({ 'dist-tags': { latest: '1.0.0' }, versions: {} }),
      );

    const npm = new NPMUpdates({
      autoStart: false,
      infoTimeout: 100,
      fetch: fetchStub as unknown as typeof fetch,
    });
    const publishSpy = sandbox.spy();
    npm.on('publish', publishSpy);

    npm.paused = false;
    await npm.getInfo('pending-pkg');
    await clock.tickAsync(100);
    await clock.tickAsync(100);
    await clock.tickAsync(100);

    assert.equal(fetchStub.callCount, 3);
    assert.equal(publishSpy.callCount, 0);

    // Calling stop() clears pending retry timers cleanly
    fetchStub.onCall(3).resolves(jsonResponse({}));
    await npm.getInfo('pending-pkg');
    npm.stop();
  });

  it('emits error on getInfo HTTP error and network error, and skips timers when paused', async () => {
    const fetchStub = sandbox.stub();
    fetchStub.onCall(0).resolves(jsonResponse({}, 404));
    fetchStub.onCall(1).rejects(new Error('network down'));
    fetchStub.onCall(2).resolves(jsonResponse({}));

    const npm = new NPMUpdates({
      autoStart: false,
      fetch: fetchStub as unknown as typeof fetch,
    });
    const errors: Error[] = [];
    npm.on('error', (err: Error) => errors.push(err));

    await npm.getInfo('missing-pkg');
    await npm.getInfo('broken-pkg');
    // While paused, missing dist-tags does not schedule a retry timer
    await npm.getInfo('paused-pkg');

    assert.equal(errors.length, 2);
    assert.match(errors[0].message, /Status Code: 404/);
    assert.match(errors[1].message, /network down/);
  });

  it('clears existing dedup timer when getInfo is called directly twice', async () => {
    const clock = sandbox.useFakeTimers();
    const fetchStub = sandbox.stub().resolves(
      jsonResponse({
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { name: 'dup', version: '1.0.0' } },
      }),
    );

    const npm = new NPMUpdates({
      autoStart: false,
      infoTimeout: 500,
      fetch: fetchStub as unknown as typeof fetch,
    });
    npm.paused = false;
    await npm.getInfo('dup');
    await npm.getInfo('dup');
    // Calling stop() with an in-flight getInfo (null timer) clears cleanly
    const pending = npm.getInfo('in-flight');
    npm.stop();
    await pending;
    await clock.tickAsync(500);
    assert.equal(fetchStub.callCount, 3);
  });

  it('uses default options when called with no arguments', () => {
    const fetchStub = sandbox
      .stub(globalThis, 'fetch')
      .resolves(jsonResponse({ update_seq: 1 }) as unknown as Response);
    const npm = new NPMUpdates();
    assert.equal(npm.options.limit, 1000);
    assert.equal(npm.options.timeBetween, 5000);
    assert.equal(npm.options.infoTimeout, 10000);
    assert.equal(npm.options.autoStart, true);
    assert.equal(fetchStub.callCount, 1);
    npm.stop();
  });
});
