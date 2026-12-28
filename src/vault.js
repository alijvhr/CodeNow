/* Contract: CodeNow's SSH vault, the shared @alijvhr/ssh-vault (ControlNow's profiles and named keys, encrypted in IndexedDB,
   two-way sync with a ControlNow sync server), plus the move of connections saved before CodeNow used it. */
import { createVault } from '@alijvhr/ssh-vault';

export { resolveSshKey } from '@alijvhr/ssh-vault';
export const vault = createVault({ database: 'codenow', channel: 'codenow-vault' });

// CodeNow 1.1 kept connections as one 'connections' record in the same store, under the same key.
const legacy = (mode, callback) => new Promise((resolve, reject) => {
    const request = indexedDB.open('codenow', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('vault');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction('vault', mode);
        const result = callback(transaction.objectStore('vault'));
        transaction.oncomplete = () => { database.close(); resolve(result.result); };
        transaction.onabort = () => { database.close(); reject(transaction.error); };
    };
});

/** Moves 1.1 connections into the vault once; the old record goes only after every connection is in. */
export const moveOldConnections = async () => {
    const record = await legacy('readonly', (store) => store.get('connections'));
    if (!record) return;
    const key = await legacy('readonly', (store) => store.get('key'));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv }, key, record.data);
    for (const connection of JSON.parse(new TextDecoder().decode(plain))) await vault.changeProfile(connection.id, connection);
    await legacy('readwrite', (store) => store.delete('connections'));
};
