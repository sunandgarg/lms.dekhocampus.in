import { setTimeout as sleep } from 'node:timers/promises';

// Only for one autocommit statement or a complete transaction which has
// rolled back and released its connection. Never wrap an external delivery.
export async function retryDatabaseLock(operation, { attempts = 5, wait = sleep } = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      const lockConflict = ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error?.code) || [1213, 1205].includes(error?.errno);
      if (!lockConflict || attempt >= attempts - 1) throw error;
      await wait(Math.min(1000, 50 * 2 ** attempt) + Math.floor(Math.random() * 50));
    }
  }
}
