'use strict';

/**
 * Simple multi-account pool manager for future dota-gc lobby bots.
 * Valve allows only 1 active custom lobby per Steam account at a time.
 */

function parseAccountsFromEnv(raw) {
  if (!raw || typeof raw !== 'string') return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error('STEAM_ACCOUNTS_JSON must be a JSON array');
  }
  const seen = new Set();
  return parsed
    .filter(a => a && typeof a.username === 'string' && a.username.trim())
    .map(a => ({
      username: a.username.trim(),
      hasPassword: Boolean(a.password),
      hasSharedSecret: Boolean(a.sharedSecret)
    }))
    .filter(a => {
      if (seen.has(a.username)) return false;
      seen.add(a.username);
      return true;
    });
}

class AccountPool {
  constructor(accounts = []) {
    this.accounts = accounts.map(a => ({
      username: a.username,
      assignedIdent: null
    }));
  }

  acquire(ident) {
    if (!ident) throw new Error('ident is required to acquire a bot account');
    const already = this.accounts.find(a => a.assignedIdent === ident);
    if (already) return already.username;
    const free = this.accounts.find(a => a.assignedIdent === null);
    if (!free) return null;
    free.assignedIdent = ident;
    return free.username;
  }

  release(ident) {
    const slot = this.accounts.find(a => a.assignedIdent === ident);
    if (!slot) return false;
    slot.assignedIdent = null;
    return true;
  }

  status() {
    const busy = this.accounts.filter(a => a.assignedIdent !== null).length;
    return {
      total: this.accounts.length,
      busy,
      available: this.accounts.length - busy
    };
  }
}

module.exports = { AccountPool, parseAccountsFromEnv };
