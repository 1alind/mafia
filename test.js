#!/usr/bin/env node
'use strict';

// iOS / Tide compatibility check for the Mafia project.
// Run from the project folder with: node test.js
// This test uses a temporary SQLite file and a temporary local HTTP server.
// It does not modify the real data/room.sqlite database.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');

let passed = 0;
let failed = 0;

function pass(message) {
  passed += 1;
  console.log('PASS  ' + message);
}

function fail(message, error) {
  failed += 1;
  console.error('FAIL  ' + message);
  if (error) console.error('      ' + (error.stack || error.message || error));
}

function checkNodeVersion() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major > 22 || (major === 22 && minor >= 13)) {
    pass('Node.js version ' + process.version + ' (project requires >=22.13.0)');
  } else {
    fail('Node.js ' + process.version + ' is too old. Mafia requires Node.js >=22.13.0.');
  }
}

async function test() {
  console.log('\nMafia iOS / Tide compatibility test');
  console.log('===================================\n');

  checkNodeVersion();

  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
    pass('Built-in node:sqlite module is available');
  } catch (error) {
    fail('Built-in node:sqlite is unavailable', error);
  }

  let express;
  try {
    express = require('express');
    pass('Express is installed and can be loaded');
  } catch (error) {
    fail('Express cannot be loaded. Run npm install in the project folder.', error);
  }

  let dbFile;
  let db;
  if (DatabaseSync) {
    try {
      const dataDir = path.join(__dirname, 'data');
      fs.mkdirSync(dataDir, { recursive: true });
      dbFile = path.join(dataDir, '.ios-compat-' + crypto.randomBytes(6).toString('hex') + '.sqlite');

      db = new DatabaseSync(dbFile);
      db.exec(`
        CREATE TABLE compatibility_test (
          id INTEGER PRIMARY KEY,
          value TEXT NOT NULL
        )
      `);

      db.prepare('INSERT INTO compatibility_test (value) VALUES (?)').run('Mafia iOS test');
      const row = db.prepare('SELECT value FROM compatibility_test WHERE id = 1').get();

      if (row && row.value === 'Mafia iOS test') {
        pass('SQLite can create a database, write data, and read it back');
      } else {
        fail('SQLite returned unexpected data');
      }

      db.close();
      db = new DatabaseSync(dbFile);
      const saved = db.prepare('SELECT value FROM compatibility_test WHERE id = 1').get();

      if (saved && saved.value === 'Mafia iOS test') {
        pass('SQLite data persists after closing and reopening the database');
      } else {
        fail('SQLite data did not persist after reopening');
      }
    } catch (error) {
      fail('SQLite file/database test failed', error);
    } finally {
      try { if (db) db.close(); } catch {}
      if (dbFile) {
        for (const suffix of ['', '-wal', '-shm']) {
          try { fs.unlinkSync(dbFile + suffix); } catch {}
        }
      }
    }
  }

  if (express) {
    let server;
    try {
      const app = express();
      app.get('/ios-test', (_req, res) => res.json({ ok: true, runtime: process.version }));

      server = http.createServer(app);
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });

      const address = server.address();
      const result = await new Promise((resolve, reject) => {
        http.get({
          hostname: '127.0.0.1',
          port: address.port,
          path: '/ios-test'
        }, response => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', chunk => { body += chunk; });
          response.on('end', () => {
            try {
              resolve({ status: response.statusCode, data: JSON.parse(body) });
            } catch (error) {
              reject(error);
            }
          });
        }).on('error', reject);
      });

      if (result.status === 200 && result.data.ok === true) {
        pass('Express can start a local HTTP server and respond to a request');
      } else {
        fail('Express local HTTP test returned an unexpected response');
      }
    } catch (error) {
      fail('Express could not start or serve a local HTTP request', error);
    } finally {
      if (server && server.listening) {
        await new Promise(resolve => server.close(resolve));
      }
    }
  }

  console.log('\n===================================');
  console.log('Results: ' + passed + ' passed, ' + failed + ' failed');

  if (failed === 0) {
    console.log('\nCOMPATIBLE: the tested Node.js, SQLite, Express, file and local-server features work.');
    console.log('Next: try starting the actual Mafia app with npm start.');
  } else {
    console.log('\nNOT FULLY COMPATIBLE: fix the failed checks before trying to run Mafia.');
    process.exitCode = 1;
  }
}

test().catch(error => {
  fail('Unexpected test runner error', error);
  process.exitCode = 1;
});
