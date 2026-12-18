'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const CHECK_INTERVAL_MS = 10 * 1000;
const BRANCH = 'main';
let server = null;
let checking = false;
let shuttingDown = false;
let restarting = false;

function git(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => stdout += chunk);
    child.stderr.on('data', chunk => stderr += chunk);
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `git ${args.join(' ')} exited with code ${code}`));
    });
  });
}

function command(name, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(name, args, { cwd: ROOT, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', code => code === 0
      ? resolve()
      : reject(new Error(`${name} ${args.join(' ')} exited with code ${code}`)));
  });
}

function startServer() {
  if (shuttingDown) return;
  console.log('[updater] Starting Mafia server...');
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env
  });
  server.on('error', error => console.error('[updater] Server error:', error.message));
  server.on('close', (code, signal) => {
    server = null;
    if (shuttingDown) return;
    if (restarting) return;
    console.error(`[updater] Server stopped (code=${code}, signal=${signal}). Restarting in 3 seconds...`);
    setTimeout(startServer, 3000);
  });
}

function stopServer() {
  return new Promise(resolve => {
    if (!server) return resolve();
    const current = server;
    const timeout = setTimeout(() => {
      if (server === current) current.kill('SIGKILL');
    }, 10000);
    current.once('close', () => {
      clearTimeout(timeout);
      resolve();
    });
    current.kill('SIGTERM');
  });
}

async function checkForUpdates() {
  if (checking || shuttingDown || restarting) return;
  checking = true;

  try {
    const branch = await git(['branch', '--show-current']);
    if (branch !== BRANCH) {
      console.log(`[updater] Auto-update skipped: current branch is "${branch || 'detached'}", expected "${BRANCH}".`);
      return;
    }

    const changes = await git(['status', '--porcelain', '--untracked-files=all', '--', '.', ':(exclude)data/**', ':(exclude)node_modules/**', ':(exclude)package-lock.json']);
    if (changes) {
      console.log('[updater] Auto-update skipped: local files have changes. Commit or stash them first.');
      return;
    }

    await git(['fetch', '--quiet', 'origin', BRANCH]);
    const behind = Number(await git(['rev-list', '--count', 'HEAD..origin/' + BRANCH]));
    if (!behind) {
      console.log('[updater] Mafia is up to date.');
      return;
    }

    console.log(`[updater] Found ${behind} update commit(s). Downloading...`);
    await git(['pull', '--ff-only', 'origin', BRANCH]);
    await command('npm', ['install', '--no-audit', '--no-fund']);

    console.log('[updater] Update installed. Restarting Mafia...');
    restarting = true;
    await stopServer();
    restarting = false;
    startServer();
  } catch (error) {
    restarting = false;
    console.error('[updater] Update check failed:', error.message);
    if (!server && !shuttingDown) startServer();
  } finally {
    checking = false;
  }
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[updater] Received ${signal}. Stopping Mafia...`);
  stopServer().finally(() => process.exit(0));
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

async function main() {
  if (!fs.existsSync(path.join(ROOT, '.git'))) {
    console.error('[updater] Git repository not found. Start with: git clone https://github.com/1alind/mafia.git');
    process.exit(1);
  }

  console.log('[updater] Automatic updates enabled. Checking GitHub...');
  await checkForUpdates();
  if (!server && !shuttingDown) startServer();
  setInterval(checkForUpdates, CHECK_INTERVAL_MS);
}

main().catch(error => {
  console.error('[updater] Startup failed:', error.message);
  process.exit(1);
});
