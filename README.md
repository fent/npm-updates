# npm-updates

Emits update events from the npm registry.

[![npm](https://img.shields.io/npm/v/npm-updates)](https://www.npmjs.com/package/npm-updates)
[![Node.js CI](https://github.com/fent/npm-updates/actions/workflows/nodejs.yml/badge.svg)](https://github.com/fent/npm-updates/actions/workflows/nodejs.yml)
[![codecov](https://codecov.io/gh/fent/npm-updates/branch/master/graph/badge.svg)](https://codecov.io/gh/fent/npm-updates)

# Usage

```js
const NPMUpdates = require('npm-updates');
const npm = new NPMUpdates();

npm.on('update', (info) => {
  console.log('package', info.name, 'was updated to v' + info.version);
});

npm.on('new', (info) => {
  console.log('new module!', info.name);
});
```

# API

### new NPMUpdates([options])

Creates a new instance. `options` can have:

* `autoStart` - Defaults to `true`. Automatically starts polling the registry for updates. If disabled, call `start()`.
* `lastSeq` - Sequence to start polling from. Defaults to the registry's current `update_seq`.
* `limit` - Max changes per poll. Defaults to `1000`.
* `timeBetween` - Milliseconds between `_changes` polls. Defaults to `5000`.
* `infoTimeout` - Milliseconds to deduplicate/retry package metadata fetches. Defaults to `10000`.
* `changesUri` - CouchDB replication registry base URI. Defaults to `'https://replicate.npmjs.com/registry/'`.
* `registryUri` - Package metadata registry base URI. Defaults to `'https://registry.npmjs.org/'`.

### NPMUpdates#start()

Starts polling for updates.

### NPMUpdates#stop()

Stops polling and cancels any in-flight request and pending timers.

### Event: 'change'
* `Change`

Change entry from the `_changes` feed.

```js
{ seq: 99230,
  id: 'newsemitter',
  changes: [ { rev: '5-aca7782ab6beeaef30c36b888f817d2e' } ] }
```

### Event: 'new'
* `PackageVersion`

First version of a package published.

### Event: 'update'
* `PackageVersion`

Package updated to a newer version.

### Event: 'publish'
* `PackageVersion`

Emitted for both `new` and `update` events.

### Event: 'delete'
* `string` - Package name.

Package was deleted from the registry.

# Install

```bash
npm install npm-updates
```
